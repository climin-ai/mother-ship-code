import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  createOpenAICompatible: vi.fn(),
  generateText: vi.fn(),
  lookup: vi.fn(),
}));

vi.mock('@ai-sdk/openai-compatible', () => ({
  createOpenAICompatible: mocks.createOpenAICompatible,
}));

vi.mock('ai', () => ({
  generateText: mocks.generateText,
}));

vi.mock('node:dns/promises', () => ({
  lookup: mocks.lookup,
}));

const { defaultCompactSummarizer } = await import('../compact.service.js');

function input(baseUrl: string) {
  return {
    provider: {
      id: 'prov-compact',
      name: 'Compact',
      slug: 'custom',
      base_url: baseUrl,
      api_key_encrypted: null,
      default_model: 'model',
      is_default: 1,
      created_at: '2026-12-15T00:00:00.000Z',
      updated_at: '2026-12-15T00:00:00.000Z',
      deleted_at: null,
    } as never,
    modelId: 'model',
    transcript: 'USER: hi',
    diffSummary: 'files_changed: 0',
    prompt: 'summarize',
    abortSignal: new AbortController().signal,
  };
}

beforeEach(() => {
  mocks.createOpenAICompatible.mockReset();
  mocks.generateText.mockReset();
  mocks.lookup.mockReset();
  mocks.lookup.mockResolvedValue([{ address: '127.0.0.1', family: 4 }]);
  mocks.createOpenAICompatible.mockReturnValue((modelId: string) => ({ modelId }));
  mocks.generateText.mockResolvedValue({ text: '## Goal\n\nSummary' });
});

describe('AUD-04 compact provider destination enforcement', () => {
  it.each([
    'http://169.254.169.254/v1',
    'http://[::ffff:a9fe:a9fe]/v1',
    'http://metadata.google.internal/v1',
    'http://runner:3001/v1',
  ])('refuses blocked provider URL %s before creating a client', async (baseUrl) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await expect(defaultCompactSummarizer(input(baseUrl))).rejects.toMatchObject({
        code: 'UPSTREAM_ERROR',
      });
      expect(mocks.createOpenAICompatible).not.toHaveBeenCalled();
      expect(mocks.generateText).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });

  it('refuses a hostname resolving to metadata before creating a client', async () => {
    mocks.lookup.mockResolvedValueOnce([{ address: '169.254.169.254', family: 4 }]);
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await expect(
        defaultCompactSummarizer(input('https://gateway.internal/v1')),
      ).rejects.toMatchObject({ code: 'UPSTREAM_ERROR' });
      expect(mocks.createOpenAICompatible).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });

  it('passes a safe fetch wrapper to an allowed provider', async () => {
    const result = await defaultCompactSummarizerAllowed();
    expect(result).toBe('## Goal\n\nSummary');
    const options = mocks.createOpenAICompatible.mock.calls[0]?.[0] as {
      baseURL: string;
      fetch?: unknown;
    };
    expect(options.baseURL).toBe('http://127.0.0.1:11434/v1');
    expect(typeof options.fetch).toBe('function');
    expect(mocks.generateText).toHaveBeenCalledTimes(1);
  });
});

async function defaultCompactSummarizerAllowed(): Promise<string> {
  return defaultCompactSummarizer(input('http://127.0.0.1:11434/v1'));
}
