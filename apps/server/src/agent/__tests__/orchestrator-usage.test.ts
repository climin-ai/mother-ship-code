import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { UIMessage } from 'ai';

/**
 * D6-R2b: the aggregate fallback must reach the run through the real
 * `onFinish` wiring, not only through the meter.
 *
 * `streamText` is stubbed so the orchestrator's own callbacks can be driven with
 * an exact sequence, while every other module — the meter, the finaliser, the
 * prompt builder — stays real. `completeRun` and `addSessionUsage` are captured
 * instead of writing to SQLite.
 */
const mocks = vi.hoisted(() => ({
  completeRun: vi.fn(),
  addSessionUsage: vi.fn(),
  insertRun: vi.fn(),
  insertMessage: vi.fn(),
  insertToolCall: vi.fn(),
  completeToolCall: vi.fn(),
  streamText: vi.fn(),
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

const { runAgentTurn } = await import('../orchestrator.js');

const SESSION_ID = 'sess-usage';

const session = {
  id: SESSION_ID,
  workspace_id: 'ws-usage',
  provider_id: 'prov-usage',
  title: 'usage wiring',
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

const workspace = {
  id: 'ws-usage',
  name: 'usage',
  slug: 'usage',
  repo_url: 'https://example.test/repo.git',
  default_branch: 'main',
  local_path: '/tmp/usage-workspace',
  github_pat_encrypted: null,
  default_permission_mode: 'workspace_jail',
  has_plan_md: 0,
  created_at: '2026-12-15T00:00:00.000Z',
  updated_at: '2026-12-15T00:00:00.000Z',
  deleted_at: null,
} as never;

const provider = {
  id: 'prov-usage',
  name: 'Mock',
  slug: 'custom',
  base_url: 'http://127.0.0.1:1/v1',
  api_key_encrypted: null,
  default_model: 'mock-model',
  is_default: 1,
  created_at: '2026-12-15T00:00:00.000Z',
  updated_at: '2026-12-15T00:00:00.000Z',
  deleted_at: null,
} as never;

/** Drive the orchestrator with a fixed callback sequence. */
function streamWith(sequence: {
  steps: Array<Record<string, number>>;
  totalUsage: Record<string, number> | null;
}): void {
  mocks.streamText.mockImplementation(
    (options: {
      onStepFinish?: (event: { usage: Record<string, number> }) => void;
      onFinish?: (event: {
        text: string;
        usage: Record<string, number>;
        totalUsage: Record<string, number> | undefined;
        finishReason: string;
      }) => void;
    }) => {
      for (const usage of sequence.steps) {
        options.onStepFinish?.({ usage });
      }

      options.onFinish?.({
        text: 'done',
        usage: sequence.steps.at(-1) ?? {},
        totalUsage: sequence.totalUsage ?? undefined,
        finishReason: 'stop',
      });

      return { toUIMessageStream: () => ({}) };
    },
  );
}

async function turn(): Promise<void> {
  await runAgentTurn({
    session,
    workspace,
    provider,
    modelId: 'mock-model',
    permissionMode: 'workspace_jail',
    uiMessages: [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] as UIMessage[],
    mode: 'build',
    writer: { merge: vi.fn() } as never,
    abortSignal: new AbortController().signal,
  });
}

function recorded(): Record<string, unknown> {
  return mocks.completeRun.mock.calls.at(-1)?.[0] as Record<string, unknown>;
}

describe('D6-R2b aggregate fallback wiring', () => {
  beforeEach(() => {
    mocks.completeRun.mockClear();
    mocks.addSessionUsage.mockClear();
    mocks.streamText.mockReset();
  });

  it('uses the aggregate when the only step callback is empty', async () => {
    streamWith({ steps: [{}], totalUsage: { inputTokens: 80, outputTokens: 12 } });

    await turn();

    const run = recorded();

    // Consumption is preserved…
    expect(mocks.addSessionUsage).toHaveBeenLastCalledWith(SESSION_ID, 92, 0);
    expect(run.input_tokens).toBe(80);
    expect(run.output_tokens).toBe(12);
    // …and no window is invented from a cumulative aggregate.
    expect(run.context_tokens).toBeNull();
    expect(run.status).toBe('completed');
  });

  it('uses the aggregate when no step callback fires at all', async () => {
    streamWith({ steps: [], totalUsage: { inputTokens: 80, outputTokens: 12 } });

    await turn();

    expect(mocks.addSessionUsage).toHaveBeenLastCalledWith(SESSION_ID, 92, 0);
    expect(recorded().context_tokens).toBeNull();
  });

  it('never adds the aggregate on top of a completed step', async () => {
    streamWith({
      steps: [{ inputTokens: 100, outputTokens: 10 }],
      // A cumulative aggregate that would double the run if it were added.
      totalUsage: { inputTokens: 180, outputTokens: 22 },
    });

    await turn();

    const run = recorded();

    expect(run.input_tokens).toBe(100);
    expect(run.output_tokens).toBe(10);
    // The finished step is authoritative for the window.
    expect(run.context_tokens).toBe(110);
    expect(mocks.addSessionUsage).toHaveBeenLastCalledWith(SESSION_ID, 110, 0);
  });

  it('keeps every completed step and ignores the aggregate', async () => {
    streamWith({
      steps: [
        { inputTokens: 100, outputTokens: 10 },
        { inputTokens: 150, outputTokens: 20 },
      ],
      totalUsage: { inputTokens: 250, outputTokens: 30 },
    });

    await turn();

    expect(recorded().input_tokens).toBe(250);
    expect(recorded().output_tokens).toBe(30);
    expect(recorded().context_tokens).toBe(170);
    expect(mocks.addSessionUsage).toHaveBeenLastCalledWith(SESSION_ID, 280, 0);
  });

  it('clears the window when the last step is empty after a real one', async () => {
    streamWith({
      steps: [{ inputTokens: 100, outputTokens: 10 }, {}],
      totalUsage: null,
    });

    await turn();

    expect(recorded().input_tokens).toBe(100);
    expect(recorded().output_tokens).toBe(10);
    expect(recorded().context_tokens).toBeNull();
    expect(mocks.addSessionUsage).toHaveBeenLastCalledWith(SESSION_ID, 110, 0);
  });
});
