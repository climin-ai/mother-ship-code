import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UIMessage } from 'ai';
import { config } from '../../config.js';

const mocks = vi.hoisted(() => ({
  completeRun: vi.fn(),
  addSessionUsage: vi.fn(),
  insertRun: vi.fn(),
  insertMessage: vi.fn(),
  insertToolCall: vi.fn(),
  completeToolCall: vi.fn(),
  streamText: vi.fn(),
  runTool: vi.fn(),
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

vi.mock('../tools/index.js', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return { ...actual, runTool: mocks.runTool };
});

const { runAgentTurn } = await import('../orchestrator.js');

let tempRoot = '';
let originalWorkspacesDir = '';
let capturedOptions: {
  tools?: Record<string, { execute: (args: unknown) => Promise<unknown> }>;
} = {};

const SESSION_ID = 'sess-tool-error';

const session = {
  id: SESSION_ID,
  workspace_id: 'ws-tool-error',
  provider_id: 'prov-tool-error',
  title: 'tool error',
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

const provider = {
  id: 'prov-tool-error',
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

beforeAll(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'mothership-orch-tool-error-'));
  originalWorkspacesDir = config.workspacesDir;
  config.workspacesDir = path.join(tempRoot, 'workspaces');
  await fs.mkdir(path.join(config.workspacesDir, 'usage'), { recursive: true });
});

afterAll(async () => {
  config.workspacesDir = originalWorkspacesDir;
  await fs.rm(tempRoot, { recursive: true, force: true });
});

beforeEach(() => {
  capturedOptions = {};
  mocks.streamText.mockReset();
  mocks.runTool.mockReset();
  mocks.completeToolCall.mockClear();
  mocks.insertToolCall.mockClear();
  mocks.streamText.mockImplementation((options: typeof capturedOptions) => {
    capturedOptions = options;
    return { toUIMessageStream: () => ({}) };
  });
});

describe('Security B3 orchestrator tool error sanitization', () => {
  it('records and throws only a safe summary for an unexpected non-ApiError tool failure', async () => {
    const workspace = {
      id: 'ws-tool-error',
      name: 'usage',
      slug: 'usage',
      repo_url: 'https://example.test/repo.git',
      default_branch: 'main',
      local_path: path.join(config.workspacesDir, 'usage'),
      github_pat_encrypted: null,
      default_permission_mode: 'workspace_jail',
      has_plan_md: 0,
      created_at: '2026-12-15T00:00:00.000Z',
      updated_at: '2026-12-15T00:00:00.000Z',
      deleted_at: null,
    } as never;

    await runAgentTurn({
      session,
      workspace,
      provider,
      modelId: 'mock-model',
      permissionMode: 'workspace_jail',
      uiMessages: [
        { id: 'm1', role: 'user', parts: [{ type: 'text', text: 'hi' }] },
      ] as UIMessage[],
      mode: 'build',
      writer: { merge: vi.fn() } as never,
      abortSignal: new AbortController().signal,
    });

    const tool = capturedOptions.tools?.list_files;
    expect(tool).toBeDefined();

    const secretToken = 'ghp_SYNTHETICTOOLSECRET1234567890';
    const internalUrl = 'http://runner:3001/exec';
    mocks.runTool.mockRejectedValue(
      new Error(
        `unexpected failure at ${internalUrl} token=SYNTHETIC-TOOL-SECRET ${secretToken} path=${config.workspacesDir} data=${config.dataDir}`,
      ),
    );
    const logs: string[] = [];
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(' '));
    });

    try {
      const thrown = (await tool!.execute({}).catch((error: unknown) => error)) as Error;
      expect(thrown.message).toBe('Tool failed unexpectedly');

      const recorded = mocks.completeToolCall.mock.calls.at(-1)?.[0] as Record<string, unknown>;
      expect(recorded.status).toBe('error');
      expect(recorded.output_preview).toBe('Tool failed unexpectedly');
      for (const sensitive of [
        secretToken,
        'SYNTHETIC-TOOL-SECRET',
        internalUrl,
        config.workspacesDir,
        config.dataDir,
      ]) {
        expect(String(recorded.output_preview)).not.toContain(sensitive);
      }

      const logText = logs.join('\n');
      expect(logText).toContain('[agent] tool execution failed');
      for (const sensitive of [
        secretToken,
        'SYNTHETIC-TOOL-SECRET',
        internalUrl,
        config.workspacesDir,
        config.dataDir,
      ]) {
        expect(logText).not.toContain(sensitive);
      }
    } finally {
      consoleSpy.mockRestore();
    }
  });
});
