import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ModelMessage, UIMessage } from 'ai';

const mocks = vi.hoisted(() => ({
  completeRun: vi.fn(),
  addSessionUsage: vi.fn(),
  insertRun: vi.fn(),
  insertMessage: vi.fn(),
  insertToolCall: vi.fn(),
  completeToolCall: vi.fn(),
  discardRunApprovals: vi.fn(),
  convertToModelMessages: vi.fn(async () => []),
  streamText: vi.fn(),
  createOpenAICompatible: vi.fn(),
}));

vi.mock('../../db/queries.js', () => ({
  completeRun: mocks.completeRun,
  addSessionUsage: mocks.addSessionUsage,
  insertRun: mocks.insertRun,
  insertMessage: mocks.insertMessage,
  insertToolCall: mocks.insertToolCall,
  completeToolCall: mocks.completeToolCall,
}));

vi.mock('../approvals.js', () => ({
  createApproval: vi.fn(),
  discardRunApprovals: mocks.discardRunApprovals,
}));

vi.mock('ai', () => ({
  streamText: mocks.streamText,
  convertToModelMessages: mocks.convertToModelMessages,
  stepCountIs: vi.fn(() => () => false),
  tool: vi.fn((definition: unknown) => definition),
}));

vi.mock('@ai-sdk/openai-compatible', () => ({
  createOpenAICompatible: mocks.createOpenAICompatible,
}));

const { runAgentTurn, decodeDataUrlToBytes, inlineDataUrlModelParts, safeInlineMediaDownload } =
  await import('../orchestrator.js');

const session = {
  id: 'sess-provider-destination',
  workspace_id: 'ws-provider-destination',
  provider_id: 'prov-provider-destination',
  title: 'provider destination',
  model_id: 'mock-model',
  mode: 'build',
  reasoning_effort: 'max',
  permission_mode: 'workspace_jail',
  total_tokens: 0,
  total_cost_usd: 0,
  last_activity_at: '2026-12-15T00:00:00.000Z',
  created_at: '2026-12-15T00:00:00.000Z',
  updated_at: '2026-12-15T00:00:00.000Z',
  deleted_at: null,
} as never;

function provider(baseUrl: string) {
  return {
    id: 'prov-provider-destination',
    name: 'Mock',
    slug: 'custom',
    base_url: baseUrl,
    api_key_encrypted: null,
    default_model: 'mock-model',
    is_default: 1,
    created_at: '2026-12-15T00:00:00.000Z',
    updated_at: '2026-12-15T00:00:00.000Z',
    deleted_at: null,
  } as never;
}

function turn(baseUrl: string): Promise<void> {
  return runAgentTurn({
    session,
    workspace: null,
    provider: provider(baseUrl),
    modelId: 'mock-model',
    permissionMode: 'workspace_jail',
    uiMessages: [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] as UIMessage[],
    mode: 'chat',
    writer: { merge: vi.fn() } as never,
    abortSignal: new AbortController().signal,
  });
}

beforeEach(() => {
  mocks.createOpenAICompatible.mockReset();
  mocks.streamText.mockReset();
  mocks.insertRun.mockClear();
  mocks.completeRun.mockClear();
  mocks.discardRunApprovals.mockClear();
  mocks.convertToModelMessages.mockReset();
  mocks.convertToModelMessages.mockResolvedValue([]);
  mocks.createOpenAICompatible.mockReturnValue((modelId: string) => ({ modelId }));
  mocks.streamText.mockReturnValue({ toUIMessageStream: () => ({}) });
});

describe('AUD-04 orchestrator provider destination enforcement', () => {
  it.each([
    'http://169.254.169.254/v1',
    'http://[::ffff:a9fe:a9fe]/v1',
    'http://metadata.google.internal/v1',
    'http://runner:3001/v1',
  ])('refuses blocked provider URL %s before creating a provider client', async (baseUrl) => {
    await expect(turn(baseUrl)).rejects.toMatchObject({ code: 'SANDBOX_VIOLATION' });
    expect(mocks.createOpenAICompatible).not.toHaveBeenCalled();
    expect(mocks.streamText).not.toHaveBeenCalled();
  });

  it('passes a redirect-refusing safe fetch to the allowed provider client', async () => {
    await turn('http://127.0.0.1:11434/v1');

    expect(mocks.createOpenAICompatible).toHaveBeenCalledTimes(1);
    const options = mocks.createOpenAICompatible.mock.calls[0]?.[0] as {
      baseURL: string;
      fetch?: unknown;
    };
    expect(options.baseURL).toBe('http://127.0.0.1:11434/v1');
    expect(typeof options.fetch).toBe('function');
    expect(mocks.streamText).toHaveBeenCalledTimes(1);
  });

  it('passes the inline media download guard to streamText', async () => {
    await turn('http://127.0.0.1:11434/v1');

    const options = mocks.streamText.mock.calls[0]?.[0] as {
      experimental_download?: unknown;
    };
    expect(options.experimental_download).toBe(safeInlineMediaDownload);
  });

  it('finalises a run as failed if setup throws before streamText starts', async () => {
    mocks.convertToModelMessages.mockRejectedValueOnce(new Error('conversion failed'));

    await expect(turn('http://127.0.0.1:11434/v1')).rejects.toThrow('conversion failed');

    expect(mocks.insertRun).toHaveBeenCalledTimes(1);
    expect(mocks.completeRun).toHaveBeenCalledTimes(1);
    expect(mocks.completeRun).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'failed', error_code: 'UPSTREAM_ERROR' }),
    );
    expect(mocks.discardRunApprovals).toHaveBeenCalledTimes(1);
  });

  it('skips inserting a run when abortSignal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();

    await runAgentTurn({
      session,
      workspace: null,
      provider: provider('http://127.0.0.1:11434/v1'),
      modelId: 'mock-model',
      permissionMode: 'workspace_jail',
      uiMessages: [
        { id: 'm1', role: 'user', parts: [{ type: 'text', text: 'hi' }] },
      ] as UIMessage[],
      mode: 'chat',
      writer: { merge: vi.fn() } as never,
      abortSignal: controller.signal,
    });

    expect(mocks.insertRun).not.toHaveBeenCalled();
    expect(mocks.streamText).not.toHaveBeenCalled();
  });

  it('removes its abort listener when a run finishes normally', async () => {
    const controller = new AbortController();
    const removeSpy = vi.spyOn(controller.signal, 'removeEventListener');

    await runAgentTurn({
      session,
      workspace: null,
      provider: provider('http://127.0.0.1:11434/v1'),
      modelId: 'mock-model',
      permissionMode: 'workspace_jail',
      uiMessages: [
        { id: 'm1', role: 'user', parts: [{ type: 'text', text: 'hi' }] },
      ] as UIMessage[],
      mode: 'chat',
      writer: { merge: vi.fn() } as never,
      abortSignal: controller.signal,
    });

    const streamArgs = mocks.streamText.mock.calls[0]?.[0] as {
      onFinish?: (args: {
        text: string;
        usage: undefined;
        totalUsage: undefined;
        finishReason: string;
      }) => void;
    };
    streamArgs.onFinish?.({
      text: 'done',
      usage: undefined,
      totalUsage: undefined,
      finishReason: 'stop',
    });

    expect(removeSpy).toHaveBeenCalledWith('abort', expect.any(Function));
  });
});

describe('F4 inline data URL media normalization', () => {
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  );
  const dataUrl = `data:image/png;base64,${png.toString('base64')}`;

  it('decodes inline base64 data URLs from strings and URL objects without I/O', () => {
    const fromString = decodeDataUrlToBytes(dataUrl);
    const fromUrl = decodeDataUrlToBytes(new URL(dataUrl));

    expect(fromString).not.toBeNull();
    expect(fromUrl).not.toBeNull();
    expect(fromString?.mediaType).toBe('image/png');
    expect(fromUrl?.mediaType).toBe('image/png');
    expect(Buffer.from(fromString!.bytes).equals(png)).toBe(true);
    expect(Buffer.from(fromUrl!.bytes).equals(png)).toBe(true);
    expect(fromString!.bytes).toBeInstanceOf(Uint8Array);

    expect(decodeDataUrlToBytes('https://example.test/image.png')).toBeNull();
    expect(decodeDataUrlToBytes(new URL('https://example.test/image.png'))).toBeNull();
    expect(() => decodeDataUrlToBytes('data:image/png,raw-bytes')).toThrow(/base64/i);
    expect(() => decodeDataUrlToBytes('data:image/png;base64')).toThrow(/Invalid data URL/i);
  });

  it('normalizes inline file and image parts to Uint8Array while preserving mediaType', () => {
    const messages: ModelMessage[] = [
      {
        role: 'user',
        content: [
          { type: 'text', text: 'look' },
          { type: 'image', image: dataUrl, mediaType: 'image/png' },
          { type: 'image', image: new URL(dataUrl) },
          { type: 'file', data: dataUrl, mediaType: 'image/png', filename: 'shot.png' },
          { type: 'image', image: 'https://example.test/external.png', mediaType: 'image/png' },
        ],
      },
      {
        role: 'assistant',
        content: [
          {
            type: 'file',
            data: new URL(dataUrl),
            mediaType: 'image/png',
            filename: 'assistant.png',
          },
        ],
      },
      { role: 'system', content: 'system prompt' },
    ];

    const normalized = inlineDataUrlModelParts(messages);
    const user = normalized[0];
    const assistant = normalized[1];

    expect(user.role).toBe('user');
    if (user.role !== 'user' || !Array.isArray(user.content))
      throw new Error('unexpected user shape');
    const userParts = user.content;
    expect(userParts[0]).toEqual({ type: 'text', text: 'look' });
    expect(userParts[1]).toMatchObject({ type: 'image', mediaType: 'image/png' });
    expect(Buffer.from((userParts[1] as { image: Uint8Array }).image).equals(png)).toBe(true);
    expect(userParts[2]).toMatchObject({ type: 'image', mediaType: 'image/png' });
    expect(Buffer.from((userParts[2] as { image: Uint8Array }).image).equals(png)).toBe(true);
    expect(userParts[3]).toMatchObject({
      type: 'file',
      mediaType: 'image/png',
      filename: 'shot.png',
    });
    expect(Buffer.from((userParts[3] as { data: Uint8Array }).data).equals(png)).toBe(true);
    expect(userParts[4]).toEqual({
      type: 'image',
      image: 'https://example.test/external.png',
      mediaType: 'image/png',
    });

    expect(assistant.role).toBe('assistant');
    if (assistant.role !== 'assistant' || !Array.isArray(assistant.content)) {
      throw new Error('unexpected assistant shape');
    }
    const assistantPart = assistant.content[0] as { data: Uint8Array; mediaType: string };
    expect(assistantPart.mediaType).toBe('image/png');
    expect(Buffer.from(assistantPart.data).equals(png)).toBe(true);

    // The original converted messages are not mutated.
    const originalPart = (messages[0] as { content: Array<{ data?: unknown }> }).content[3];
    expect(typeof originalPart?.data).toBe('string');
  });

  it('experimental_download decodes data URLs in-process and refuses external URLs', async () => {
    const decoded = await safeInlineMediaDownload([
      { url: new URL(dataUrl), isUrlSupportedByModel: false },
      {
        url: new URL('data:image/png;base64,' + png.toString('base64')),
        isUrlSupportedByModel: true,
      },
    ]);

    expect(decoded).toHaveLength(2);
    expect(decoded[0]?.mediaType).toBe('image/png');
    expect(decoded[1]?.mediaType).toBe('image/png');
    expect(Buffer.from(decoded[0]!.data).equals(png)).toBe(true);
    expect(Buffer.from(decoded[1]!.data).equals(png)).toBe(true);

    for (const url of [
      'http://127.0.0.1/image.png',
      'https://example.test/image.png',
      'file:///etc/passwd',
    ]) {
      await expect(
        safeInlineMediaDownload([{ url: new URL(url), isUrlSupportedByModel: false }]),
        url,
      ).rejects.toThrow('External media URL downloads are disabled');
    }
  });
});
