import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { issueSessionToken } from '../../auth/middleware.js';
import { config, SESSION_COOKIE_NAME } from '../../config.js';
import { getDb, initDatabase } from '../../db/client.js';
import { runMigrations, seedDatabase } from '../../db/migrations.js';
import { insertSession, insertWorkspace } from '../../db/queries.js';

const mocks = vi.hoisted(() => ({ runAgentTurn: vi.fn() }));

vi.mock('../../agent/orchestrator.js', () => ({
  runAgentTurn: mocks.runAgentTurn,
}));

let app: { request: (input: string | Request, init?: RequestInit) => Promise<Response> };
let cookie = '';
let workspaceId = '';
let sessionId = '';
let tempRoot = '';

beforeAll(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'mothership-chat-error-'));
  config.dataDir = path.join(tempRoot, 'data');
  config.workspacesDir = path.join(tempRoot, 'workspaces');
  await fs.mkdir(config.dataDir, { recursive: true });
  await fs.mkdir(config.workspacesDir, { recursive: true });
  config.databasePath = path.join(config.dataDir, 'mothership.db');

  const db = initDatabase();
  runMigrations(db);
  seedDatabase(db);
  getDb();

  workspaceId = randomUUID();
  insertWorkspace({
    id: workspaceId,
    name: 'chat-error',
    slug: 'chat-error',
    repo_url: 'https://github.com/fixture/chat-error',
    default_branch: 'main',
    local_path: path.join(config.workspacesDir, 'chat-error'),
    github_pat_encrypted: null,
    default_permission_mode: 'workspace_jail',
    has_plan_md: false,
  });

  sessionId = randomUUID();
  insertSession({
    id: sessionId,
    workspace_id: workspaceId,
    kind: 'code',
    provider_id: 'prov_fireworks',
    title: 'error test',
    model_id: 'accounts/fireworks/models/deepseek-v3p1',
    mode: 'build',
    reasoning_effort: 'max',
    permission_mode: 'workspace_jail',
  });

  cookie = `${SESSION_COOKIE_NAME}=${await issueSessionToken()}`;
  const { createApp } = await import('../../app.js');
  app = createApp() as unknown as typeof app;
});

afterAll(async () => {
  await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
});

beforeEach(() => {
  mocks.runAgentTurn.mockReset();
});

describe('Security B3 upstream SSE error sanitization', () => {
  it('streams only a fixed upstream error summary and keeps redacted diagnostics on the server', async () => {
    const secretToken = 'ghp_SYNTHETICCHATSECRET1234567890';
    const internalUrl = 'http://runner:3001/exec';
    mocks.runAgentTurn.mockRejectedValueOnce(
      new Error(
        `upstream failed at ${internalUrl} using token=SYNTHETIC-CHAT-SECRET with ${secretToken} under ${config.dataDir} and ${config.workspacesDir}`,
      ),
    );
    const logs: string[] = [];
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(' '));
    });

    const response = await app.request('http://mothership.test/api/v1/chat', {
      method: 'POST',
      headers: {
        cookie,
        host: 'mothership.test',
        origin: 'http://mothership.test',
        'content-type': 'application/json',
        'x-forwarded-for': '10.88.0.1',
      },
      body: JSON.stringify({
        session_id: sessionId,
        workspace_id: workspaceId,
        provider_id: 'prov_fireworks',
        messages: [{ id: randomUUID(), role: 'user', parts: [{ type: 'text', text: 'trigger' }] }],
      }),
    });

    expect(response.status).toBe(200);
    const streamText = await response.text();
    expect(streamText).toContain('Upstream error');
    for (const sensitive of [
      secretToken,
      'SYNTHETIC-CHAT-SECRET',
      internalUrl,
      config.dataDir,
      config.workspacesDir,
      'upstream failed at',
    ]) {
      expect(streamText).not.toContain(sensitive);
    }

    const logText = logs.join('\n');
    expect(logText).toContain('[chat] upstream stream error');
    for (const sensitive of [
      secretToken,
      'SYNTHETIC-CHAT-SECRET',
      internalUrl,
      config.dataDir,
      config.workspacesDir,
    ]) {
      expect(logText).not.toContain(sensitive);
    }
    consoleSpy.mockRestore();
  });
});
