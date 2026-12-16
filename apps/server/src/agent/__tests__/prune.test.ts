import { convertToModelMessages, type UIMessage } from 'ai';
import { describe, expect, it } from 'vitest';
import { pruneModelMessages, PRUNE_DEFAULT_MAX_OUTPUT_BYTES } from '../prune.js';

function message(id: string, role: UIMessage['role'], parts: UIMessage['parts']): UIMessage {
  return { id, role, parts };
}

function toolPart(
  type: string,
  output: string,
  state = 'output-available',
): UIMessage['parts'][number] {
  return {
    type: `tool-${type}`,
    toolCallId: `call-${type}`,
    state,
    input: { path: 'big.txt' },
    output: { ok: true, output },
  } as unknown as UIMessage['parts'][number];
}

const BIG = 'x'.repeat(PRUNE_DEFAULT_MAX_OUTPUT_BYTES + 500);

describe('G7.1 pruneModelMessages', () => {
  it('protects the latest four messages and prunes bulky older read-only outputs without mutating the input', () => {
    const oldAssistant = message('old-assistant', 'assistant', [
      toolPart('read_file', BIG),
      toolPart('git_diff', BIG),
      toolPart('list_files', 'short'),
      toolPart('write_file', BIG),
      toolPart('read_file', BIG, 'output-error'),
    ]);
    const recentAssistant = message('recent-assistant', 'assistant', [toolPart('read_file', BIG)]);
    const messages = [
      message('old-user', 'user', [{ type: 'text', text: 'old' }]),
      oldAssistant,
      message('recent-user', 'user', [{ type: 'text', text: 'recent' }]),
      recentAssistant,
      message('recent-user-2', 'user', [{ type: 'text', text: 'more' }]),
      message('recent-assistant-2', 'assistant', [{ type: 'text', text: 'done' }]),
    ];
    const before = JSON.stringify(messages);

    const result = pruneModelMessages(messages);

    expect(result.prunedCount).toBe(2);
    expect(result.savedChars).toBeGreaterThan(0);
    // The original input is untouched, including persisted tool output.
    expect(JSON.stringify(messages)).toBe(before);
    const originalPart = oldAssistant.parts[0] as unknown as { output: { output: string } };
    expect(originalPart.output.output).toBe(BIG);

    const prunedAssistant = result.messages[1]!;
    const prunedPart = prunedAssistant.parts[0] as unknown as {
      output: { ok: boolean; output: string };
    };
    expect(prunedPart.output).toEqual({
      ok: true,
      output: expect.stringContaining('[Pruned read_file output'),
    });
    expect(prunedPart.output.output).toContain('call read_file again if needed');
    // Non-prunable/error/write/recent parts are preserved.
    expect(
      (prunedAssistant.parts[2] as unknown as { output: { output: string } }).output.output,
    ).toBe('short');
    expect(
      (prunedAssistant.parts[3] as unknown as { output: { output: string } }).output.output,
    ).toBe(BIG);
    expect(
      (prunedAssistant.parts[4] as unknown as { output: { output: string } }).output.output,
    ).toBe(BIG);
    expect(
      (result.messages[3]!.parts[0] as unknown as { output: { output: string } }).output.output,
    ).toBe(BIG);
  });

  it('leaves the pruned messages valid for convertToModelMessages()', async () => {
    const messages = [
      message('u1', 'user', [{ type: 'text', text: 'read it' }]),
      message('a1', 'assistant', [toolPart('read_file', BIG)]),
      message('u2', 'user', [{ type: 'text', text: 'next' }]),
      message('a2', 'assistant', [{ type: 'text', text: 'ok' }]),
      message('u3', 'user', [{ type: 'text', text: 'again' }]),
      message('a3', 'assistant', [{ type: 'text', text: 'done' }]),
    ];

    const pruned = pruneModelMessages(messages, { keepRecentMessages: 4 });
    const converted = await convertToModelMessages(pruned.messages);

    expect(converted.length).toBeGreaterThan(0);
    expect(JSON.stringify(converted)).toContain('[Pruned read_file output');
    expect(JSON.stringify(converted)).not.toContain(BIG);
  });

  it('respects custom keepRecentMessages and maxOutputBytes options', () => {
    const messages = [message('a1', 'assistant', [toolPart('read_file', '12345678901')])];

    expect(pruneModelMessages(messages, { keepRecentMessages: 1 }).prunedCount).toBe(0);
    const result = pruneModelMessages(messages, { keepRecentMessages: 0, maxOutputBytes: 10 });
    expect(result.prunedCount).toBe(1);
    expect(result.messages[0]!.parts[0]).toMatchObject({
      output: { output: expect.stringContaining('call read_file again if needed') },
    });
  });
});
