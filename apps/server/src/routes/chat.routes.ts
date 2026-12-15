import { Hono } from 'hono';
import { createUIMessageStream, createUIMessageStreamResponse, type UIMessage } from 'ai';
import {
  ApiError,
  approvalRequestSchema,
  chatRequestSchema,
  reasoningEffortSchema,
  type PermissionMode,
  type PlanSlice,
  type ReasoningEffort,
} from '@mothership/shared';
import { requireAdmin } from '../auth/middleware.js';
import {
  findDefaultProvider,
  findProviderById,
  findSessionById,
  findWorkspaceById,
  touchSession,
  updateSession,
} from '../db/queries.js';
import { resolveApproval } from '../agent/approvals.js';
import { runAgentTurn } from '../agent/orchestrator.js';
import { isNextCommand, readPlan } from '../services/plan.service.js';
import { chatRateLimit } from '../middleware/rate-limit.js';
import { resolveModelId } from '../services/session-model.js';

/**
 * The text of the final turn, and only when that turn is the user's.
 *
 * D1-R1: `/next` is a command for the message being sent *now*. If the payload
 * ends with an assistant message, the user has not spoken in this turn, so an
 * earlier `/next` must never re-run a task.
 */
function finalUserTurnText(messages: UIMessage[]): string {
  const last = messages[messages.length - 1];
  if (last?.role !== 'user') return '';

  return (last.parts ?? [])
    .filter((part): part is { type: 'text'; text: string } => part.type === 'text')
    .map((part) => (typeof part.text === 'string' ? part.text : ''))
    .join(' ')
    .trim();
}

/**
 * Chat / agent execution (docs/API.md §3.5) and tool approvals (§3.6).
 */
export function createChatRoutes(): Hono {
  const chat = new Hono();

  chat.use('*', requireAdmin);

  chat.post('/', chatRateLimit, async (c) => {
    const raw = await c.req.json().catch(() => null);
    const parsed = chatRequestSchema.safeParse(raw);

    if (!parsed.success) {
      throw new ApiError('VALIDATION_ERROR', 'Invalid chat payload', {
        issues: parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      });
    }

    const body = parsed.data;

    const session = findSessionById(body.session_id);
    if (!session) {
      throw new ApiError('NOT_FOUND', 'Session not found', { field: 'session_id' });
    }

    const workspace = findWorkspaceById(body.workspace_id);
    if (!workspace) {
      throw new ApiError('NOT_FOUND', 'Workspace not found', { field: 'workspace_id' });
    }

    if (session.workspace_id !== workspace.id) {
      throw new ApiError('VALIDATION_ERROR', 'Session does not belong to this workspace');
    }

    const provider = body.provider_id
      ? findProviderById(body.provider_id)
      : session.provider_id
        ? findProviderById(session.provider_id)
        : findDefaultProvider();

    if (!provider) {
      throw new ApiError('NOT_FOUND', 'No provider is configured for this run');
    }

    const modelId = resolveModelId({
      provider,
      explicitModelId: body.model_id,
      currentModelId: session.model_id,
      providerChanged: provider.id !== session.provider_id,
    });

    const permissionMode: PermissionMode = body.permission_mode ?? session.permission_mode;
    // A6: the composer's mode, resolved server-side.
    const mode = body.mode ?? session.mode;

    const uiMessages = body.messages as unknown as UIMessage[];

    /**
     * D1: `/next` is a command, not prose. It counts only when the latest user
     * message is exactly `/next` — the Files drawer and the composer send the
     * same text, so both behave identically — and only in a write-capable mode.
     */
    const nextCommand = isNextCommand(finalUserTurnText(uiMessages));
    const wantsSlice = mode === 'next' || nextCommand;

    if (nextCommand && (mode === 'ask' || mode === 'plan')) {
      // Ask and Plan are read-only at the tool layer. Refuse here, before the
      // model is called, so `/next` can never become a permission escalation.
      throw new ApiError(
        'CONFLICT',
        `${mode === 'ask' ? 'Ask' : 'Plan'} mode is read-only, so /next will not run a task. Switch the composer to Build (or Run /next) and send /next again.`,
        { mode },
      );
    }

    /**
     * The slice is resolved from the repository here and is the only task the
     * model is told to execute. A client cannot supply or override it.
     */
    let planSlice: PlanSlice | null = null;

    if (wantsSlice) {
      const plan = readPlan(workspace.local_path);

      if (!plan.has_plan_md) {
        throw new ApiError(
          'CONFLICT',
          'This repository has no PLAN.md with runnable tasks at its root, so there is no next task to run.',
          { has_plan_md: false },
        );
      }

      if (!plan.next_slice) {
        throw new ApiError(
          'CONFLICT',
          `Every task in PLAN.md is already complete (${plan.completed_count}/${plan.total_count}), so there is no next task to run.`,
          { completed_count: plan.completed_count, total_count: plan.total_count },
        );
      }

      planSlice = plan.next_slice;
    }

    // A4: the composer's selection, falling back to the session's stored value.
    // The stored column is a plain string, so it is validated rather than cast.
    const reasoningEffort: ReasoningEffort =
      body.reasoning_effort ??
      reasoningEffortSchema.safeParse(session.reasoning_effort).data ??
      'max';

    // Unprovisioned elevated modes are refused up front, not silently downgraded
    // (docs/AUTH_SECURITY.md §3).
    if (permissionMode === 'extended_path' || permissionMode === 'full_ssd') {
      throw new ApiError(
        'SANDBOX_VIOLATION',
        `${permissionMode} is not provisioned on this deployment`,
        { permission_mode: permissionMode },
      );
    }

    /**
     * The request signal does not fire when the browser cancels the response
     * stream, so Stop would leave the server generating. This controller is the
     * real abort source: it is aborted when the UI stream reports an abort.
     */
    /**
     * Two abort sources feed one controller:
     *  - the request signal, which does fire when the browser cancels the stream;
     *  - the UI stream's `isAborted`, as a secondary signal.
     * Passing the request signal straight to `streamText` was not enough — the
     * run kept generating after the client disconnected.
     */
    const controller = new AbortController();
    const abortSignal = controller.signal;

    c.req.raw.signal.addEventListener('abort', () => {
      if (!controller.signal.aborted) controller.abort();
    });

    // A default title tells the operator nothing; name the thread from its first
    // prompt instead of leaving several identical "New session" rows.
    if (session.title === 'New session') {
      const firstPrompt = body.messages
        .filter((message) => message.role === 'user')
        .flatMap((message) => message.parts)
        .filter((part): part is { type: 'text'; text: string } => part.type === 'text')
        .map((part) => part.text)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();

      if (firstPrompt.length > 0) {
        updateSession({ id: session.id, title: firstPrompt.slice(0, 60) });
      }
    }

    touchSession(session.id);

    const stream = createUIMessageStream({
      execute: async ({ writer }) => {
        await runAgentTurn({
          session,
          workspace,
          provider,
          modelId,
          permissionMode,
          reasoningEffort,
          mode,
          planSlice,
          uiMessages,
          writer,
          abortSignal,
        });
      },
      onFinish: ({ isAborted }) => {
        // The client went away: stop the model and let the run record itself as
        // aborted rather than completed.
        if (isAborted && !controller.signal.aborted) {
          controller.abort();
        }
      },
      onError: (error) =>
        error instanceof Error ? `Upstream error: ${error.message}` : 'Upstream error',
    });

    return createUIMessageStreamResponse({ stream });
  });

  return chat;
}

/**
 * Tool approvals live under their own resource (docs/API.md §3.6) so the URL
 * matches the contract exactly.
 */
export function createApprovalRoutes(): Hono {
  const approvals = new Hono();

  approvals.use('*', requireAdmin);

  approvals.post('/:id/approvals', async (c) => {
    const runId = c.req.param('id');
    const raw = await c.req.json().catch(() => null);
    const parsed = approvalRequestSchema.safeParse(raw);

    if (!parsed.success) {
      throw new ApiError('VALIDATION_ERROR', 'Invalid approval payload', {
        issues: parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      });
    }

    const outcome = resolveApproval(parsed.data.approval_id, runId, parsed.data.decision);

    if (outcome === 'not_found') {
      // Expired, already resolved, or never belonged to this run.
      throw new ApiError('CONFLICT', 'This approval is expired or was already resolved');
    }

    return c.json({ accepted: true as const });
  });

  return approvals;
}
