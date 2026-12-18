import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { UIMessage } from 'ai';

const mocks = vi.hoisted(() => ({
  completeRun: vi.fn(),
  addSessionUsage: vi.fn(),
  insertRun: vi.fn(),
  insertMessage: vi.fn(),
  insertToolCall: vi.fn(),
  completeToolCall: vi.fn(),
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
  discardRunApprovals: vi.fn(),
}));

vi.mock('ai', () => ({
  streamText: mocks.streamText,
  convertToModelMessages: vi.fn(async () => []),
  stepCountIs: vi.fn(() => () => false),
  tool: vi.fn((definition: unknown) => definition),
}));

vi.mock('@ai-sdk/openai-compatible', () => ({
  createOpenAICompatible: mocks.createOpenAICompatible,
}));

const { runAgentTurn } = await import('../orchestrator.js');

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
});
