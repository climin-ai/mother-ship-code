import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * End-to-end agent run against a mock OpenAI-compatible provider (PLAN.md B5).
 *
 * This is the harness A3, A4, A5, A6, A7 and B4 all deferred their behavioural
 * proof to. It boots the real app, the real SQLite database, the real tools and
 * the real streaming path — only the model is scripted, and the provider is a
 * local HTTP server, so nothing touches the network.
 *
 * `config.ts` reads `process.env` at import time, so every assignment below must
 * happen before the dynamic imports in `beforeAll`.
 */
const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'mothership-e2e-'));

process.env.NODE_ENV = 'test';
process.env.MOTHERSHIP_ADMIN_PASSWORD = 'e2e-admin-password';
process.env.MOTHERSHIP_ENCRYPTION_KEY = randomBytes(32).toString('hex');
process.env.MOTHERSHIP_JWT_SECRET = randomBytes(32).toString('hex');
process.env.DATA_DIR = path.join(tempRoot, 'data');
process.env.WORKSPACES_DIR = path.join(tempRoot, 'workspaces');
process.env.DEFAULT_PROVIDER_URL = 'http://127.0.0.1:1/v1';

const SLUG = 'e2e-demo';
const ADMIN_PASSWORD = process.env.MOTHERSHIP_ADMIN_PASSWORD;

type Step =
  | {
      kind: 'tool';
      name: 'list_files' | 'run_command' | 'write_file' | 'read_file' | 'search_code' | 'git_diff';
      args: Record<string, unknown>;
      prompt: number;
      completion: number;
    }
  | { kind: 'text'; text: string; prompt: number; completion: number; chunkDelayMs?: number };

/** The script the mock provider replays, one entry per model call. */
let script: Step[] = [];
let callCount = 0;
/** Every request body the provider received, for on-the-wire assertions. */
const requestBodies: Array<Record<string, unknown>> = [];

function git(args: string[], cwd: string): void {
  execFileSync('git', args, {
    cwd,
    stdio: 'ignore',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
}

/** An OpenAI-compatible SSE chunk. */
function chunk(delta: unknown, finishReason: string | null, usage?: unknown): string {
  return `data: ${JSON.stringify({
    id: 'chatcmpl-e2e',
    object: 'chat.completion.chunk',
    created: 1_700_000_000,
    model: 'mock-model',
    choices: [{ index: 0, delta, finish_reason: finishReason }],
    ...(usage ? { usage } : {}),
  })}\n\n`;
}

function usageChunk(prompt: number, completion: number): string {
  return `data: ${JSON.stringify({
    id: 'chatcmpl-e2e',
    object: 'chat.completion.chunk',
    created: 1_700_000_000,
    model: 'mock-model',
    choices: [],
    usage: {
      prompt_tokens: prompt,
      completion_tokens: completion,
      total_tokens: prompt + completion,
    },
  })}\n\n`;
}

const provider = http.createServer((request, response) => {
  if (!request.url?.endsWith('/chat/completions')) {
    request.resume();
    response.writeHead(404).end();
    return;
  }

  const raw: Buffer[] = [];
  request.on('data', (piece: Buffer) => raw.push(piece));
  request.on('end', () => respond(response, Buffer.concat(raw).toString('utf8')));
});

function respond(response: http.ServerResponse, body: string): void {
  try {
    requestBodies.push(JSON.parse(body) as Record<string, unknown>);
  } catch {
    requestBodies.push({});
  }

  const step = script[Math.min(callCount, script.length - 1)];
  callCount += 1;

  response.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  });

  if (!step) {
    response.write(chunk({ role: 'assistant', content: 'no script' }, 'stop'));
    response.end('data: [DONE]\n\n');
    return;
  }

  if (step.kind === 'tool') {
    response.write(
      chunk(
        {
          role: 'assistant',
          content: null,
          tool_calls: [
            {
              index: 0,
              id: `call_${callCount}`,
              type: 'function',
              function: { name: step.name, arguments: JSON.stringify(step.args) },
            },
          ],
        },
        null,
      ),
    );
    response.write(chunk({}, 'tool_calls'));
    response.write(usageChunk(step.prompt, step.completion));
    response.end('data: [DONE]\n\n');
    return;
  }

  response.write(chunk({ role: 'assistant', content: step.text }, null));

  const finish = (): void => {
    response.write(chunk({}, 'stop'));
    response.write(usageChunk(step.prompt, step.completion));
    response.end('data: [DONE]\n\n');
  };

  if (step.chunkDelayMs) {
    // Deliberately slow, so the abort test can cancel mid-stream.
    setTimeout(finish, step.chunkDelayMs);
    return;
  }

  finish();
}

let app: {
  request: (input: string, init?: RequestInit) => Promise<Response>;
};
let db: {
  prepare: (sql: string) => {
    get: (...args: unknown[]) => unknown;
    all: (...args: unknown[]) => unknown;
  };
};
let cookie = '';
let workspaceId = '';
let providerId = '';

/** A request with the session cookie and a matching Origin. */
async function api(pathname: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set('cookie', cookie);
  headers.set('host', 'mothership.test');
  headers.set('origin', 'http://mothership.test');
  if (init.body) headers.set('content-type', 'application/json');

  return app.request(`http://mothership.test${pathname}`, { ...init, headers });
}

/** Read an SSE response to the end and return the raw text. */
async function readStream(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return '';

  const decoder = new TextDecoder();
  let text = '';

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
  }

  return text;
}

async function createSession(body: Record<string, unknown> = {}): Promise<string> {
  const response = await api('/api/v1/sessions', {
    method: 'POST',
    body: JSON.stringify({ workspace_id: workspaceId, provider_id: providerId, ...body }),
  });

  expect(response.status).toBe(201);
  // The routes return flat DTOs, not wrapped envelopes.
  const payload = (await response.json()) as { id: string };
  return payload.id;
}

function chatBody(sessionId: string, text: string, extra: Record<string, unknown> = {}) {
  return JSON.stringify({
    session_id: sessionId,
    workspace_id: workspaceId,
    provider_id: providerId,
    messages: [{ id: randomUUID(), role: 'user', parts: [{ type: 'text', text }] }],
    ...extra,
  });
}

function runRow(sessionId: string): Record<string, unknown> | undefined {
  return db
    .prepare('SELECT * FROM runs WHERE session_id = ? ORDER BY created_at DESC LIMIT 1')
    .get(sessionId) as Record<string, unknown> | undefined;
}

function toolRows(sessionId: string): Array<Record<string, unknown>> {
  return db
    .prepare(
      `SELECT tc.* FROM tool_calls tc
         JOIN runs r ON r.id = tc.run_id
        WHERE r.session_id = ?
        ORDER BY tc.created_at`,
    )
    .all(sessionId) as Array<Record<string, unknown>>;
}

/** Wait until a run stops being `running`, so an abort can settle. */
async function settledRun(sessionId: string, timeoutMs = 10_000): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;

  for (;;) {
    const row = runRow(sessionId);
    if (row && row.status !== 'running') return row;
    if (Date.now() > deadline) throw new Error('run never settled');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

beforeAll(async () => {
  await fs.mkdir(process.env.DATA_DIR as string, { recursive: true });
  await fs.mkdir(process.env.WORKSPACES_DIR as string, { recursive: true });

  const { initDatabase, getDb } = await import('../db/client.js');
  const { runMigrations, seedDatabase } = await import('../db/migrations.js');
  const { insertWorkspace } = await import('../db/queries.js');
  const { createApp } = await import('../app.js');

  const database = initDatabase();
  runMigrations(database);
  seedDatabase(database);
  db = getDb() as unknown as typeof db;

  // A local bare repository stands in for GitHub: no PAT, no network.
  const originSrc = path.join(tempRoot, 'origin-src');
  const originBare = path.join(tempRoot, 'origin.git');
  const localPath = path.join(process.env.WORKSPACES_DIR as string, SLUG);

  await fs.mkdir(originSrc, { recursive: true });
  await fs.writeFile(path.join(originSrc, 'README.md'), '# e2e\n');
  git(['init', '-q', '-b', 'main'], originSrc);
  git(['-c', 'user.name=e2e', '-c', 'user.email=e2e@test', 'add', '-A'], originSrc);
  git(['-c', 'user.name=e2e', '-c', 'user.email=e2e@test', 'commit', '-qm', 'init'], originSrc);
  git(['clone', '-q', '--bare', originSrc, originBare], tempRoot);
  git(['clone', '-q', originBare, localPath], tempRoot);

  workspaceId = randomUUID();
  insertWorkspace({
    id: workspaceId,
    name: 'e2e demo',
    slug: SLUG,
    repo_url: 'https://github.com/e2e/demo',
    default_branch: 'main',
    local_path: localPath,
    github_pat_encrypted: null,
    default_permission_mode: 'workspace_jail',
    has_plan_md: false,
  });

  await new Promise<void>((resolve) => provider.listen(0, '127.0.0.1', resolve));
  const { port } = provider.address() as AddressInfo;

  app = createApp() as unknown as typeof app;

  const login = await api('/api/v1/auth/login', {
    method: 'POST',
    body: JSON.stringify({ password: ADMIN_PASSWORD }),
  });
  expect(login.status).toBe(200);

  const setCookie = login.headers.get('set-cookie') ?? '';
  cookie = setCookie.split(';')[0] ?? '';
  expect(cookie).toContain('=');

  const created = await api('/api/v1/providers', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Mock Provider',
      slug: 'mock',
      base_url: `http://127.0.0.1:${port}/v1`,
      api_key: 'test-key',
      default_model: 'mock-model',
      is_default: true,
    }),
  });

  expect(created.status).toBe(201);
  providerId = ((await created.json()) as { id: string }).id;
});

afterAll(async () => {
  await new Promise<void>((resolve) => provider.close(() => resolve()));
  await fs.rm(tempRoot, { recursive: true, force: true });
});

describe('e2e agent run', () => {
  it('counts every step of a three-step run, not just the last (A3)', async () => {
    script = [
      { kind: 'tool', name: 'list_files', args: {}, prompt: 100, completion: 10 },
      {
        kind: 'tool',
        name: 'run_command',
        args: { command: 'echo hi' },
        prompt: 150,
        completion: 20,
      },
      { kind: 'text', text: 'All three steps done.', prompt: 200, completion: 30 },
    ];
    callCount = 0;

    const sessionId = await createSession();
    const response = await api('/api/v1/chat', {
      method: 'POST',
      body: chatBody(sessionId, 'Walk the workspace and prove it works'),
    });

    expect(response.status).toBe(200);
    const stream = await readStream(response);
    expect(stream).toContain('All three steps done.');

    const run = await settledRun(sessionId);

    expect(run.status).toBe('completed');
    // A3: totals across steps. `usage` alone would have recorded 200 / 30.
    expect(run.input_tokens).toBe(450);
    expect(run.output_tokens).toBe(60);
    // The ring describes the window now: the last step only.
    expect(run.context_tokens).toBe(230);
    expect(Number(run.tokens_per_sec)).toBeGreaterThan(0);

    const tools = toolRows(sessionId);
    expect(tools.map((row) => row.tool_name)).toEqual(['list_files', 'run_command']);
    expect(tools.every((row) => row.status === 'success')).toBe(true);
    expect(tools[1]?.exit_code).toBe(0);
    expect(String(tools[1]?.output_preview)).toContain('hi');
  });

  it('restores the thread with its tool parts after a reload (A7)', async () => {
    script = [
      { kind: 'tool', name: 'list_files', args: {}, prompt: 10, completion: 5 },
      { kind: 'text', text: 'Listing complete.', prompt: 20, completion: 5 },
    ];
    callCount = 0;

    const sessionId = await createSession();
    await readStream(
      await api('/api/v1/chat', {
        method: 'POST',
        body: chatBody(sessionId, 'List the files'),
      }),
    );

    const detail = await api(`/api/v1/sessions/${sessionId}`);
    expect(detail.status).toBe(200);

    const payload = (await detail.json()) as {
      messages: Array<{ role: string; parts_json: string | null; content: string }>;
    };

    const assistant = payload.messages.find((message) => message.role === 'assistant');
    expect(assistant).toBeDefined();
    expect(assistant?.content).toContain('Listing complete.');

    // A7: without parts_json the replayed thread loses every tool card.
    const parts = JSON.parse(assistant?.parts_json ?? '[]') as Array<{ type: string }>;
    expect(parts.some((part) => part.type.startsWith('tool-'))).toBe(true);
  });

  it('refuses a write in ask mode and creates no file (A6)', async () => {
    script = [
      {
        kind: 'tool',
        name: 'write_file',
        args: { path: 'should-not-exist.txt', content: 'nope' },
        prompt: 30,
        completion: 8,
      },
      { kind: 'text', text: 'I cannot write in ask mode.', prompt: 40, completion: 8 },
    ];
    callCount = 0;

    const sessionId = await createSession({ mode: 'ask' });
    await readStream(
      await api('/api/v1/chat', {
        method: 'POST',
        body: chatBody(sessionId, 'Write a file for me'),
      }),
    );

    const tools = toolRows(sessionId);
    expect(tools).toHaveLength(1);
    expect(tools[0]?.status).toBe('blocked');

    const localPath = path.join(process.env.WORKSPACES_DIR as string, SLUG);
    await expect(fs.stat(path.join(localPath, 'should-not-exist.txt'))).rejects.toThrow();
  });

  it('sends the composer reasoning effort to the provider (A4)', async () => {
    script = [{ kind: 'text', text: 'ok', prompt: 10, completion: 2 }];

    const sessionId = await createSession();

    callCount = 0;
    await readStream(
      await api('/api/v1/chat', {
        method: 'POST',
        body: chatBody(sessionId, 'think hard', { reasoning_effort: 'low' }),
      }),
    );

    // The SDK maps providerOptions.mothership.reasoningEffort onto the wire.
    expect(requestBodies.at(-1)?.reasoning_effort).toBe('low');

    callCount = 0;
    await readStream(
      await api('/api/v1/chat', {
        method: 'POST',
        body: chatBody(sessionId, 'think normally', { reasoning_effort: 'default' }),
      }),
    );

    // `default` means "no opinion", so the provider applies its own policy.
    expect(requestBodies.at(-1)?.reasoning_effort).toBeUndefined();
  });

  it('records an aborted run and leaves no tool call running (A5)', async () => {
    script = [{ kind: 'text', text: 'thinking', prompt: 60, completion: 10, chunkDelayMs: 1_500 }];
    callCount = 0;

    const sessionId = await createSession();
    const controller = new AbortController();

    const response = await api('/api/v1/chat', {
      method: 'POST',
      body: chatBody(sessionId, 'Start something long'),
      signal: controller.signal,
    });

    expect(response.status).toBe(200);

    const reader = response.body?.getReader();
    await reader?.read();
    controller.abort();

    const run = await settledRun(sessionId);
    expect(run.status).toBe('aborted');

    // A5: nothing may outlive the run.
    const stuck = db
      .prepare(`SELECT COUNT(*) AS n FROM tool_calls WHERE status = 'running'`)
      .get() as { n: number };
    expect(stuck.n).toBe(0);
  });
});
