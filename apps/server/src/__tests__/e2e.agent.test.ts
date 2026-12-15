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
// D2.1: the suite opts into shell execution explicitly; the production default is off.
process.env.RUN_COMMAND_ENABLED = 'true';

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
/** The cloned fixture repository, used to write PLAN.md for the D1 tests. */
let workspacePath = '';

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

const PLAN_TWO_TASKS = [
  '# PLAN',
  '',
  '## Phase 1: Demo',
  '',
  '- [ ] **T-ALPHA Fix the first thing**',
  '  * **Verify:** `pnpm test`',
  '',
  '- [ ] **T-BETA Fix the second thing**',
  '  * **Verify:** `pnpm test`',
  '',
].join('\n');

async function writePlan(content: string): Promise<void> {
  await fs.writeFile(path.join(workspacePath, 'PLAN.md'), content);
}

async function removePlan(): Promise<void> {
  await fs.rm(path.join(workspacePath, 'PLAN.md'), { force: true });
}

/** The system prompt the model actually received on the last call. */
function lastSystemPrompt(): string {
  const body = requestBodies.at(-1) as
    { messages?: Array<{ role: string; content: unknown }> } | undefined;

  const system = body?.messages?.find((message) => message.role === 'system');
  if (typeof system?.content === 'string') return system.content;

  return JSON.stringify(system?.content ?? '');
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
  workspacePath = localPath;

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
    workspacePath = localPath;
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

/**
 * D1: `/next` is a command, not prose. These tests drive the real route with real
 * UIMessage payloads and inspect the outbound model request, so the slice is
 * proven to reach the model rather than merely being resolved.
 */
describe('D1 /next command', () => {
  afterAll(async () => {
    await removePlan();
  });

  it('resolves and injects the first task for an exact /next in Build mode', async () => {
    await writePlan(PLAN_TWO_TASKS);
    script = [{ kind: 'text', text: 'Ran it.', prompt: 10, completion: 2 }];
    callCount = 0;

    const sessionId = await createSession({ mode: 'build' });
    const callsBefore = requestBodies.length;

    const response = await api('/api/v1/chat', {
      method: 'POST',
      body: chatBody(sessionId, '/next'),
    });

    expect(response.status).toBe(200);
    await readStream(response);

    const prompt = lastSystemPrompt();
    expect(prompt).toContain('T-ALPHA');
    expect(prompt).not.toContain('T-BETA');
    expect(prompt).toContain('Implement only this slice');
    expect(requestBodies.length).toBe(callsBefore + 1);
  });

  it('keeps explicit Next mode working with ordinary text', async () => {
    await writePlan(PLAN_TWO_TASKS);
    script = [{ kind: 'text', text: 'Ran it.', prompt: 10, completion: 2 }];
    callCount = 0;

    const sessionId = await createSession({ mode: 'next' });
    const response = await api('/api/v1/chat', {
      method: 'POST',
      body: chatBody(sessionId, 'continue with the plan'),
    });

    expect(response.status).toBe(200);
    await readStream(response);
    expect(lastSystemPrompt()).toContain('T-ALPHA');
  });

  it('treats ordinary text in Build mode as ordinary chat', async () => {
    await writePlan(PLAN_TWO_TASKS);
    script = [{ kind: 'text', text: 'Here is a summary.', prompt: 10, completion: 2 }];
    callCount = 0;

    const sessionId = await createSession({ mode: 'build' });
    const response = await api('/api/v1/chat', {
      method: 'POST',
      body: chatBody(sessionId, 'summarise the readme'),
    });

    expect(response.status).toBe(200);
    await readStream(response);

    const prompt = lastSystemPrompt();
    expect(prompt).not.toContain('T-ALPHA');
    expect(prompt).not.toContain('next unchecked slice');
  });

  it('does not treat a sentence mentioning /next as a command', async () => {
    await writePlan(PLAN_TWO_TASKS);
    script = [{ kind: 'text', text: 'It runs the next task.', prompt: 10, completion: 2 }];
    callCount = 0;

    const sessionId = await createSession({ mode: 'build' });
    const response = await api('/api/v1/chat', {
      method: 'POST',
      body: chatBody(sessionId, 'please explain /next'),
    });

    expect(response.status).toBe(200);
    await readStream(response);
    expect(lastSystemPrompt()).not.toContain('T-ALPHA');
  });

  it('refuses /next in Ask mode without calling the model', async () => {
    await writePlan(PLAN_TWO_TASKS);
    const sessionId = await createSession({ mode: 'ask' });
    const callsBefore = requestBodies.length;

    const response = await api('/api/v1/chat', {
      method: 'POST',
      body: chatBody(sessionId, '/next'),
    });

    expect(response.status).toBe(409);
    const body = (await response.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe('CONFLICT');
    expect(body.error.message).toMatch(/read-only/i);
    expect(requestBodies.length).toBe(callsBefore);
  });

  it('refuses /next in Plan mode without calling the model', async () => {
    await writePlan(PLAN_TWO_TASKS);
    const sessionId = await createSession({ mode: 'plan' });
    const callsBefore = requestBodies.length;

    const response = await api('/api/v1/chat', {
      method: 'POST',
      body: chatBody(sessionId, '/next'),
    });

    expect(response.status).toBe(409);
    expect(requestBodies.length).toBe(callsBefore);
  });

  it('keeps a read_only workspace read-only while running the slice', async () => {
    await writePlan(PLAN_TWO_TASKS);
    script = [
      {
        kind: 'tool',
        name: 'write_file',
        args: { path: 'd1-readonly.txt', content: 'x' },
        prompt: 10,
        completion: 3,
      },
      { kind: 'text', text: 'I cannot write here.', prompt: 20, completion: 3 },
    ];
    callCount = 0;

    const sessionId = await createSession({ mode: 'build' });
    const response = await api('/api/v1/chat', {
      method: 'POST',
      body: chatBody(sessionId, '/next', { permission_mode: 'read_only' }),
    });

    expect(response.status).toBe(200);
    await readStream(response);

    // The slice still reached the model, but the permission mode was not widened.
    expect(lastSystemPrompt()).toContain('T-ALPHA');
    const tools = toolRows(sessionId);
    expect(tools[0]?.status).toBe('blocked');
    await expect(fs.stat(path.join(workspacePath, 'd1-readonly.txt'))).rejects.toThrow();
  });

  it('answers clearly when PLAN.md is missing, without starting a run', async () => {
    await removePlan();
    const sessionId = await createSession({ mode: 'build' });
    const callsBefore = requestBodies.length;

    const response = await api('/api/v1/chat', {
      method: 'POST',
      body: chatBody(sessionId, '/next'),
    });

    expect(response.status).toBe(409);
    const body = (await response.json()) as { error: { message: string } };
    expect(body.error.message).toContain('PLAN.md');
    expect(requestBodies.length).toBe(callsBefore);
  });

  it('answers clearly when every task is complete, without starting a run', async () => {
    await writePlan(
      [
        '# PLAN',
        '',
        '## Phase 1: Done',
        '',
        '- [x] **T-DONE Already finished**',
        '  * **Verify:** `pnpm test`',
        '',
      ].join('\n'),
    );

    const sessionId = await createSession({ mode: 'build' });
    const callsBefore = requestBodies.length;

    const response = await api('/api/v1/chat', {
      method: 'POST',
      body: chatBody(sessionId, '/next'),
    });

    expect(response.status).toBe(409);
    const body = (await response.json()) as { error: { message: string } };
    expect(body.error.message).toMatch(/already complete/i);
    expect(requestBodies.length).toBe(callsBefore);
  });

  it('does not retrigger on a later turn that merely follows a /next', async () => {
    await writePlan(PLAN_TWO_TASKS);
    script = [{ kind: 'text', text: 'Nothing to run.', prompt: 10, completion: 2 }];
    callCount = 0;

    const sessionId = await createSession({ mode: 'build' });

    const response = await api('/api/v1/chat', {
      method: 'POST',
      body: JSON.stringify({
        session_id: sessionId,
        workspace_id: workspaceId,
        provider_id: providerId,
        messages: [
          { id: randomUUID(), role: 'user', parts: [{ type: 'text', text: '/next' }] },
          { id: randomUUID(), role: 'assistant', parts: [{ type: 'text', text: 'Ran T-ALPHA.' }] },
          { id: randomUUID(), role: 'user', parts: [{ type: 'text', text: 'what changed?' }] },
        ],
      }),
    });

    expect(response.status).toBe(200);
    await readStream(response);
    expect(lastSystemPrompt()).not.toContain('T-ALPHA');
  });

  it('does not run when the payload ends with an assistant response', async () => {
    // D1-R1: an earlier `/next` must not re-run a task on a turn the user did
    // not speak in. The command belongs to the final turn only.
    await writePlan(PLAN_TWO_TASKS);
    script = [{ kind: 'text', text: 'No task was run.', prompt: 10, completion: 2 }];
    callCount = 0;

    const sessionId = await createSession({ mode: 'build' });

    const response = await api('/api/v1/chat', {
      method: 'POST',
      body: JSON.stringify({
        session_id: sessionId,
        workspace_id: workspaceId,
        provider_id: providerId,
        messages: [
          { id: randomUUID(), role: 'user', parts: [{ type: 'text', text: '/next' }] },
          { id: randomUUID(), role: 'assistant', parts: [{ type: 'text', text: 'Ran T-ALPHA.' }] },
        ],
      }),
    });

    expect(response.status).toBe(200);
    await readStream(response);
    expect(lastSystemPrompt()).not.toContain('T-ALPHA');
  });

  it('accepts /next split across text parts with only whitespace after it', async () => {
    await writePlan(PLAN_TWO_TASKS);
    script = [{ kind: 'text', text: 'Ran it.', prompt: 10, completion: 2 }];
    callCount = 0;

    const sessionId = await createSession({ mode: 'build' });

    const response = await api('/api/v1/chat', {
      method: 'POST',
      body: JSON.stringify({
        session_id: sessionId,
        workspace_id: workspaceId,
        provider_id: providerId,
        messages: [
          {
            id: randomUUID(),
            role: 'user',
            parts: [
              { type: 'text', text: '/next' },
              { type: 'text', text: '   ' },
            ],
          },
        ],
      }),
    });

    expect(response.status).toBe(200);
    await readStream(response);
    expect(lastSystemPrompt()).toContain('T-ALPHA');
  });

  it('ignores /next followed by more text in the same message', async () => {
    await writePlan(PLAN_TWO_TASKS);
    script = [{ kind: 'text', text: 'Sure.', prompt: 10, completion: 2 }];
    callCount = 0;

    const sessionId = await createSession({ mode: 'build' });

    const response = await api('/api/v1/chat', {
      method: 'POST',
      body: JSON.stringify({
        session_id: sessionId,
        workspace_id: workspaceId,
        provider_id: providerId,
        messages: [
          {
            id: randomUUID(),
            role: 'user',
            parts: [
              { type: 'text', text: '/next' },
              { type: 'text', text: 'please' },
            ],
          },
        ],
      }),
    });

    expect(response.status).toBe(200);
    await readStream(response);
    expect(lastSystemPrompt()).not.toContain('T-ALPHA');
  });

  it.each([
    ['no parts', []],
    ['empty text', [{ type: 'text', text: '' }]],
    ['whitespace only', [{ type: 'text', text: '   ' }]],
  ])('treats a user turn with %s as ordinary chat', async (_label, parts) => {
    await writePlan(PLAN_TWO_TASKS);
    script = [{ kind: 'text', text: 'Nothing to run.', prompt: 10, completion: 2 }];
    callCount = 0;

    const sessionId = await createSession({ mode: 'build' });

    const response = await api('/api/v1/chat', {
      method: 'POST',
      body: JSON.stringify({
        session_id: sessionId,
        workspace_id: workspaceId,
        provider_id: providerId,
        messages: [{ id: randomUUID(), role: 'user', parts }],
      }),
    });

    expect(response.status).toBe(200);
    await readStream(response);
    expect(lastSystemPrompt()).not.toContain('T-ALPHA');
  });

  it('preserves the stored session mode after a /next run', async () => {
    await writePlan(PLAN_TWO_TASKS);
    script = [{ kind: 'text', text: 'Ran it.', prompt: 10, completion: 2 }];
    callCount = 0;

    const sessionId = await createSession({ mode: 'build' });
    await readStream(
      await api('/api/v1/chat', { method: 'POST', body: chatBody(sessionId, '/next') }),
    );

    const detail = await api(`/api/v1/sessions/${sessionId}`);
    const payload = (await detail.json()) as { session: { mode: string } };
    expect(payload.session.mode).toBe('build');
  });

  it('still refuses unprovisioned elevated modes, so approvals are not bypassed', async () => {
    await writePlan(PLAN_TWO_TASKS);
    const sessionId = await createSession({ mode: 'build' });
    const callsBefore = requestBodies.length;

    const response = await api('/api/v1/chat', {
      method: 'POST',
      body: chatBody(sessionId, '/next', { permission_mode: 'extended_path' }),
    });

    expect(response.status).toBe(403);
    expect(requestBodies.length).toBe(callsBefore);
  });
});

/**
 * D1-R2: a new session inherits the workspace's configured default, and an
 * existing session keeps whatever it was saved with. The route used to hardcode
 * `workspace_jail`, which handed a writable session to a read-only workspace.
 */
describe('D1-R2 session permission defaults', () => {
  async function createWorkspaceFixture(
    slug: string,
    mode: 'read_only' | 'workspace_jail',
  ): Promise<string> {
    const { insertWorkspace } = await import('../db/queries.js');
    const id = randomUUID();
    const localPath = path.join(process.env.WORKSPACES_DIR as string, slug);

    await fs.mkdir(localPath, { recursive: true });

    insertWorkspace({
      id,
      name: slug,
      slug,
      repo_url: 'https://github.com/e2e/demo',
      default_branch: 'main',
      local_path: localPath,
      github_pat_encrypted: null,
      default_permission_mode: mode,
      has_plan_md: false,
    });

    return id;
  }

  async function createSessionIn(workspace: string, extra: Record<string, unknown> = {}) {
    const response = await api('/api/v1/sessions', {
      method: 'POST',
      body: JSON.stringify({ workspace_id: workspace, provider_id: providerId, ...extra }),
    });

    expect(response.status).toBe(201);
    return (await response.json()) as { id: string; permission_mode: string };
  }

  it('inherits read_only from a read-only workspace', async () => {
    const workspace = await createWorkspaceFixture('r2-readonly-ws', 'read_only');
    const session = await createSessionIn(workspace);

    expect(session.permission_mode).toBe('read_only');
  });

  it('inherits workspace_jail from a normal workspace', async () => {
    const workspace = await createWorkspaceFixture('r2-jail-ws', 'workspace_jail');
    const session = await createSessionIn(workspace);

    expect(session.permission_mode).toBe('workspace_jail');
  });

  it('lets an explicit request override the workspace default', async () => {
    const workspace = await createWorkspaceFixture('r2-explicit-ws', 'workspace_jail');
    const session = await createSessionIn(workspace, { permission_mode: 'read_only' });

    expect(session.permission_mode).toBe('read_only');
  });

  it('keeps the saved permission when the session is read back', async () => {
    const workspace = await createWorkspaceFixture('r2-reload-ws', 'read_only');
    const session = await createSessionIn(workspace);

    const detail = await api(`/api/v1/sessions/${session.id}`);
    expect(detail.status).toBe(200);

    const payload = (await detail.json()) as { session: { permission_mode: string } };
    expect(payload.session.permission_mode).toBe('read_only');
  });
});

/**
 * D2.1: when the deployment disables shell execution, a model that asks for it
 * gets a blocked result, the stream still completes, the database records the
 * block, and nothing is spawned. Everything else keeps working.
 */
describe('D2.1 deployment shell policy', () => {
  it('blocks a model run_command, records it, and completes the stream', async () => {
    const { config } = await import('../config.js');
    const original = config.runCommandEnabled;
    config.runCommandEnabled = false;

    const marker = path.join(workspacePath, 'd21-e2e-should-not-exist.txt');

    try {
      script = [
        {
          kind: 'tool',
          name: 'run_command',
          args: { command: `touch ${marker}` },
          prompt: 10,
          completion: 3,
        },
        { kind: 'text', text: 'Shell is unavailable here.', prompt: 20, completion: 3 },
      ];
      callCount = 0;

      const sessionId = await createSession();
      const response = await api('/api/v1/chat', {
        method: 'POST',
        body: chatBody(sessionId, 'run the tests'),
      });

      expect(response.status).toBe(200);
      const stream = await readStream(response);
      expect(stream).toContain('Shell is unavailable here.');

      const run = await settledRun(sessionId);
      expect(run.status).toBe('completed');

      // A policy block is decided before the approval path, so nothing is pending.
      const { pendingApprovalCount } = await import('../agent/approvals.js');
      expect(pendingApprovalCount()).toBe(0);

      const tools = toolRows(sessionId);
      expect(tools[0]?.status).toBe('blocked');
      expect(String(tools[0]?.output_preview)).toMatch(/disabled on this deployment/);

      // No process was started, so the side effect never happened.
      await expect(fs.stat(marker)).rejects.toThrow();
    } finally {
      config.runCommandEnabled = original;
    }
  });

  it('tells the model that shell execution is unavailable', async () => {
    const { config } = await import('../config.js');
    const original = config.runCommandEnabled;
    config.runCommandEnabled = false;

    try {
      script = [{ kind: 'text', text: 'Understood.', prompt: 10, completion: 2 }];
      callCount = 0;

      const sessionId = await createSession();
      await readStream(
        await api('/api/v1/chat', {
          method: 'POST',
          body: chatBody(sessionId, 'what can you run?'),
        }),
      );

      const prompt = lastSystemPrompt();
      expect(prompt).toContain('UNAVAILABLE');
      expect(prompt).toMatch(/disabled on this deployment/i);
      expect(prompt).toMatch(/name the exact command that remains outstanding/i);
    } finally {
      config.runCommandEnabled = original;
    }
  });

  it('keeps /next working while the shell is disabled', async () => {
    const { config } = await import('../config.js');
    const original = config.runCommandEnabled;
    config.runCommandEnabled = false;

    try {
      await writePlan(PLAN_TWO_TASKS);
      script = [{ kind: 'text', text: 'Read only work.', prompt: 10, completion: 2 }];
      callCount = 0;

      const sessionId = await createSession({ mode: 'build' });
      const response = await api('/api/v1/chat', {
        method: 'POST',
        body: chatBody(sessionId, '/next'),
      });

      expect(response.status).toBe(200);
      await readStream(response);

      const prompt = lastSystemPrompt();
      expect(prompt).toContain('T-ALPHA');
      expect(prompt).toContain('UNAVAILABLE');
    } finally {
      config.runCommandEnabled = original;
      await removePlan();
    }
  });

  it('reports the capability on the authenticated system endpoint', async () => {
    const response = await api('/api/v1/system');
    expect(response.status).toBe(200);

    const body = (await response.json()) as { run_command_enabled: boolean };
    expect(typeof body.run_command_enabled).toBe('boolean');
  });
});
