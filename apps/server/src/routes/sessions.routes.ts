import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import {
  ApiError,
  formatZodIssuePath,
  listQuerySchema,
  sessionCreateSchema,
  sessionKindSchema,
  sessionUpdateSchema,
  type SessionKind,
} from '@mothership/shared';
import { requireAdmin } from '../auth/middleware.js';
import {
  countSessions,
  findDefaultProvider,
  findProviderById,
  findSessionById,
  findWorkspaceById,
  insertSession,
  listMessagesBySession,
  listMessagesBySessionPage,
  listRecentRuns,
  listToolCallsBySession,
  listSessions,
  softDeleteSession,
  sumCacheReadTokens,
  toRunDto,
  toSessionDto,
  updateSession,
} from '../db/queries.js';
import { resolveModelId } from '../services/session-model.js';
import {
  listSessionAttachments,
  removeSessionAttachments,
} from '../services/attachments.service.js';
import { compactSession, type CompactSummarizer } from '../services/compact.service.js';

export interface SessionRouteOptions {
  /** G3: injectable summarizer for deterministic tests. */
  compactSummarizer?: CompactSummarizer;
}

/**
 * Restrict the export filename id to a header-safe allowlist. Session ids are
 * normally UUIDs; hostile ids cannot inject quotes, CR/LF, separators or
 * parameters into Content-Disposition.
 */
export function sanitizeExportSessionId(id: string): string {
  const safe = id.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 128);
  return safe.length > 0 ? safe : 'session';
}

export function createSessionRoutes(options: SessionRouteOptions = {}): Hono {
  const sessions = new Hono();

  sessions.use('*', requireAdmin);

  sessions.get('/', (c) => {
    const parsed = listQuerySchema.safeParse(c.req.query());

    if (!parsed.success) {
      throw new ApiError('VALIDATION_ERROR', 'Invalid list query');
    }

    const { limit, offset, q } = parsed.data;
    const workspaceId = c.req.query('workspace_id');
    const rawKind = c.req.query('kind');
    let kind: SessionKind | undefined;

    if (rawKind !== undefined) {
      const parsedKind = sessionKindSchema.safeParse(rawKind);
      if (!parsedKind.success) {
        throw new ApiError('VALIDATION_ERROR', 'Invalid session kind', { field: 'kind' });
      }
      kind = parsedKind.data;
    }

    const rows = listSessions({ workspace_id: workspaceId, kind, q, limit, offset });
    const total = countSessions(workspaceId, q, kind);

    return c.json({
      data: rows.map(toSessionDto),
      pagination: { total, limit, offset, has_more: offset + rows.length < total },
    });
  });

  sessions.post('/', async (c) => {
    const raw = await c.req.json().catch(() => null);
    const parsed = sessionCreateSchema.safeParse(raw);

    if (!parsed.success) {
      throw new ApiError('VALIDATION_ERROR', 'Invalid session payload', {
        issues: parsed.error.issues.map((issue) => ({
          path: formatZodIssuePath(issue.path),
          message: issue.message,
        })),
      });
    }

    const input = parsed.data;
    const kind = input.kind;
    let workspace: ReturnType<typeof findWorkspaceById> = undefined;

    if (kind === 'chat') {
      if (input.mode !== undefined && input.mode !== 'chat') {
        throw new ApiError('VALIDATION_ERROR', 'Chat sessions are locked to Chat Mode', {
          field: 'mode',
        });
      }
      if (input.permission_mode !== undefined && input.permission_mode !== 'read_only') {
        throw new ApiError(
          'VALIDATION_ERROR',
          'Chat sessions are locked to read-only permissions',
          {
            field: 'permission_mode',
          },
        );
      }
    } else {
      if (input.mode === 'chat') {
        throw new ApiError('VALIDATION_ERROR', 'Chat Mode requires a Chat Mode session', {
          field: 'mode',
        });
      }
      workspace = input.workspace_id ? findWorkspaceById(input.workspace_id) : undefined;
      if (!workspace) {
        throw new ApiError('NOT_FOUND', 'Workspace not found', { field: 'workspace_id' });
      }
    }

    const provider = input.provider_id
      ? findProviderById(input.provider_id)
      : findDefaultProvider();

    if (!provider) {
      throw new ApiError('NOT_FOUND', 'No provider is configured for this session', {
        field: 'provider_id',
      });
    }

    const modelId = resolveModelId({
      provider,
      explicitModelId: input.model_id,
      currentModelId: undefined,
      providerChanged: true,
    });

    const id = randomUUID();

    insertSession({
      id,
      workspace_id: kind === 'chat' ? null : (workspace?.id ?? null),
      kind,
      provider_id: provider.id,
      title: input.title ?? (kind === 'chat' ? 'New chat' : 'New session'),
      model_id: modelId,
      mode: kind === 'chat' ? 'chat' : (input.mode ?? 'build'),
      reasoning_effort: input.reasoning_effort ?? 'max',
      // D1-R2: inherit the workspace's configured default rather than assuming
      // the jail, so a read-only workspace cannot hand out a writable session.
      permission_mode:
        kind === 'chat'
          ? 'read_only'
          : (input.permission_mode ?? workspace!.default_permission_mode),
    });

    const created = findSessionById(id);
    if (!created) {
      throw new ApiError('INTERNAL_ERROR', 'Session was created but could not be read back');
    }

    return c.json(toSessionDto(created), 201);
  });

  sessions.get('/:id', (c) => {
    const id = c.req.param('id');
    const session = findSessionById(id);

    if (!session) {
      throw new ApiError('NOT_FOUND', 'Session not found');
    }

    const rawLimit = c.req.query('limit');
    const rawBefore = c.req.query('before');
    const paginated = rawLimit !== undefined || rawBefore !== undefined;

    let messages;
    let pagination: { messages_has_more: boolean; messages_next_before: string | null } | null =
      null;

    if (paginated) {
      const limit = rawLimit !== undefined ? Number(rawLimit) : 100;
      if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
        throw new ApiError('VALIDATION_ERROR', 'limit must be an integer between 1 and 500', {
          field: 'limit',
        });
      }
      const page = listMessagesBySessionPage(id, {
        limit,
        ...(rawBefore ? { before: rawBefore } : {}),
      });
      if (!page) {
        throw new ApiError('VALIDATION_ERROR', 'Invalid message cursor for this session', {
          field: 'before',
        });
      }
      messages = page.messages;
      pagination = {
        messages_has_more: page.hasMore,
        messages_next_before: page.nextBefore,
      };
    } else {
      messages = listMessagesBySession(id);
    }

    return c.json({
      session: {
        ...toSessionDto(session),
        // Summed across every run, not just the recent page (docs/API.md §3.4).
        cache_read_tokens: sumCacheReadTokens(id),
      },
      messages: messages.map((message) => ({
        id: message.id,
        role: message.role,
        content: message.content,
        parts_json: message.parts_json,
        created_at: message.created_at,
      })),
      ...(pagination ?? {}),
      // D6: cost is reported with its availability, not as a bare zero.
      runs: listRecentRuns(id).map(toRunDto),
      /**
       * F6: the session's attachments, resolved through the service so the
       * active session/workspace ownership is enforced and only the public DTO
       * (no `storage_key`, no path) leaves the server.
       */
      attachments: listSessionAttachments(id),
    });
  });

  sessions.patch('/:id', async (c) => {
    const id = c.req.param('id');
    const existing = findSessionById(id);

    if (!existing) {
      throw new ApiError('NOT_FOUND', 'Session not found');
    }

    const raw = await c.req.json().catch(() => null);
    const parsed = sessionUpdateSchema.safeParse(raw);

    if (!parsed.success) {
      throw new ApiError('VALIDATION_ERROR', 'Invalid session update', {
        issues: parsed.error.issues.map((issue) => ({
          path: formatZodIssuePath(issue.path),
          message: issue.message,
        })),
      });
    }

    const input = parsed.data;

    if (existing.kind === 'chat') {
      if (input.mode !== undefined && input.mode !== 'chat') {
        throw new ApiError('CONFLICT', 'Chat sessions are locked to Chat Mode', { field: 'mode' });
      }
      if (input.permission_mode !== undefined && input.permission_mode !== 'read_only') {
        throw new ApiError('CONFLICT', 'Chat sessions are locked to read-only permissions', {
          field: 'permission_mode',
        });
      }
    } else if (input.mode === 'chat') {
      throw new ApiError('VALIDATION_ERROR', 'Chat Mode requires a Chat Mode session', {
        field: 'mode',
      });
    }

    // Provider/model resolution only runs when the request touches either one,
    // so a rename never demands a provider choice.
    const touchesModel = input.provider_id !== undefined || input.model_id !== undefined;
    let providerId = existing.provider_id;
    let modelId = existing.model_id;

    if (touchesModel) {
      const provider = input.provider_id
        ? findProviderById(input.provider_id)
        : existing.provider_id
          ? findProviderById(existing.provider_id)
          : findDefaultProvider();

      if (!provider) {
        throw new ApiError('NOT_FOUND', 'Provider not found', { field: 'provider_id' });
      }

      providerId = provider.id;
      modelId = resolveModelId({
        provider,
        explicitModelId: input.model_id,
        currentModelId: existing.model_id,
        providerChanged: provider.id !== existing.provider_id,
      });
    }

    updateSession({
      id,
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.mode !== undefined ? { mode: input.mode } : {}),
      ...(input.reasoning_effort !== undefined ? { reasoning_effort: input.reasoning_effort } : {}),
      ...(input.permission_mode !== undefined ? { permission_mode: input.permission_mode } : {}),
      ...(touchesModel ? { provider_id: providerId, model_id: modelId } : {}),
    });

    const updated = findSessionById(id);
    if (!updated) {
      throw new ApiError('INTERNAL_ERROR', 'Session could not be read back after update');
    }

    return c.json(toSessionDto(updated));
  });

  sessions.post('/:id/compact', async (c) => {
    const id = c.req.param('id');
    const session = await compactSession({
      sessionId: id,
      ...(options.compactSummarizer ? { summarizer: options.compactSummarizer } : {}),
    });
    return c.json({ session }, 201);
  });

  sessions.delete('/:id', async (c) => {
    const id = c.req.param('id');

    if (!findSessionById(id)) {
      throw new ApiError('NOT_FOUND', 'Session not found');
    }

    softDeleteSession(id);
    // F7: purge the session's attachment rows and its storage tree.
    await removeSessionAttachments(id);

    return c.json({ deleted: true as const, id });
  });

  /**
   * Full session export (docs/API.md §3.4, docs/FEATURES.md Feature 7): the
   * session, every message, every run and every tool call, as a download.
   */
  sessions.get('/:id/export', (c) => {
    const id = c.req.param('id');
    const session = findSessionById(id);

    if (!session) {
      throw new ApiError('NOT_FOUND', 'Session not found');
    }

    const payload = {
      exported_at: new Date().toISOString(),
      session: toSessionDto(session),
      messages: listMessagesBySession(id),
      runs: listRecentRuns(id, 1000).map(toRunDto),
      tool_calls: listToolCallsBySession(id),
    };

    c.header(
      'Content-Disposition',
      `attachment; filename="session-${sanitizeExportSessionId(id)}.json"`,
    );
    c.header('Content-Type', 'application/json; charset=utf-8');

    return c.body(JSON.stringify(payload, null, 2));
  });

  return sessions;
}
