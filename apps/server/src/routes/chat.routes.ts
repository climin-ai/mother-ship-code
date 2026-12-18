import { Hono } from 'hono';
import { createUIMessageStream, createUIMessageStreamResponse, type UIMessage } from 'ai';
import {
  ApiError,
  formatZodIssuePath,
  approvalRequestSchema,
  chatRequestSchema,
  reasoningEffortSchema,
  type PermissionMode,
  type PlanSlice,
  type ReasoningEffort,
  type SessionMode,
} from '@mothership/shared';
import { requireAdmin } from '../auth/middleware.js';
import {
  findDefaultProvider,
  findProviderById,
  findSessionById,
  findWorkspaceById,
  touchSession,
  updateSession,
  type WorkspaceRow,
} from '../db/queries.js';
import { resolveApproval } from '../agent/approvals.js';
import { runAgentTurn } from '../agent/orchestrator.js';
import { isNextCommand, readPlan } from '../services/plan.service.js';
import {
  ATTACHMENT_LIMITS,
  attachmentReferenceSchema,
  type AttachmentMetadata,
} from '@mothership/shared';
import { getAttachmentInSession } from '../services/attachments.service.js';
import { chatRateLimit } from '../middleware/rate-limit.js';
import { resolveModelId } from '../services/session-model.js';
import { redactForLog } from '../lib/redact.js';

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
interface ResolvedAttachment {
  metadata: AttachmentMetadata;
}

/**
 * F4: resolve every `data-attachment` reference before the stream starts.
 *
 * Runs synchronously so a bad reference fails the request with `400
 * VALIDATION_ERROR` instead of producing a half-streamed turn. Ownership is
 * pinned to the session and workspace: an id from another session, a
 * soft-deleted owner, or an attachment that is not `ready` is rejected.
 */
function resolveChatAttachments(
  messages: UIMessage[],
  sessionId: string,
  workspaceId: string | null,
): Map<string, ResolvedAttachment> {
  const resolved = new Map<string, ResolvedAttachment>();

  for (const message of messages) {
    if (message.role !== 'user') continue;

    const references: Array<{ id: string }> = [];

    for (const part of message.parts) {
      if ((part as { type?: string }).type !== 'data-attachment') continue;
      const parsed = attachmentReferenceSchema.safeParse((part as { data?: unknown }).data);
      if (!parsed.success) {
        throw new ApiError('VALIDATION_ERROR', 'Invalid attachment reference');
      }
      references.push({ id: parsed.data.id });
    }

    if (references.length > ATTACHMENT_LIMITS.maxFilesPerMessage) {
      throw new ApiError(
        'VALIDATION_ERROR',
        `A message can reference at most ${ATTACHMENT_LIMITS.maxFilesPerMessage} attachments`,
      );
    }

    let messageBytes = 0;
    let imageCount = 0;

    for (const reference of references) {
      /**
       * docs/API.md §3.5.1: an unknown, foreign or not-ready id in a chat turn
       * is a `400 VALIDATION_ERROR` — the attachment endpoints answer `404`, but
       * a chat turn is a bad request rather than a missing resource.
       */
      let metadata: AttachmentMetadata;
      try {
        metadata = getAttachmentInSession(sessionId, reference.id);
      } catch {
        throw new ApiError('VALIDATION_ERROR', 'An attachment reference could not be resolved', {
          field: 'data-attachment',
        });
      }

      if (metadata.kind === 'image') {
        imageCount += 1;
        if (imageCount > ATTACHMENT_LIMITS.maxImagesPerTurn) {
          throw new ApiError(
            'VALIDATION_ERROR',
            `At most ${ATTACHMENT_LIMITS.maxImagesPerTurn} images can be sent in one turn`,
          );
        }
      }

      if (metadata.status !== 'ready') {
        throw new ApiError('VALIDATION_ERROR', 'An attachment is not ready yet');
      }

      // The workspace pin: the session already belongs to this workspace, so a
      // mismatch here means the caller is mixing owners.
      if (metadata.session_id !== sessionId) {
        throw new ApiError('VALIDATION_ERROR', 'Attachment does not belong to this session');
      }

      messageBytes += metadata.size_bytes;
      resolved.set(metadata.id, { metadata });
    }

    if (messageBytes > ATTACHMENT_LIMITS.maxMessageBytes) {
      throw new ApiError(
        'VALIDATION_ERROR',
        'The attachments in this message exceed the 25 MB combined limit',
      );
    }
  }

  /**
   * F4-R1: the 25 MB bound is **per message**, not per request. `useChat`
   * resends the whole history every turn, so summing across messages would
   * reject a legitimate multi-turn conversation whose individual turns are each
   * under the limit. The 100 MB session quota is enforced at upload time.
   */

  // The workspace check is implicit in `getAttachmentInSession` (it joins
  // sessions + workspaces), but keep the parameter explicit for readability.
  void workspaceId;

  return resolved;
}

const activeRequestSignals = new Set<AbortSignal>();

export function createChatRoutes(): Hono {
  const chat = new Hono();

  chat.use('*', requireAdmin);

  chat.post('/', chatRateLimit, async (c) => {
    const raw = await c.req.json().catch(() => null);
    const parsed = chatRequestSchema.safeParse(raw);

    if (!parsed.success) {
      throw new ApiError('VALIDATION_ERROR', 'Invalid chat payload', {
        issues: parsed.error.issues.map((issue) => ({
          path: formatZodIssuePath(issue.path),
          message: issue.message,
        })),
      });
    }

    const body = parsed.data;

    const session = findSessionById(body.session_id);
    if (!session) {
      throw new ApiError('NOT_FOUND', 'Session not found', { field: 'session_id' });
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

    const uiMessages = body.messages as unknown as UIMessage[];
    const isChat = session.kind === 'chat';
    let workspace: WorkspaceRow | null = null;
    let mode: SessionMode;
    let permissionMode: PermissionMode;
    let planSlice: PlanSlice | null = null;

    if (isChat) {
      if (body.workspace_id !== undefined && body.workspace_id !== null) {
        throw new ApiError('VALIDATION_ERROR', 'Chat sessions cannot target a workspace', {
          field: 'workspace_id',
        });
      }

      const nextCommand = isNextCommand(finalUserTurnText(uiMessages));
      const requestedMode = body.mode ?? session.mode;

      if (nextCommand || requestedMode !== 'chat') {
        throw new ApiError(
          'CONFLICT',
          '/next and repository coding modes require Code Mode with a cloned repository.',
        );
      }

      if (body.permission_mode !== undefined && body.permission_mode !== 'read_only') {
        throw new ApiError('CONFLICT', 'Chat sessions are locked to read-only permissions.', {
          field: 'permission_mode',
        });
      }

      mode = 'chat';
      permissionMode = 'read_only';
    } else {
      if (!body.workspace_id) {
        throw new ApiError('VALIDATION_ERROR', 'Code sessions require a workspace_id', {
          field: 'workspace_id',
        });
      }

      workspace = findWorkspaceById(body.workspace_id) ?? null;
      if (!workspace) {
        throw new ApiError('NOT_FOUND', 'Workspace not found', { field: 'workspace_id' });
      }

      if (session.workspace_id !== workspace.id) {
        throw new ApiError('VALIDATION_ERROR', 'Session does not belong to this workspace');
      }

      permissionMode = body.permission_mode ?? session.permission_mode;
      // A6: the composer's mode, resolved server-side.
      mode = body.mode ?? session.mode;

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
      if (wantsSlice) {
        const plan = readPlan(workspace.local_path, workspace.slug);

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
     * F4 / F4-R2: resolve every attachment reference **before** anything is
     * written. A missing, foreign, soft-deleted or not-ready attachment is a
     * synchronous `400 VALIDATION_ERROR`, and a rejected request must leave the
     * session record — title and `last_activity_at` — untouched.
     */
    const resolvedAttachments = resolveChatAttachments(
      uiMessages,
      session.id,
      workspace?.id ?? null,
    );

    // A default title tells the operator nothing; name the thread from its first
    // prompt instead of leaving several identical default rows.
    if (session.title === 'New session' || session.title === 'New chat') {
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

    // Persist the resolved selection alongside the turn so a refreshSessions()
    // after completion never snaps the UI back to an older provider/model/effort.
    if (
      provider.id !== session.provider_id ||
      modelId !== session.model_id ||
      reasoningEffort !== session.reasoning_effort
    ) {
      updateSession({
        id: session.id,
        ...(provider.id !== session.provider_id ? { provider_id: provider.id } : {}),
        ...(modelId !== session.model_id ? { model_id: modelId } : {}),
        ...(reasoningEffort !== session.reasoning_effort
          ? { reasoning_effort: reasoningEffort }
          : {}),
      });
    }

    touchSession(session.id);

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
     *
     * Keep the request signal strongly referenced until the stream settles:
     * Request signals are dependent signals and can otherwise be collected
     * before the client abort is observed.
     */
    const controller = new AbortController();
    const abortSignal = controller.signal;
    const requestSignal = c.req.raw.signal;
    const onRequestAbort = (): void => {
      activeRequestSignals.delete(requestSignal);
      if (!controller.signal.aborted) controller.abort();
    };
    if (requestSignal.aborted) {
      controller.abort();
    } else {
      activeRequestSignals.add(requestSignal);
      requestSignal.addEventListener('abort', onRequestAbort, { once: true });
    }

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
          resolvedAttachments,
          writer,
          abortSignal,
        });
      },
      onFinish: ({ isAborted }) => {
        activeRequestSignals.delete(requestSignal);
        // The client went away: stop the model and let the run record itself as
        // aborted rather than completed.
        if (isAborted && !controller.signal.aborted) {
          controller.abort();
        }
      },
      onError: (error) => {
        activeRequestSignals.delete(requestSignal);
        // Keep full redacted diagnostics on the server; never stream raw
        // upstream messages, tokens, URLs or host paths to the browser.
        console.error('[chat] upstream stream error', redactForLog(error));
        return 'Upstream error';
      },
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
          path: formatZodIssuePath(issue.path),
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
