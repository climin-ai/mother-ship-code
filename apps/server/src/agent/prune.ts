import type { UIMessage } from 'ai';

/**
 * G7.1 — model-only tool-output pruning.
 *
 * Persisted `messages.parts_json` stays untouched (the browser reload still shows
 * full tool cards); only the copy sent to the model has bulky old read-only/diff
 * outputs replaced with a compact tombstone. The valid ToolResult object shape is
 * preserved so `convertToModelMessages()` remains happy.
 */
export const PRUNE_DEFAULT_KEEP_RECENT_MESSAGES = 4;
export const PRUNE_DEFAULT_MAX_OUTPUT_BYTES = 2048;

export interface PruneOptions {
  /** Most recent messages whose tool outputs are never touched. */
  keepRecentMessages?: number;
  /** Outputs above this UTF-8 byte size are replaced in older messages. */
  maxOutputBytes?: number;
}

export interface PruneResult {
  messages: UIMessage[];
  prunedCount: number;
  savedChars: number;
}

const PRUNABLE_TOOL_TYPES = new Set([
  'tool-read_file',
  'tool-list_files',
  'tool-search_code',
  'tool-git_diff',
  'tool-web_fetch',
]);

type FeedPart = UIMessage['parts'][number];

function isToolResultObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function pruneModelMessages(messages: UIMessage[], options: PruneOptions = {}): PruneResult {
  const keepRecentMessages = Math.max(
    0,
    Math.floor(options.keepRecentMessages ?? PRUNE_DEFAULT_KEEP_RECENT_MESSAGES),
  );
  const maxOutputBytes = Math.max(
    1,
    Math.floor(options.maxOutputBytes ?? PRUNE_DEFAULT_MAX_OUTPUT_BYTES),
  );
  const cutoff = messages.length - keepRecentMessages;

  let prunedCount = 0;
  let savedChars = 0;
  let changed = false;

  const prunedMessages = messages.map((message, messageIndex) => {
    if (messageIndex >= cutoff) return message;

    let messageChanged = false;
    const parts = message.parts.map((part) => {
      if (typeof part !== 'object' || part === null) return part;

      const record = part as unknown as {
        type?: unknown;
        state?: unknown;
        output?: unknown;
      };

      if (
        typeof record.type !== 'string' ||
        !PRUNABLE_TOOL_TYPES.has(record.type) ||
        record.state !== 'output-available' ||
        !isToolResultObject(record.output) ||
        typeof record.output.output !== 'string'
      ) {
        return part;
      }

      const original = record.output.output;
      if (Buffer.byteLength(original, 'utf8') <= maxOutputBytes) return part;

      const toolName = record.type.replace(/^tool-/, '');
      const tombstone = `[Pruned ${toolName} output (${original.length} chars) to preserve context; call ${toolName} again if needed]`;

      prunedCount += 1;
      savedChars += Math.max(0, original.length - tombstone.length);
      messageChanged = true;
      changed = true;

      return {
        ...part,
        output: { ...record.output, output: tombstone },
      } as FeedPart;
    });

    return messageChanged ? { ...message, parts } : message;
  });

  return {
    messages: changed ? prunedMessages : messages,
    prunedCount,
    savedChars,
  };
}
