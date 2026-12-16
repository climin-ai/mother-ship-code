import type { UIMessage } from 'ai';
import { readAttachmentReference } from '@/lib/attachment-cards';

/**
 * R2: whether a message part renders anything visible in the feed.
 *
 * A failed run can leave an assistant message with an empty text part and no
 * tool call; skipping it prevents an orphan "Mothership" label row.
 */
export function isRenderableFeedPart(part: UIMessage['parts'][number]): boolean {
  const type = (part as { type?: unknown }).type;

  if (type === 'text') {
    const text = (part as { text?: unknown }).text;
    return typeof text === 'string' && text.trim().length > 0;
  }

  if (type === 'data-attachment') {
    return readAttachmentReference(part as { type?: string; data?: unknown }) !== null;
  }

  if (type === 'data-approval-request') return true;
  return typeof type === 'string' && type.startsWith('tool-');
}

export function hasRenderableParts(parts: UIMessage['parts']): boolean {
  return parts.some(isRenderableFeedPart);
}

/** Drop assistant placeholders that have nothing to render; keep user turns. */
export function visibleFeedMessages(messages: UIMessage[]): UIMessage[] {
  return messages.filter(
    (message) => message.role !== 'assistant' || hasRenderableParts(message.parts),
  );
}
