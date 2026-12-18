import { randomUUID } from 'node:crypto';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { generateText } from 'ai';
import { ApiError, type SessionDto } from '@mothership/shared';
import { decryptSecret } from '../auth/crypto.js';
import { config } from '../config.js';
import { getDb } from '../db/client.js';
import {
  findDefaultProvider,
  findProviderById,
  findSessionById,
  findWorkspaceById,
  insertMessage,
  insertSession,
  listMessagesBySession,
  toSessionDto,
  type MessageRow,
  type ProviderRow,
} from '../db/queries.js';
import { redactForLog } from '../lib/redact.js';
import { getDiff } from './diff.service.js';
import {
  assertProviderDestinationAllowed,
  createSafeProviderFetch,
} from './provider-destination.js';
import { resolveModelId } from './session-model.js';

/**
 * G3 — `/compact` session context handoff.
 *
 * Builds a bounded, sanitized transcript + non-fatal workspace diff summary,
 * asks the active provider for a concise structured handoff, then atomically
 * creates a continuation session with the Markdown summary as its first
 * assistant message.
 */
export const COMPACT_MAX_TRANSCRIPT_CHARS = 40_000;
export const COMPACT_TIMEOUT_MS = 60_000;

export interface CompactSummarizerInput {
  provider: ProviderRow;
  modelId: string;
  transcript: string;
  diffSummary: string;
  prompt: string;
  abortSignal: AbortSignal;
}

export type CompactSummarizer = (input: CompactSummarizerInput) => Promise<string>;

export interface CompactSessionInput {
  sessionId: string;
  summarizer?: CompactSummarizer;
  timeoutMs?: number;
}

const COMPACT_SYSTEM_PROMPT =
  'You compact a coding-agent session into a concise Markdown handoff for a continuation session. Use exactly these headings: ## Goal, ## Completed Work, ## Files Changed, ## Remaining Next Steps. Do not invent work not present in the transcript. Keep it under 350 words.';

/** Remove server paths, inline image payloads and obvious token patterns. */
export function sanitizeCompactText(text: string): string {
  return text
    .replaceAll(config.dataDir, '[data]')
    .replaceAll(config.workspacesDir, '[workspace]')
    .replaceAll('/app/data', '[data]')
    .replaceAll('/workspaces', '[workspace]')
    .replace(/data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+/gi, '[image]')
    .replace(/\b(?:fw_|sk-|ghp_|github_pat_)[A-Za-z0-9_-]+/gi, '[redacted]')
    .replace(/\r\n?/g, '\n');
}

function messageText(message: MessageRow): string {
  if (message.content.trim().length > 0) return message.content;

  if (message.parts_json) {
    try {
      const parts = JSON.parse(message.parts_json) as Array<{ type?: string; text?: unknown }>;
      return parts
        .filter(
          (part): part is { type: 'text'; text: string } =>
            part.type === 'text' && typeof part.text === 'string',
        )
        .map((part) => part.text)
        .join('\n');
    } catch {
      return '';
    }
  }

  return '';
}

export function buildCompactTranscript(
  messages: MessageRow[],
  maxChars = COMPACT_MAX_TRANSCRIPT_CHARS,
): string {
  const lines = messages
    .map((message) => {
      const text = sanitizeCompactText(messageText(message)).trim();
      return text.length > 0 ? `${message.role.toUpperCase()}: ${text}` : null;
    })
    .filter((line): line is string => line !== null);

  const joined = lines.join('\n\n');
  if (joined.length <= maxChars) return joined;
  return `${joined.slice(0, maxChars)}\n[transcript truncated]`;
}

function buildCompactPrompt(transcript: string, diffSummary: string): string {
  return [
    'Summarize this coding-agent session as a Markdown handoff.',
    '',
    'Workspace diff summary:',
    diffSummary,
    '',
    'Session transcript:',
    transcript,
  ].join('\n');
}

export async function defaultCompactSummarizer(input: CompactSummarizerInput): Promise<string> {
  try {
    // AUD-04: validate destination/DNS before constructing the provider client.
    await assertProviderDestinationAllowed(input.provider.base_url);

    const apiKey = input.provider.api_key_encrypted
      ? decryptSecret(input.provider.api_key_encrypted)
      : undefined;
    const compatible = createOpenAICompatible({
      name: 'mothership-compact',
      baseURL: input.provider.base_url,
      ...(apiKey ? { apiKey } : {}),
      fetch: createSafeProviderFetch(),
    });

    const result = await generateText({
      model: compatible(input.modelId),
      system: COMPACT_SYSTEM_PROMPT,
      prompt: input.prompt,
      abortSignal: input.abortSignal,
    });

    const summary = result.text.trim();
    if (summary.length === 0) throw new Error('Provider returned an empty summary');
    return summary;
  } catch (error) {
    console.error('[compact] upstream error', redactForLog(error));
    throw new ApiError(
      'UPSTREAM_ERROR',
      'The session could not be compacted — the provider request failed.',
    );
  }
}

async function summarizeWithTimeout(
  summarizer: CompactSummarizer,
  input: CompactSummarizerInput,
  timeoutMs: number,
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    return await summarizer({ ...input, abortSignal: controller.signal });
  } catch (error) {
    if (error instanceof ApiError) throw error;
    console.error('[compact] upstream error', redactForLog(error));
    throw new ApiError(
      'UPSTREAM_ERROR',
      controller.signal.aborted
        ? 'The session could not be compacted — the provider request timed out.'
        : 'The session could not be compacted — the provider request failed.',
    );
  } finally {
    clearTimeout(timer);
  }
}

async function workspaceDiffSummary(workspaceId: string, localPath: string): Promise<string> {
  try {
    const diff = await getDiff(workspaceId, localPath);
    const paths = diff.files.slice(0, 50).map((file) => `- ${file.path}`);
    return [
      `files_changed: ${diff.files_changed}`,
      `additions: ${diff.additions}`,
      `deletions: ${diff.deletions}`,
      'paths:',
      paths.length > 0 ? paths.join('\n') : '- (none)',
    ].join('\n');
  } catch {
    return 'Workspace diff unavailable.';
  }
}

export async function compactSession(input: CompactSessionInput): Promise<SessionDto> {
  const session = findSessionById(input.sessionId);
  if (!session) throw new ApiError('NOT_FOUND', 'Session not found');

  const isChat = session.kind === 'chat';
  const workspace = isChat
    ? undefined
    : session.workspace_id
      ? findWorkspaceById(session.workspace_id)
      : undefined;
  if (!isChat && !workspace) throw new ApiError('NOT_FOUND', 'Workspace not found');

  const provider =
    (session.provider_id ? findProviderById(session.provider_id) : undefined) ??
    findDefaultProvider();
  if (!provider) throw new ApiError('NOT_FOUND', 'No provider is configured for this session');

  const modelId = resolveModelId({
    provider,
    explicitModelId: undefined,
    currentModelId: session.model_id,
    providerChanged: provider.id !== session.provider_id,
  });

  const messages = listMessagesBySession(session.id);
  if (messages.length === 0) {
    throw new ApiError('CONFLICT', 'This session has no messages to compact yet.');
  }

  const transcript = buildCompactTranscript(messages);
  const diffSummary =
    isChat || !workspace
      ? 'No repository workspace (Chat Mode).'
      : await workspaceDiffSummary(workspace.id, workspace.local_path);
  const prompt = buildCompactPrompt(transcript, diffSummary);

  const summarizer = input.summarizer ?? defaultCompactSummarizer;
  const rawSummary = await summarizeWithTimeout(
    summarizer,
    {
      provider,
      modelId,
      transcript,
      diffSummary,
      prompt,
      abortSignal: new AbortController().signal,
    },
    input.timeoutMs ?? COMPACT_TIMEOUT_MS,
  );
  const summary = rawSummary.trim();
  if (summary.length === 0) {
    throw new ApiError(
      'UPSTREAM_ERROR',
      'The session could not be compacted — the provider returned an empty summary.',
    );
  }

  const newSessionId = randomUUID();
  const title = `Compact: ${session.title}`.slice(0, 120);
  const db = getDb();

  db.transaction(() => {
    insertSession({
      id: newSessionId,
      workspace_id: isChat ? null : session.workspace_id,
      kind: isChat ? 'chat' : 'code',
      provider_id: provider.id,
      title,
      model_id: modelId,
      mode: isChat ? 'chat' : session.mode,
      reasoning_effort: session.reasoning_effort,
      permission_mode: isChat ? 'read_only' : session.permission_mode,
    });
    insertMessage({
      id: randomUUID(),
      session_id: newSessionId,
      role: 'assistant',
      content: summary,
      parts_json: JSON.stringify([{ type: 'text', text: summary }]),
    });
  })();

  const created = findSessionById(newSessionId);
  if (!created) {
    throw new ApiError('INTERNAL_ERROR', 'Session was compacted but could not be read back');
  }

  return toSessionDto(created);
}
