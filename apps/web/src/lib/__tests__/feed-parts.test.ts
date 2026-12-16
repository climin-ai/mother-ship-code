import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { UIMessage } from 'ai';
import { describe, expect, it } from 'vitest';
import { AgentFeed } from '@/components/canvas/AgentFeed';
import { hasRenderableParts, isRenderableFeedPart, visibleFeedMessages } from '../feed-parts';

function part(value: unknown): UIMessage['parts'][number] {
  return value as UIMessage['parts'][number];
}

function message(id: string, role: UIMessage['role'], parts: unknown[]): UIMessage {
  return { id, role, parts: parts as UIMessage['parts'] };
}

describe('feed part renderability', () => {
  it('skips empty and whitespace-only text parts', () => {
    expect(isRenderableFeedPart(part({ type: 'text', text: '' }))).toBe(false);
    expect(isRenderableFeedPart(part({ type: 'text', text: '   \n ' }))).toBe(false);
    expect(isRenderableFeedPart(part({ type: 'text', text: 'hello' }))).toBe(true);
  });

  it('keeps tool, approval and valid attachment parts', () => {
    expect(isRenderableFeedPart(part({ type: 'tool-list_files', state: 'success' }))).toBe(true);
    expect(isRenderableFeedPart(part({ type: 'data-approval-request' }))).toBe(true);
    expect(
      isRenderableFeedPart(part({ type: 'data-attachment', data: { id: 'att-1', kind: 'text' } })),
    ).toBe(true);
    expect(
      isRenderableFeedPart(part({ type: 'data-attachment', data: { id: 'https://evil' } })),
    ).toBe(false);
  });

  it('drops empty assistant placeholders while keeping user turns', () => {
    const messages = [
      message('u1', 'user', [{ type: 'text', text: 'Hello' }]),
      message('a-empty', 'assistant', [{ type: 'text', text: '' }]),
      message('a-tool', 'assistant', [{ type: 'tool-list_files', state: 'success' }]),
    ];

    expect(hasRenderableParts(messages[1]!.parts)).toBe(false);
    expect(visibleFeedMessages(messages).map((entry) => entry.id)).toEqual(['u1', 'a-tool']);
  });
});

describe('AgentFeed empty assistant suppression', () => {
  it('does not render an orphan Mothership row for an empty failed assistant message', () => {
    const html = renderToStaticMarkup(
      createElement(AgentFeed, {
        messages: [
          message('u1', 'user', [{ type: 'text', text: 'Run this' }]),
          message('a-empty', 'assistant', [{ type: 'text', text: '   ' }]),
        ],
      }),
    );

    expect(html).toContain('Run this');
    expect(html).toContain('You');
    expect(html).not.toContain('Mothership');
  });

  it('falls back to the empty state when only an empty assistant message exists', () => {
    const html = renderToStaticMarkup(
      createElement(AgentFeed, {
        messages: [message('a-empty', 'assistant', [{ type: 'text', text: '' }])],
      }),
    );

    expect(html).toContain('No prompts yet');
    expect(html).not.toContain('Mothership');
  });
});
