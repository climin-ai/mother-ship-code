import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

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
      name:
        | 'list_files'
        | 'run_command'
        | 'write_file'
        | 'read_file'
        | 'search_code'
        | 'git_diff'
        | 'web_fetch';
      args: Record<string, unknown>;
      prompt: number;
      completion: number;
      /**
       * D6: replaces the default usage payload so partial metadata can be
       * replayed. `null` omits the usage chunk entirely.
       */
      usage?: Record<string, number> | null;
    }
  | {
      kind: 'text';
      text: string;
      prompt: number;
      completion: number;
      chunkDelayMs?: number;
      /**
       * D6: replaces the default usage payload so partial metadata can be
       * replayed. `null` omits the usage chunk entirely.
       */
      usage?: Record<string, number> | null;
    }
  /** D6: the provider fails this call, so the turn errors after earlier steps. */
  | { kind: 'fail' };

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

function usageChunk(usage: Record<string, number>): string {
  return `data: ${JSON.stringify({
    id: 'chatcmpl-e2e',
    object: 'chat.completion.chunk',
    created: 1_700_000_000,
    model: 'mock-model',
    choices: [],
    usage,
  })}\n\n`;
}

/**
 * The usage payload for a step, unless the script overrides it.
 *
 * `usage: null` means the provider reports no usage at all — the case a real
 * gateway produces when it drops the usage chunk.
 */
function usageFor(step: {
  prompt: number;
  completion: number;
  usage?: Record<string, number> | null;
}): Record<string, number> | null {
  if (step.usage === null) return null;

  return (
    step.usage ?? {
      prompt_tokens: step.prompt,
      completion_tokens: step.completion,
      total_tokens: step.prompt + step.completion,
    }
  );
}

/** Write the usage chunk when the step has one. */
function writeUsage(response: http.ServerResponse, step: Parameters<typeof usageFor>[0]): void {
  const usage = usageFor(step);
  if (usage) response.write(usageChunk(usage));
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

  if (step?.kind === 'fail') {
    // A 400 is not retried by the SDK, so the failure is deterministic.
    response.writeHead(400, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ error: { message: 'upstream exploded' } }));
    return;
  }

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
    writeUsage(response, step);
    response.end('data: [DONE]\n\n');
    return;
  }

  response.write(chunk({ role: 'assistant', content: step.text }, null));

  const finish = (): void => {
    response.write(chunk({}, 'stop'));
    writeUsage(response, step);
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
    run: (...args: unknown[]) => unknown;
  };
};
let cookie = '';
let workspaceId = '';
let providerId = '';
let mockBaseUrl = '';
let compactCalls: Array<{ prompt: string; transcript: string; diffSummary: string }> = [];
let providerModelsCalls: Array<{ url: string; authorization: string | null }> = [];
/** The cloned fixture repository, used to write PLAN.md for the D1 tests. */
let workspacePath = '';

/** A request with the session cookie and a matching Origin. */
async function api(pathname: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set('cookie', cookie);
  headers.set('host', 'mothership.test');
  headers.set('origin', 'http://mothership.test');
  if (init.body && !(init.body instanceof FormData))
    headers.set('content-type', 'application/json');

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

/** Tool names sent to the provider in a request body (AI SDK may wrap in function). */
function toolNamesFromBody(body: Record<string, unknown> | undefined): string[] {
  const tools = Array.isArray(body?.tools) ? body.tools : [];
  return tools
    .map((entry) => {
      if (!entry || typeof entry !== 'object') return '';
      const record = entry as { name?: unknown; function?: { name?: unknown } };
      if (typeof record.function?.name === 'string') return record.function.name;
      return typeof record.name === 'string' ? record.name : '';
    })
    .filter((name) => name.length > 0);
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
  // SEC-02: workspace config names the canonical GitHub repository; the local
  // bare remote above is only the fixture's network transport.
  git(['remote', 'set-url', 'origin', 'https://github.com/e2e/demo'], localPath);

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
  mockBaseUrl = `http://127.0.0.1:${port}/v1`;

  const openRouterModels = Array.from({ length: 305 }, (_, index) => {
    if (index === 0) {
      return {
        id: 'vendor/free-model:free',
        name: 'Free Model',
        context_length: 8192,
        pricing: { prompt: '0', completion: '0' },
      };
    }
    if (index === 1) {
      return {
        id: 'vendor/paid-model',
        name: 'Paid Model',
        context_length: 128000,
        pricing: { prompt: '0.000001', completion: 0.000002 },
      };
    }
    return { id: `vendor/model-${index}`, name: `Model ${index}` };
  });

  app = createApp({
    providerModelsFetcher: async (url, init) => {
      const headers = new Headers(init.headers);
      providerModelsCalls.push({ url, authorization: headers.get('authorization') });
      if (url.includes('fail.example')) {
        return new Response('upstream failed', { status: 500 });
      }
      if (url.includes('fireworks.example')) {
        return new Response(
          JSON.stringify({ data: [{ id: 'accounts/fireworks/models/live-model', name: 'Live' }] }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url === `${mockBaseUrl}/models`) {
        return new Response(JSON.stringify({ data: openRouterModels }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('not found', { status: 404 });
    },
    compactSummarizer: async (input) => {
      compactCalls.push({
        prompt: input.prompt,
        transcript: input.transcript,
        diffSummary: input.diffSummary,
      });
      if (input.prompt.includes('TRIGGER_COMPACT_ERROR')) {
        throw new Error(
          `upstream failed at ${process.env.DATA_DIR}/attachments data:image/png;base64,AAAA////====`,
        );
      }
      return [
        '## Goal',
        '',
        'Continue the session.',
        '',
        '## Completed Work',
        '',
        '- Initial work.',
        '',
        '## Files Changed',
        '',
        '- README.md',
        '',
        '## Remaining Next Steps',
        '',
        '- Review the changes.',
      ].join('\n');
    },
  }) as unknown as typeof app;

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
      base_url: mockBaseUrl,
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
 * D6: completed-step usage must survive cancellation and upstream failure, be
 * counted exactly once, and never be reported as a cost the server cannot
 * support.
 */
describe('D6 completed-step usage and reported limits', () => {
  /** Wait for a condition instead of sleeping a fixed time. */
  async function waitUntil(condition: () => boolean, label: string, timeoutMs = 10_000) {
    const deadline = Date.now() + timeoutMs;

    for (;;) {
      if (condition()) return;
      if (Date.now() > deadline) throw new Error(`${label} never happened`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }

  /**
   * Each D6 test acts as its own client: the chat limiter is per client IP, and
   * the rest of the suite shares one bucket.
   */
  let clientIp = 0;
  function chat(sessionId: string, text: string, signal?: AbortSignal): Promise<Response> {
    clientIp += 1;

    return api('/api/v1/chat', {
      method: 'POST',
      body: chatBody(sessionId, text),
      headers: { 'x-forwarded-for': `10.9.0.${clientIp}` },
      ...(signal ? { signal } : {}),
    });
  }

  /** The `run_command` description the model actually received on the last call. */
  function sentRunCommandDescription(): string {
    const body = requestBodies.at(-1) as { tools?: unknown } | undefined;
    const tools = Array.isArray(body?.tools) ? body.tools : [];

    for (const entry of tools) {
      if (!entry || typeof entry !== 'object') continue;

      const fn = (entry as { function?: { name?: unknown; description?: unknown } }).function;
      if (fn?.name === 'run_command' && typeof fn.description === 'string') return fn.description;
    }

    return '';
  }

  it('records a successful single-step run', async () => {
    script = [{ kind: 'text', text: 'One step.', prompt: 40, completion: 8 }];
    callCount = 0;

    const sessionId = await createSession();
    const response = await chat(sessionId, 'Do one thing');
    await readStream(response);

    const run = await settledRun(sessionId);
    expect(run.status).toBe('completed');
    expect(run.input_tokens).toBe(40);
    expect(run.output_tokens).toBe(8);
    expect(run.context_tokens).toBe(48);
  });

  it('counts a multi-step run exactly once', async () => {
    script = [
      { kind: 'tool', name: 'list_files', args: {}, prompt: 100, completion: 10 },
      { kind: 'text', text: 'Two steps.', prompt: 150, completion: 20 },
    ];
    callCount = 0;

    const sessionId = await createSession();
    await readStream(await chat(sessionId, 'Two steps please'));

    const run = await settledRun(sessionId);
    expect(run.status).toBe('completed');
    // 100 + 150, not 500: the aggregate is never added to the steps that built it.
    expect(run.input_tokens).toBe(250);
    expect(run.output_tokens).toBe(30);
  });

  it('keeps the usage of completed steps when the run is cancelled', async () => {
    script = [
      { kind: 'tool', name: 'list_files', args: {}, prompt: 100, completion: 10 },
      { kind: 'text', text: 'never finishes', prompt: 200, completion: 30, chunkDelayMs: 1_500 },
    ];
    callCount = 0;

    const sessionId = await createSession();
    const controller = new AbortController();

    const response = await chat(sessionId, 'Start a long two-step job', controller.signal);
    expect(response.status).toBe(200);

    const reader = response.body?.getReader();
    const pump = (async () => {
      for (;;) {
        const { done } = await reader!.read();
        if (done) return;
      }
    })().catch(() => undefined);

    // The second model call only starts once the first step has finished, so this
    // is a deterministic signal that step one's usage exists.
    await waitUntil(() => callCount >= 2, 'the second model call');
    controller.abort();
    await pump;

    const run = await settledRun(sessionId);
    expect(run.status).toBe('aborted');
    expect(run.input_tokens).toBe(100);
    expect(run.output_tokens).toBe(10);
  });

  it('keeps the usage of completed steps when the provider fails', async () => {
    script = [
      { kind: 'tool', name: 'list_files', args: {}, prompt: 120, completion: 12 },
      { kind: 'fail' },
    ];
    callCount = 0;

    const sessionId = await createSession();
    await readStream(await chat(sessionId, 'Fail after a step'));

    const run = await settledRun(sessionId);
    expect(run.status).toBe('failed');
    expect(run.error_code).toBe('UPSTREAM_ERROR');
    expect(run.input_tokens).toBe(120);
    expect(run.output_tokens).toBe(12);
  });

  it('records nothing when cancellation lands before any usage exists', async () => {
    script = [{ kind: 'text', text: 'thinking', prompt: 60, completion: 10, chunkDelayMs: 1_500 }];
    callCount = 0;

    const sessionId = await createSession();
    const controller = new AbortController();

    const response = await chat(sessionId, 'Cancel immediately', controller.signal);

    const reader = response.body?.getReader();
    await reader?.read();
    controller.abort();

    const run = await settledRun(sessionId);
    expect(run.status).toBe('aborted');
    expect(run.input_tokens).toBe(0);
    expect(run.output_tokens).toBe(0);
    // D6-R2: no usage was reported, so the window is unknown — not a zero.
    expect(run.context_tokens).toBeNull();
  });

  it('tolerates missing and partial provider usage metadata', async () => {
    // Only the completion count is reported: the input side must read as 0, not NaN.
    script = [
      { kind: 'text', text: 'Partial.', prompt: 0, completion: 7, usage: { completion_tokens: 7 } },
    ];
    callCount = 0;

    const sessionId = await createSession();
    await readStream(await chat(sessionId, 'Report partial usage'));

    const run = await settledRun(sessionId);
    expect(run.status).toBe('completed');
    expect(run.input_tokens).toBe(0);
    expect(run.output_tokens).toBe(7);
    expect(Number.isFinite(Number(run.context_tokens))).toBe(true);
  });

  it('reports cost as unavailable rather than as a genuine zero', async () => {
    script = [{ kind: 'text', text: 'Priced?', prompt: 30, completion: 6 }];
    callCount = 0;

    const sessionId = await createSession();
    await readStream(await chat(sessionId, 'What did that cost?'));
    await settledRun(sessionId);

    const detail = (await (await api(`/api/v1/sessions/${sessionId}`)).json()) as {
      session: { total_cost_usd: number | null };
      runs: Array<{ cost_usd: number | null; cost_status: string }>;
    };

    // The column is NOT NULL DEFAULT 0.0, so a bare 0 would read as "free".
    expect(runRow(sessionId)?.cost_usd).toBe(0);
    expect(detail.session.total_cost_usd).toBeNull();
    expect(detail.runs[0]?.cost_usd).toBeNull();
    expect(detail.runs[0]?.cost_status).toBe('unavailable');
  });

  it('states the configured command timeout in the instructions', async () => {
    script = [{ kind: 'text', text: 'Noted.', prompt: 10, completion: 2 }];
    callCount = 0;

    const sessionId = await createSession();
    await readStream(await chat(sessionId, 'How long may I run?'));

    // The e2e deployment leaves RUN_COMMAND_TIMEOUT_SECONDS at its 60 s default,
    // and both the prompt and the tool description must quote it.
    expect(lastSystemPrompt()).toContain('60s timeout');
    expect(sentRunCommandDescription()).toContain('60s timeout');
  });

  /** The session row, so the accumulated totals can be asserted directly. */
  function sessionRow(sessionId: string): Record<string, unknown> | undefined {
    return db.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId) as
      Record<string, unknown> | undefined;
  }

  it('preserves a total-only report without inventing a split', async () => {
    script = [
      { kind: 'text', text: 'Total only.', prompt: 0, completion: 0, usage: { total_tokens: 93 } },
    ];
    callCount = 0;

    const sessionId = await createSession();
    await readStream(await chat(sessionId, 'Report only a total'));

    const run = await settledRun(sessionId);
    expect(run.status).toBe('completed');
    // No split is invented…
    expect(run.input_tokens).toBe(0);
    expect(run.output_tokens).toBe(0);
    // …the window cannot be derived…
    expect(run.context_tokens).toBeNull();
    // …and the consumption is still kept for the session.
    expect(sessionRow(sessionId)?.total_tokens).toBe(93);
  });

  it('records nothing, but completes, when the provider reports no usage at all', async () => {
    script = [{ kind: 'text', text: 'No usage.', prompt: 0, completion: 0, usage: null }];
    callCount = 0;

    const sessionId = await createSession();
    await readStream(await chat(sessionId, 'Report nothing'));

    const run = await settledRun(sessionId);
    expect(run.status).toBe('completed');
    expect(run.input_tokens).toBe(0);
    expect(run.output_tokens).toBe(0);
    expect(run.context_tokens).toBeNull();
    expect(sessionRow(sessionId)?.total_tokens).toBe(0);
  });

  it('keeps completion-only usage without inventing the input side', async () => {
    script = [
      { kind: 'text', text: 'C.', prompt: 0, completion: 0, usage: { completion_tokens: 7 } },
    ];
    callCount = 0;

    const sessionId = await createSession();
    await readStream(await chat(sessionId, 'Completion only'));

    const run = await settledRun(sessionId);
    expect(run.input_tokens).toBe(0);
    expect(run.output_tokens).toBe(7);
    expect(run.context_tokens).toBeNull();
    expect(sessionRow(sessionId)?.total_tokens).toBe(7);
  });

  it('keeps input-only usage without inventing the output side', async () => {
    script = [{ kind: 'text', text: 'I.', prompt: 0, completion: 0, usage: { prompt_tokens: 20 } }];
    callCount = 0;

    const sessionId = await createSession();
    await readStream(await chat(sessionId, 'Input only'));

    const run = await settledRun(sessionId);
    expect(run.input_tokens).toBe(20);
    expect(run.output_tokens).toBe(0);
    expect(run.context_tokens).toBeNull();
    expect(sessionRow(sessionId)?.total_tokens).toBe(20);
  });

  it('keeps an explicitly reported zero as a zero window', async () => {
    script = [
      {
        kind: 'text',
        text: 'Zero.',
        prompt: 0,
        completion: 0,
        usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
      },
    ];
    callCount = 0;

    const sessionId = await createSession();
    await readStream(await chat(sessionId, 'Report a zero'));

    const run = await settledRun(sessionId);
    expect(run.input_tokens).toBe(0);
    expect(run.output_tokens).toBe(0);
    // Reported, so the ring is a known zero rather than unavailable.
    expect(run.context_tokens).toBe(0);
    expect(sessionRow(sessionId)?.total_tokens).toBe(0);
  });

  it('keeps total-only usage when the run is cancelled', async () => {
    script = [
      {
        kind: 'tool',
        name: 'list_files',
        args: {},
        prompt: 0,
        completion: 0,
        usage: { total_tokens: 93 },
      },
      { kind: 'text', text: 'never finishes', prompt: 0, completion: 0, chunkDelayMs: 1_500 },
    ];
    callCount = 0;

    const sessionId = await createSession();
    const controller = new AbortController();
    const response = await chat(sessionId, 'Cancel after a total-only step', controller.signal);

    const reader = response.body?.getReader();
    const pump = (async () => {
      for (;;) {
        const { done } = await reader!.read();
        if (done) return;
      }
    })().catch(() => undefined);

    await waitUntil(() => callCount >= 2, 'the second model call');
    controller.abort();
    await pump;

    const run = await settledRun(sessionId);
    expect(run.status).toBe('aborted');
    expect(run.input_tokens).toBe(0);
    expect(run.output_tokens).toBe(0);
    expect(run.context_tokens).toBeNull();
    expect(sessionRow(sessionId)?.total_tokens).toBe(93);
  });

  it('keeps total-only usage when the provider fails', async () => {
    script = [
      {
        kind: 'tool',
        name: 'list_files',
        args: {},
        prompt: 0,
        completion: 0,
        usage: { total_tokens: 93 },
      },
      { kind: 'fail' },
    ];
    callCount = 0;

    const sessionId = await createSession();
    await readStream(await chat(sessionId, 'Fail after a total-only step'));

    const run = await settledRun(sessionId);
    expect(run.status).toBe('failed');
    expect(run.input_tokens).toBe(0);
    expect(run.output_tokens).toBe(0);
    expect(run.context_tokens).toBeNull();
    expect(sessionRow(sessionId)?.total_tokens).toBe(93);
  });

  it('never double counts between the run and the session totals', async () => {
    script = [
      { kind: 'tool', name: 'list_files', args: {}, prompt: 100, completion: 10 },
      { kind: 'text', text: 'Breakdown.', prompt: 150, completion: 20 },
    ];
    callCount = 0;

    const sessionId = await createSession();
    await readStream(await chat(sessionId, 'Count this once'));

    const run = await settledRun(sessionId);
    const runTotal = Number(run.input_tokens) + Number(run.output_tokens);

    expect(runTotal).toBe(280);
    expect(sessionRow(sessionId)?.total_tokens).toBe(runTotal);

    // A second, total-only run adds its own consumption once.
    script = [
      { kind: 'text', text: 'Total.', prompt: 0, completion: 0, usage: { total_tokens: 93 } },
    ];
    callCount = 0;
    await readStream(await chat(sessionId, 'And this once'));

    expect(sessionRow(sessionId)?.total_tokens).toBe(280 + 93);
  });

  it('reports the same run telemetry in the session detail and the export', async () => {
    script = [{ kind: 'text', text: 'Telemetry.', prompt: 30, completion: 6 }];
    callCount = 0;

    const sessionId = await createSession();
    await readStream(await chat(sessionId, 'Check the telemetry'));
    await settledRun(sessionId);

    const detail = (await (await api(`/api/v1/sessions/${sessionId}`)).json()) as {
      session: { total_tokens: number; total_cost_usd: number | null };
      runs: Array<Record<string, unknown>>;
    };
    const exported = (await (await api(`/api/v1/sessions/${sessionId}/export`)).json()) as {
      session: { total_tokens: number; total_cost_usd: number | null };
      runs: Array<Record<string, unknown>>;
    };

    const fields = [
      'input_tokens',
      'output_tokens',
      'cache_read_tokens',
      'context_tokens',
      'cost_usd',
      'cost_status',
    ];

    expect(exported.session.total_tokens).toBe(detail.session.total_tokens);
    expect(exported.session.total_cost_usd).toBe(detail.session.total_cost_usd);
    expect(exported.runs).toHaveLength(detail.runs.length);

    for (const field of fields) {
      expect(exported.runs[0]?.[field]).toStrictEqual(detail.runs[0]?.[field]);
    }

    // The context ring is a real occupancy here: the single step's window.
    expect(detail.runs[0]?.context_tokens).toBe(36);
  });

  /**
   * D6-R2a: a finished step with no usage ends the previous window, so a stale
   * occupancy from an earlier step must not survive it. Driven through the real
   * SDK so the empty callback is whatever the SDK actually produces.
   */
  for (const [label, usage] of [
    ['an omitted usage chunk', null],
    ['an empty usage object', {}],
  ] as const) {
    it(`clears the window when the final step has ${label}`, async () => {
      script = [
        { kind: 'tool', name: 'list_files', args: {}, prompt: 100, completion: 10 },
        { kind: 'text', text: 'No usage here.', prompt: 0, completion: 0, usage },
      ];
      callCount = 0;

      const sessionId = await createSession();
      await readStream(await chat(sessionId, 'Finish with no usage'));

      const run = await settledRun(sessionId);
      expect(run.status).toBe('completed');
      // The first step's consumption survives…
      expect(run.input_tokens).toBe(100);
      expect(run.output_tokens).toBe(10);
      // …but its window does not: the current occupancy is unknown.
      expect(run.context_tokens).toBeNull();
      expect(sessionRow(sessionId)?.total_tokens).toBe(110);
    });
  }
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

  it('refuses /next when PLAN.md has no runnable task slices, without starting a run', async () => {
    await writePlan(
      ['# PLAN', '', '| Task | Owner |', '| --- | --- |', '| Read docs | Team |', ''].join('\n'),
    );

    const sessionId = await createSession({ mode: 'build' });
    const callsBefore = requestBodies.length;

    const response = await api('/api/v1/chat', {
      method: 'POST',
      body: chatBody(sessionId, '/next'),
      headers: { 'x-forwarded-for': '10.8.0.1' },
    });

    expect(response.status).toBe(409);
    const body = (await response.json()) as { error: { message: string } };
    expect(body.error.message).toMatch(/no PLAN\.md with runnable tasks/i);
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

/**
 * F4 — attachments in the AI SDK message pipeline.
 *
 * Drives the real chat route with the real attachment endpoints and inspects the
 * exact `messages` handed to the scripted provider, so both the happy paths and
 * the pre-stream rejections are proven end to end.
 */
describe('F4 attachment pipeline', () => {
  const PNG_1x1 = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  );

  async function uploadAttachment(
    sessionId: string,
    name: string,
    bytes: Buffer,
  ): Promise<Record<string, unknown>> {
    const form = new FormData();
    form.set('file', new File([new Uint8Array(bytes)], name, { type: '' }));
    const response = await api(`/api/v1/sessions/${sessionId}/attachments`, {
      method: 'POST',
      body: form,
      headers: { 'x-forwarded-for': f4Ip() },
    });
    expect(response.status).toBe(201);
    return (await response.json()) as Record<string, unknown>;
  }

  function attachmentPart(id: string, extra: Record<string, unknown> = {}) {
    return { type: 'data-attachment', data: { id, ...extra } };
  }

  let f4Client = 0;

  /** Each F4 request is its own client, so the per-IP chat limiter is not shared. */
  function f4Ip(): string {
    f4Client += 1;
    return `10.61.${Math.floor(f4Client / 200)}.${f4Client % 200}`;
  }

  function chatWithParts(sessionId: string, parts: unknown[], extra: Record<string, unknown> = {}) {
    return api('/api/v1/chat', {
      method: 'POST',
      headers: { 'x-forwarded-for': f4Ip() },
      body: JSON.stringify({
        session_id: sessionId,
        workspace_id: workspaceId,
        provider_id: providerId,
        messages: [{ id: randomUUID(), role: 'user', parts }],
        ...extra,
      }),
    });
  }

  function modelMessages(): Array<{ role: string; content: unknown }> {
    const body = requestBodies.at(-1) as
      { messages?: Array<{ role: string; content: unknown }> } | undefined;
    return body?.messages ?? [];
  }

  it('sends bounded text to the model and keeps the reference in storage', async () => {
    script = [{ kind: 'text', text: 'read it', prompt: 10, completion: 2 }];
    callCount = 0;

    const sessionId = await createSession();
    const text = 'line one\nline two\n';
    const meta = await uploadAttachment(sessionId, 'notes.md', Buffer.from(text));
    const id = meta.id as string;

    await readStream(
      await chatWithParts(sessionId, [{ type: 'text', text: 'summarise' }, attachmentPart(id)]),
    );

    const serialized = JSON.stringify(modelMessages());
    expect(serialized).toContain('notes.md');
    expect(serialized).toContain('line one');
    expect(serialized).toContain('untrusted user-provided reference material');
    // No path, storage key or DATA_DIR leaks into the model request.
    expect(serialized).not.toContain(process.env.DATA_DIR as string);
    expect(serialized).not.toContain('storage_key');

    // The persisted user message keeps the clean reference, not the extracted text.
    const stored = db
      .prepare(
        `SELECT m.parts_json FROM messages m
           JOIN sessions s ON s.id = m.session_id
          WHERE m.session_id = ? AND m.role = 'user'
          ORDER BY m.created_at DESC LIMIT 1`,
      )
      .get(sessionId) as { parts_json: string };
    expect(stored.parts_json).toContain('data-attachment');
    expect(stored.parts_json).toContain(id);
    expect(stored.parts_json).not.toContain('line one');
  });

  it('never lets an attached PLAN.md trigger /next or replace the repository plan', async () => {
    await writePlan(PLAN_TWO_TASKS);

    script = [{ kind: 'text', text: 'reviewed', prompt: 10, completion: 2 }];
    callCount = 0;

    const sessionId = await createSession();
    const attachedPlan = '# PLAN\n\n- [ ] **ATTACHED-ONLY-TASK Do not run this**\n';
    const meta = await uploadAttachment(sessionId, 'PLAN.md', Buffer.from(attachedPlan));
    const id = meta.id as string;

    // Sending the attached plan as a normal prompt must NOT run a slice.
    await readStream(
      await chatWithParts(sessionId, [
        { type: 'text', text: 'review this plan' },
        attachmentPart(id),
      ]),
    );

    expect(lastSystemPrompt()).not.toContain('You are executing the next unchecked slice');
    expect(JSON.stringify(modelMessages())).not.toContain('T-ALPHA');

    // `/next` with the attached plan still selects the REPOSITORY plan.
    script = [{ kind: 'text', text: 'ran slice', prompt: 10, completion: 2 }];
    callCount = 0;

    await readStream(
      await chatWithParts(sessionId, [{ type: 'text', text: '/next' }, attachmentPart(id)]),
    );

    const system = lastSystemPrompt();
    expect(system).toContain('You are executing the next unchecked slice');
    expect(system).toContain('T-ALPHA');
    expect(system).not.toContain('ATTACHED-ONLY-TASK');

    await removePlan();
  });

  it('sends a normalized image as an SDK file part only to a vision-capable model', async () => {
    const { MODEL_CATALOGS } = await import('@mothership/shared');
    const visionModel = 'mock-vision-model';

    MODEL_CATALOGS.fireworks.push({
      id: visionModel,
      label: 'Mock Vision',
      supportsVision: true,
    });

    try {
      // The seeded `prov_fireworks` already owns the `fireworks` slug, so point
      // it at the mock server for the duration of this test and restore it.
      const patched = await api('/api/v1/providers/prov_fireworks', {
        method: 'PATCH',
        body: JSON.stringify({
          base_url: `http://127.0.0.1:${(provider.address() as AddressInfo).port}/v1`,
          default_model: visionModel,
        }),
      });
      expect(patched.status).toBe(200);
      const visionProviderId = 'prov_fireworks';

      script = [{ kind: 'text', text: 'seen', prompt: 10, completion: 2 }];
      callCount = 0;

      const sessionId = await createSession();
      const meta = await uploadAttachment(sessionId, 'shot.png', PNG_1x1);
      const id = meta.id as string;

      await readStream(
        await api('/api/v1/chat', {
          method: 'POST',
          headers: { 'x-forwarded-for': f4Ip() },
          body: JSON.stringify({
            session_id: sessionId,
            workspace_id: workspaceId,
            provider_id: visionProviderId,
            model_id: visionModel,
            messages: [
              {
                id: randomUUID(),
                role: 'user',
                parts: [{ type: 'text', text: 'what is this' }, attachmentPart(id)],
              },
            ],
          }),
        }),
      );

      const serialized = JSON.stringify(modelMessages());
      expect(serialized).toContain('data:image/png;base64,');
      expect(serialized).not.toContain(process.env.DATA_DIR as string);
    } finally {
      await api('/api/v1/providers/prov_fireworks', {
        method: 'PATCH',
        body: JSON.stringify({
          base_url: 'http://127.0.0.1:1/v1',
          default_model: 'auto',
        }),
      });
      const index = MODEL_CATALOGS.fireworks.findIndex((entry) => entry.id === visionModel);
      if (index >= 0) MODEL_CATALOGS.fireworks.splice(index, 1);
    }
  });

  it('sends no image bytes to a vision-disabled provider and explains why', async () => {
    script = [{ kind: 'text', text: 'no vision', prompt: 10, completion: 2 }];
    callCount = 0;

    const sessionId = await createSession();
    const meta = await uploadAttachment(sessionId, 'shot.png', PNG_1x1);
    const id = meta.id as string;

    await readStream(
      await chatWithParts(sessionId, [{ type: 'text', text: 'what is this' }, attachmentPart(id)]),
    );

    const serialized = JSON.stringify(modelMessages());
    expect(serialized).not.toContain('data:image/png;base64,');
    expect(serialized).toContain('does not have vision enabled');
    expect(serialized).toContain('shot.png');
  });

  it('rejects bad references synchronously with 400 before streaming', async () => {
    const sessionId = await createSession();
    const otherSession = await createSession();

    const foreign = await uploadAttachment(otherSession, 'other.txt', Buffer.from('other'));
    const own = await uploadAttachment(sessionId, 'own.txt', Buffer.from('own'));

    const cases: Array<[string, unknown[]]> = [
      ['unknown id', [{ type: 'text', text: 'hi' }, attachmentPart(randomUUID())]],
      ['cross-session id', [{ type: 'text', text: 'hi' }, attachmentPart(foreign.id as string)]],
      [
        'external url',
        [
          { type: 'text', text: 'hi' },
          { type: 'data-attachment', data: { id: 'http://evil.example/x' } },
        ],
      ],
      [
        'file:// url',
        [
          { type: 'text', text: 'hi' },
          { type: 'data-attachment', data: { id: 'file:///etc/passwd' } },
        ],
      ],
      [
        'spoofed file part',
        [
          { type: 'text', text: 'hi' },
          { type: 'file', mediaType: 'image/png', url: 'data:image/png;base64,AAAA' },
        ],
      ],
      [
        'too many files',
        [
          { type: 'text', text: 'hi' },
          ...Array.from({ length: 11 }, () => attachmentPart(own.id as string)),
        ],
      ],
    ];

    for (const [label, parts] of cases) {
      const response = await chatWithParts(sessionId, parts);
      expect(response.status, label).toBe(400);
      const body = (await response.json()) as { error: { code: string } };
      expect(body.error.code, label).toBe('VALIDATION_ERROR');
    }
  });

  it('rejects processing, failed and soft-deleted attachments', async () => {
    const sessionId = await createSession();
    const meta = await uploadAttachment(sessionId, 'state.txt', Buffer.from('state'));
    const id = meta.id as string;

    for (const status of ['processing', 'failed'] as const) {
      db.prepare('UPDATE attachments SET status = ? WHERE id = ?').run(status, id);
      const response = await chatWithParts(sessionId, [
        { type: 'text', text: 'hi' },
        attachmentPart(id),
      ]);
      expect(response.status, status).toBe(400);
    }

    db.prepare('UPDATE attachments SET status = ? WHERE id = ?').run('ready', id);
    db.prepare('UPDATE sessions SET deleted_at = ? WHERE id = ?').run(
      new Date().toISOString(),
      sessionId,
    );

    const deleted = await chatWithParts(sessionId, [
      { type: 'text', text: 'hi' },
      attachmentPart(id),
    ]);
    // The session itself is gone, so the route answers 404/400 — either way the
    // turn never reaches the model.
    expect([400, 404]).toContain(deleted.status);
    db.prepare('UPDATE sessions SET deleted_at = NULL WHERE id = ?').run(sessionId);
  });

  it('applies the 25 MB limit per message, not across the resent history', async () => {
    script = [{ kind: 'text', text: 'turn two ok', prompt: 10, completion: 2 }];
    callCount = 0;

    const sessionId = await createSession();

    // Seed two attachments whose sizes sum past 25 MB but each is under it,
    // without uploading 27 MB of bytes: the size comes from the stored row.
    const insert = db.prepare(
      `INSERT INTO attachments
         (id, session_id, workspace_id, original_name, media_type, size_bytes, kind, storage_key, status)
       VALUES (?, ?, ?, ?, 'text/plain', ?, 'text', ?, 'ready')`,
    );

    const turnOne = randomUUID();
    const turnTwo = randomUUID();
    insert.run(
      turnOne,
      sessionId,
      workspaceId,
      'turn-one.txt',
      15 * 1024 * 1024,
      `${sessionId}/${turnOne}`,
    );
    insert.run(
      turnTwo,
      sessionId,
      workspaceId,
      'turn-two.txt',
      12 * 1024 * 1024,
      `${sessionId}/${turnTwo}`,
    );

    // Each row needs real bytes on disk for the model-facing read.
    for (const [id, name] of [
      [turnOne, 'turn-one.txt'],
      [turnTwo, 'turn-two.txt'],
    ] as const) {
      const dir = path.join(process.env.DATA_DIR as string, 'attachments', sessionId, id);
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, 'original'), `${name} body\n`);
    }

    const response = await api('/api/v1/chat', {
      method: 'POST',
      headers: { 'x-forwarded-for': f4Ip() },
      body: JSON.stringify({
        session_id: sessionId,
        workspace_id: workspaceId,
        provider_id: providerId,
        messages: [
          {
            id: randomUUID(),
            role: 'user',
            parts: [{ type: 'text', text: 'first turn' }, attachmentPart(turnOne)],
          },
          { id: randomUUID(), role: 'assistant', parts: [{ type: 'text', text: 'ok' }] },
          {
            id: randomUUID(),
            role: 'user',
            parts: [{ type: 'text', text: 'second turn' }, attachmentPart(turnTwo)],
          },
        ],
      }),
    });

    expect(response.status).toBe(200);
    await readStream(response);

    // A single message over 25 MB is still rejected.
    const over = await chatWithParts(sessionId, [
      { type: 'text', text: 'one message too big' },
      attachmentPart(turnOne),
      attachmentPart(turnTwo),
    ]);
    expect(over.status).toBe(400);
    expect(((await over.json()) as { error: { code: string } }).error.code).toBe(
      'VALIDATION_ERROR',
    );
  });

  it('leaves a new session untouched when an attachment reference is rejected', async () => {
    const sessionId = await createSession();

    const response = await chatWithParts(sessionId, [
      { type: 'text', text: 'this should not rename the session' },
      attachmentPart(randomUUID()),
    ]);

    expect(response.status).toBe(400);

    const row = db.prepare('SELECT title FROM sessions WHERE id = ?').get(sessionId) as {
      title: string;
    };
    expect(row.title).toBe('New session');
  });

  it('rejects more than three images in one turn', async () => {
    const sessionId = await createSession();
    const ids: string[] = [];

    for (let i = 0; i < 4; i += 1) {
      const meta = await uploadAttachment(sessionId, `img-${i}.png`, PNG_1x1);
      ids.push(meta.id as string);
    }

    const response = await chatWithParts(sessionId, [
      { type: 'text', text: 'four images' },
      ...ids.map((id) => attachmentPart(id)),
    ]);

    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
      'VALIDATION_ERROR',
    );
  });
});

describe('R2 selection persistence', () => {
  it('persists provider, model and reasoning effort changed by a chat turn', async () => {
    const createdProvider = await api('/api/v1/providers', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Mock Provider 2',
        slug: 'mock2',
        base_url: mockBaseUrl,
        api_key: 'test-key-2',
        default_model: 'mock-model-2',
        is_default: false,
      }),
    });
    expect(createdProvider.status).toBe(201);
    const secondProviderId = ((await createdProvider.json()) as { id: string }).id;

    script = [{ kind: 'text', text: 'Selection saved.', prompt: 10, completion: 2 }];
    callCount = 0;

    const sessionId = await createSession();
    const response = await api('/api/v1/chat', {
      method: 'POST',
      body: chatBody(sessionId, 'Use the other provider', {
        provider_id: secondProviderId,
        model_id: 'mock-model-2',
        reasoning_effort: 'low',
      }),
      headers: { 'x-forwarded-for': '10.8.0.2' },
    });

    expect(response.status).toBe(200);
    await readStream(response);

    const row = db
      .prepare('SELECT provider_id, model_id, reasoning_effort FROM sessions WHERE id = ?')
      .get(sessionId) as { provider_id: string; model_id: string; reasoning_effort: string };

    expect(row).toEqual({
      provider_id: secondProviderId,
      model_id: 'mock-model-2',
      reasoning_effort: 'low',
    });

    const detail = await api(`/api/v1/sessions/${sessionId}`);
    const payload = (await detail.json()) as {
      session: { provider_id: string; model_id: string; reasoning_effort: string };
    };
    expect(payload.session.provider_id).toBe(secondProviderId);
    expect(payload.session.model_id).toBe('mock-model-2');
    expect(payload.session.reasoning_effort).toBe('low');
  });

  it('does not persist a selection when the turn is rejected before streaming', async () => {
    script = [{ kind: 'text', text: 'Should not run.', prompt: 10, completion: 2 }];
    callCount = 0;

    const sessionId = await createSession();
    const before = db
      .prepare('SELECT provider_id, model_id, reasoning_effort FROM sessions WHERE id = ?')
      .get(sessionId) as { provider_id: string; model_id: string; reasoning_effort: string };

    const response = await api('/api/v1/chat', {
      method: 'POST',
      body: JSON.stringify({
        session_id: sessionId,
        workspace_id: workspaceId,
        provider_id: providerId,
        model_id: 'mock-model-2',
        reasoning_effort: 'low',
        messages: [
          {
            id: randomUUID(),
            role: 'user',
            parts: [
              { type: 'text', text: 'bad attachment' },
              { type: 'data-attachment', data: { id: 'missing-attachment', kind: 'text' } },
            ],
          },
        ],
      }),
      headers: { 'x-forwarded-for': '10.8.0.3' },
    });

    expect(response.status).toBe(400);
    const after = db
      .prepare('SELECT provider_id, model_id, reasoning_effort FROM sessions WHERE id = ?')
      .get(sessionId) as { provider_id: string; model_id: string; reasoning_effort: string };
    expect(after).toEqual(before);
  });
});

describe('G3 /compact session handoff', () => {
  it('refuses an empty session with 409 CONFLICT', async () => {
    const sessionId = await createSession();

    const response = await api(`/api/v1/sessions/${sessionId}/compact`, {
      method: 'POST',
      headers: { 'x-forwarded-for': '10.10.0.1' },
    });

    expect(response.status).toBe(409);
    const body = (await response.json()) as { error: { message: string } };
    expect(body.error.message).toBe('This session has no messages to compact yet.');
  });

  it('returns 404 for a missing session', async () => {
    const response = await api('/api/v1/sessions/does-not-exist/compact', {
      method: 'POST',
      headers: { 'x-forwarded-for': '10.10.0.2' },
    });

    expect(response.status).toBe(404);
  });

  it('returns 502 UPSTREAM_ERROR without leaking paths or image payloads when summarization fails', async () => {
    script = [{ kind: 'text', text: 'Work completed.', prompt: 10, completion: 2 }];
    callCount = 0;

    const sessionId = await createSession();
    const chat = await api('/api/v1/chat', {
      method: 'POST',
      body: chatBody(sessionId, 'TRIGGER_COMPACT_ERROR'),
      headers: { 'x-forwarded-for': '10.10.0.5' },
    });
    expect(chat.status).toBe(200);
    await readStream(chat);

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const response = await api(`/api/v1/sessions/${sessionId}/compact`, {
        method: 'POST',
        headers: { 'x-forwarded-for': '10.10.0.6' },
      });

      expect(response.status).toBe(502);
      const body = (await response.json()) as { error: { code: string; message: string } };
      expect(body.error.code).toBe('UPSTREAM_ERROR');
      expect(body.error.message).toContain('could not be compacted');

      const logged = errorSpy.mock.calls.flat().map(String).join(' ');
      expect(logged).toContain('[compact] upstream error');
      expect(logged).not.toContain(process.env.DATA_DIR as string);
      expect(logged).not.toContain('data:image/png;base64');
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('creates a Compact continuation session with the Markdown summary and inherited settings', async () => {
    compactCalls = [];
    script = [{ kind: 'text', text: 'Work completed.', prompt: 10, completion: 2 }];
    callCount = 0;

    const sessionId = await createSession({
      title: 'Original Session',
      mode: 'ask',
      reasoning_effort: 'low',
      permission_mode: 'read_only',
    });

    const chat = await api('/api/v1/chat', {
      method: 'POST',
      body: chatBody(sessionId, 'Please summarize this session'),
      headers: { 'x-forwarded-for': '10.10.0.3' },
    });
    expect(chat.status).toBe(200);
    await readStream(chat);

    const response = await api(`/api/v1/sessions/${sessionId}/compact`, {
      method: 'POST',
      headers: { 'x-forwarded-for': '10.10.0.4' },
    });

    expect(response.status).toBe(201);
    const payload = (await response.json()) as {
      session: {
        id: string;
        workspace_id: string;
        provider_id: string | null;
        title: string;
        model_id: string;
        mode: string;
        reasoning_effort: string;
        permission_mode: string;
      };
    };

    expect(payload.session.title).toBe('Compact: Original Session');
    expect(payload.session.workspace_id).toBe(workspaceId);
    expect(payload.session.provider_id).toBe(providerId);
    expect(payload.session.model_id).toBe('mock-model');
    expect(payload.session.mode).toBe('ask');
    expect(payload.session.reasoning_effort).toBe('low');
    expect(payload.session.permission_mode).toBe('read_only');

    const detail = await api(`/api/v1/sessions/${payload.session.id}`);
    const detailBody = (await detail.json()) as {
      messages: Array<{ role: string; content: string; parts_json: string | null }>;
    };
    expect(detailBody.messages).toHaveLength(1);
    expect(detailBody.messages[0]?.role).toBe('assistant');
    expect(detailBody.messages[0]?.content).toContain('## Goal');
    expect(detailBody.messages[0]?.content).toContain('## Remaining Next Steps');
    expect(JSON.parse(detailBody.messages[0]?.parts_json ?? '[]')).toEqual([
      { type: 'text', text: detailBody.messages[0]?.content },
    ]);

    expect(compactCalls).toHaveLength(1);
    expect(compactCalls[0]?.prompt).toContain('Please summarize this session');
    expect(compactCalls[0]?.transcript).not.toContain(process.env.DATA_DIR as string);
  });
});

describe('G9 dual-mode chat sessions', () => {
  it('creates, lists and locks Chat Mode sessions while keeping Code Mode validation strict', async () => {
    const created = await api('/api/v1/sessions', {
      method: 'POST',
      body: JSON.stringify({ kind: 'chat', provider_id: providerId, title: 'Repo-free chat' }),
    });
    expect(created.status).toBe(201);
    const chat = (await created.json()) as {
      id: string;
      kind: string;
      workspace_id: string | null;
      mode: string;
      permission_mode: string;
    };
    expect(chat).toMatchObject({
      kind: 'chat',
      workspace_id: null,
      mode: 'chat',
      permission_mode: 'read_only',
    });

    const chatList = (await (await api('/api/v1/sessions?kind=chat')).json()) as {
      data: Array<{ id: string; kind: string }>;
    };
    expect(chatList.data.some((session) => session.id === chat.id && session.kind === 'chat')).toBe(
      true,
    );
    const codeList = (await (await api('/api/v1/sessions?kind=code')).json()) as {
      data: Array<{ id: string }>;
    };
    expect(codeList.data.some((session) => session.id === chat.id)).toBe(false);
    expect((await api('/api/v1/sessions?kind=invalid')).status).toBe(400);

    const chatWithWorkspace = await api('/api/v1/sessions', {
      method: 'POST',
      body: JSON.stringify({
        kind: 'chat',
        workspace_id: workspaceId,
        provider_id: providerId,
      }),
    });
    expect(chatWithWorkspace.status).toBe(400);

    const codeWithoutWorkspace = await api('/api/v1/sessions', {
      method: 'POST',
      body: JSON.stringify({ provider_id: providerId }),
    });
    expect(codeWithoutWorkspace.status).toBe(400);

    const codeWithChatMode = await api('/api/v1/sessions', {
      method: 'POST',
      body: JSON.stringify({
        workspace_id: workspaceId,
        provider_id: providerId,
        mode: 'chat',
      }),
    });
    expect(codeWithChatMode.status).toBe(400);

    const widenMode = await api(`/api/v1/sessions/${chat.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ mode: 'build' }),
    });
    expect(widenMode.status).toBe(409);

    const widenPermission = await api(`/api/v1/sessions/${chat.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ permission_mode: 'workspace_jail' }),
    });
    expect(widenPermission.status).toBe(409);
  });

  it('runs toolless chat turns, supports attachments and compact, and rejects workspace targeting', async () => {
    const created = await api('/api/v1/sessions', {
      method: 'POST',
      body: JSON.stringify({ kind: 'chat', provider_id: providerId }),
    });
    expect(created.status).toBe(201);
    const chat = (await created.json()) as { id: string; title: string };
    expect(chat.title).toBe('New chat');

    const form = new FormData();
    form.set('file', new File([new Uint8Array(Buffer.from('notes for chat'))], 'notes.md'));
    const uploaded = await api(`/api/v1/sessions/${chat.id}/attachments`, {
      method: 'POST',
      body: form,
      headers: { 'x-forwarded-for': '10.71.0.10' },
    });
    expect(uploaded.status).toBe(201);
    const attachment = (await uploaded.json()) as { id: string };

    script = [{ kind: 'text', text: 'Here is a draft PLAN.md', prompt: 50, completion: 10 }];
    callCount = 0;
    const response = await api('/api/v1/chat', {
      method: 'POST',
      headers: { 'x-forwarded-for': '10.71.0.11' },
      body: JSON.stringify({
        session_id: chat.id,
        provider_id: providerId,
        messages: [
          {
            id: randomUUID(),
            role: 'user',
            parts: [
              { type: 'text', text: 'Draft a PLAN.md' },
              {
                type: 'data-attachment',
                data: { id: attachment.id, original_name: 'notes.md' },
              },
            ],
          },
        ],
      }),
    });
    expect(response.status).toBe(200);
    await readStream(response);

    const providerBody = requestBodies.at(-1) as Record<string, unknown> | undefined;
    expect(providerBody).toBeDefined();
    expect(toolNamesFromBody(providerBody)).toEqual(['web_fetch']);
    expect(lastSystemPrompt()).toContain(
      'No repository or workspace tools are attached in Chat Mode',
    );
    expect(lastSystemPrompt()).toContain('Only `web_fetch { url }` is available');
    expect(lastSystemPrompt()).toContain('- [ ] **Title**');
    expect(runRow(chat.id)?.status).toBe('completed');
    expect(runRow(chat.id)?.tokens_per_sec).toBeGreaterThan(0);

    const named = (await (await api(`/api/v1/sessions/${chat.id}`)).json()) as {
      session: { title: string; kind: string; workspace_id: string | null };
      messages: Array<{ role: string; content: string; parts_json: string | null }>;
    };
    expect(named.session).toMatchObject({
      title: 'Draft a PLAN.md',
      kind: 'chat',
      workspace_id: null,
    });
    expect(named.messages.some((message) => (message.parts_json ?? '').includes('notes.md'))).toBe(
      true,
    );

    const badWorkspace = await api('/api/v1/chat', {
      method: 'POST',
      headers: { 'x-forwarded-for': '10.71.0.12' },
      body: chatBody(chat.id, 'hello'),
    });
    expect(badWorkspace.status).toBe(400);
    expect(((await badWorkspace.json()) as { error: { message: string } }).error.message).toBe(
      'Chat sessions cannot target a workspace',
    );

    const next = await api('/api/v1/chat', {
      method: 'POST',
      headers: { 'x-forwarded-for': '10.71.0.13' },
      body: JSON.stringify({
        session_id: chat.id,
        provider_id: providerId,
        messages: [{ id: randomUUID(), role: 'user', parts: [{ type: 'text', text: '/next' }] }],
      }),
    });
    expect(next.status).toBe(409);
    expect(((await next.json()) as { error: { message: string } }).error.message).toBe(
      '/next and repository coding modes require Code Mode with a cloned repository.',
    );

    const codingMode = await api('/api/v1/chat', {
      method: 'POST',
      headers: { 'x-forwarded-for': '10.71.0.14' },
      body: JSON.stringify({
        session_id: chat.id,
        provider_id: providerId,
        mode: 'build',
        messages: [{ id: randomUUID(), role: 'user', parts: [{ type: 'text', text: 'hello' }] }],
      }),
    });
    expect(codingMode.status).toBe(409);

    compactCalls = [];
    const compact = await api(`/api/v1/sessions/${chat.id}/compact`, {
      method: 'POST',
      headers: { 'x-forwarded-for': '10.71.0.15' },
    });
    expect(compact.status).toBe(201);
    const compacted = (await compact.json()) as {
      session: {
        id: string;
        kind: string;
        workspace_id: string | null;
        mode: string;
        permission_mode: string;
      };
    };
    expect(compacted.session).toMatchObject({
      kind: 'chat',
      workspace_id: null,
      mode: 'chat',
      permission_mode: 'read_only',
    });
    expect(compactCalls[0]?.diffSummary).toBe('No repository workspace (Chat Mode).');
  });
});

describe('G10 web_fetch tool', () => {
  it('attaches only web_fetch in Chat Mode, executes it with pinned DNS, and audits success and SSRF block', async () => {
    const { setWebFetchTransportForTests } = await import('../agent/tools/web-fetch.js');
    const requests: Array<{ url: string; address: string; family: number }> = [];
    setWebFetchTransportForTests({
      lookup: async () => [{ address: '93.184.216.34', family: 4 }],
      transport: async (request) => {
        requests.push({
          url: request.url.href,
          address: request.address,
          family: request.family,
        });
        return {
          statusCode: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
          body: Buffer.from(
            '<html><body><h1>Fetched Example</h1><script>alert(1)</script></body></html>',
          ),
        };
      },
    });

    try {
      const created = await api('/api/v1/sessions', {
        method: 'POST',
        body: JSON.stringify({ kind: 'chat', provider_id: providerId, title: 'Fetch test' }),
      });
      expect(created.status).toBe(201);
      const chat = (await created.json()) as { id: string };

      script = [
        {
          kind: 'tool',
          name: 'web_fetch',
          args: { url: 'https://example.com/g10' },
          prompt: 20,
          completion: 5,
        },
        { kind: 'text', text: 'Fetched ok.', prompt: 10, completion: 2 },
      ];
      callCount = 0;
      const before = requestBodies.length;
      const response = await api('/api/v1/chat', {
        method: 'POST',
        headers: { 'x-forwarded-for': '10.72.0.1' },
        body: JSON.stringify({
          session_id: chat.id,
          provider_id: providerId,
          messages: [
            {
              id: randomUUID(),
              role: 'user',
              parts: [{ type: 'text', text: 'Fetch https://example.com/g10' }],
            },
          ],
        }),
      });
      expect(response.status).toBe(200);
      const stream = await readStream(response);
      expect(stream).toContain('Fetched ok.');

      const firstProviderBody = requestBodies[before] as Record<string, unknown> | undefined;
      expect(toolNamesFromBody(firstProviderBody)).toEqual(['web_fetch']);
      for (const forbidden of [
        'read_file',
        'write_file',
        'run_command',
        'list_files',
        'git_diff',
      ]) {
        expect(toolNamesFromBody(firstProviderBody)).not.toContain(forbidden);
      }
      expect(requestBodies.length - before).toBeGreaterThanOrEqual(2);

      const rows = toolRows(chat.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ tool_name: 'web_fetch', status: 'success' });
      expect(String(rows[0]?.output_preview)).toContain(
        '[Fetched URL: https://example.com/g10 (text/html)',
      );
      expect(String(rows[0]?.output_preview)).toContain('Fetched Example');
      expect(String(rows[0]?.output_preview)).not.toContain('alert(1)');
      expect(requests).toEqual([
        { url: 'https://example.com/g10', address: '93.184.216.34', family: 4 },
      ]);

      script = [
        {
          kind: 'tool',
          name: 'web_fetch',
          args: { url: 'http://169.254.169.254/latest/meta-data' },
          prompt: 20,
          completion: 5,
        },
        { kind: 'text', text: 'Blocked ok.', prompt: 10, completion: 2 },
      ];
      callCount = 0;
      const beforeBlocked = requestBodies.length;
      const blockedResponse = await api('/api/v1/chat', {
        method: 'POST',
        headers: { 'x-forwarded-for': '10.72.0.2' },
        body: JSON.stringify({
          session_id: chat.id,
          provider_id: providerId,
          messages: [
            {
              id: randomUUID(),
              role: 'user',
              parts: [{ type: 'text', text: 'Fetch metadata' }],
            },
          ],
        }),
      });
      expect(blockedResponse.status).toBe(200);
      const blockedStream = await readStream(blockedResponse);
      expect(blockedStream).toContain('Blocked ok.');
      expect(
        toolNamesFromBody(requestBodies[beforeBlocked] as Record<string, unknown> | undefined),
      ).toEqual(['web_fetch']);

      const allRows = toolRows(chat.id);
      expect(allRows).toHaveLength(2);
      expect(allRows[1]).toMatchObject({ tool_name: 'web_fetch', status: 'blocked' });
      expect(String(allRows[1]?.output_preview)).toMatch(/blocked/i);
      expect(requests).toHaveLength(1);
    } finally {
      setWebFetchTransportForTests(null);
    }
  });
});

describe('G4 provider model discovery', () => {
  it('requires auth (401) and returns 404 for a missing provider', async () => {
    const anonymous = await app.request(
      'http://mothership.test/api/v1/providers/prov_fireworks/models',
      { headers: { host: 'mothership.test' } },
    );
    expect(anonymous.status).toBe(401);

    const missing = await api('/api/v1/providers/does-not-exist/models');
    expect(missing.status).toBe(404);
  });

  it('returns catalog models for an unconfigured provider without a network call', async () => {
    providerModelsCalls = [];
    const response = await api('/api/v1/providers/prov_custom/models');
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      source: string;
      data: Array<{ id: string; supports_vision: boolean; pricing_tier: string }>;
    };
    expect(body.source).toBe('catalog');
    expect(body.data.some((model) => model.id === 'gpt-4o')).toBe(true);
    expect(providerModelsCalls).toHaveLength(0);
  });

  it('fetches 300+ OpenRouter-style models and accepts a fetched model on sessions and chat', async () => {
    providerModelsCalls = [];
    const created = await api('/api/v1/providers', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Fetched Models Mock',
        slug: 'fetched-mock',
        base_url: mockBaseUrl,
        api_key: 'fetched-test-key',
        default_model: 'vendor/free-model:free',
      }),
    });
    expect(created.status).toBe(201);
    const provider = (await created.json()) as { id: string };

    const modelsResponse = await api(`/api/v1/providers/${provider.id}/models`);
    expect(modelsResponse.status).toBe(200);
    const modelsBody = (await modelsResponse.json()) as {
      source: string;
      data: Array<{
        id: string;
        label: string;
        context_limit?: number;
        pricing_tier: string;
        supports_vision: boolean;
      }>;
    };
    expect(modelsBody.source).toBe('live');
    expect(modelsBody.data.length).toBeGreaterThanOrEqual(305);
    expect(modelsBody.data.find((model) => model.id === 'vendor/free-model:free')).toMatchObject({
      label: 'Free Model',
      context_limit: 8192,
      pricing_tier: 'free',
      supports_vision: false,
    });
    expect(modelsBody.data.find((model) => model.id === 'vendor/paid-model')).toMatchObject({
      pricing_tier: 'paid',
      context_limit: 128000,
    });
    expect(providerModelsCalls.at(-1)?.authorization).toMatch(/^Bearer /);

    const sessionResponse = await api('/api/v1/sessions', {
      method: 'POST',
      body: JSON.stringify({
        workspace_id: workspaceId,
        provider_id: provider.id,
        model_id: 'vendor/free-model:free',
      }),
    });
    expect(sessionResponse.status).toBe(201);
    const session = (await sessionResponse.json()) as { id: string; model_id: string };
    expect(session.model_id).toBe('vendor/free-model:free');

    script = [{ kind: 'text', text: 'Fetched model replied.', prompt: 10, completion: 2 }];
    callCount = 0;
    const chat = await api('/api/v1/chat', {
      method: 'POST',
      body: JSON.stringify({
        session_id: session.id,
        workspace_id: workspaceId,
        provider_id: provider.id,
        model_id: 'vendor/free-model:free',
        messages: [
          {
            id: randomUUID(),
            role: 'user',
            parts: [{ type: 'text', text: 'Use the fetched model' }],
          },
        ],
      }),
      headers: { 'x-forwarded-for': '10.11.0.1' },
    });
    expect(chat.status).toBe(200);
    await readStream(chat);
    expect(requestBodies.at(-1)?.model).toBe('vendor/free-model:free');
  });

  it('merges verified Fireworks auto into a live /models response', async () => {
    const patched = await api('/api/v1/providers/prov_fireworks', {
      method: 'PATCH',
      body: JSON.stringify({
        base_url: 'https://fireworks.example/v1',
        api_key: 'fw-test-key',
        default_model: 'auto',
      }),
    });
    expect(patched.status).toBe(200);

    try {
      const response = await api('/api/v1/providers/prov_fireworks/models');
      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        source: string;
        data: Array<{ id: string; label: string; supports_vision: boolean }>;
      };
      expect(body.source).toBe('live');
      expect(body.data.find((model) => model.id === 'auto')).toMatchObject({
        label: 'Nexus Auto',
        supports_vision: true,
      });
      expect(body.data.some((model) => model.id === 'accounts/fireworks/models/live-model')).toBe(
        true,
      );
    } finally {
      await api('/api/v1/providers/prov_fireworks', {
        method: 'PATCH',
        body: JSON.stringify({
          base_url: 'http://127.0.0.1:1/v1',
          api_key: null,
          default_model: 'auto',
        }),
      });
    }
  });

  it('returns a safe fallback warning on upstream 500', async () => {
    const created = await api('/api/v1/providers', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Failing Models Mock',
        slug: 'failing-mock',
        base_url: 'https://fail.example/v1',
        api_key: 'secret-test-key',
        default_model: 'fallback-model',
      }),
    });
    expect(created.status).toBe(201);
    const provider = (await created.json()) as { id: string };
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const response = await api(`/api/v1/providers/${provider.id}/models`);
      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        source: string;
        warning: string;
        data: Array<{ id: string }>;
      };
      expect(body.source).toBe('fallback');
      expect(body.warning).toBe(
        'Could not load live models from provider; showing saved defaults.',
      );
      expect(body.data.some((model) => model.id === 'fallback-model')).toBe(true);
      const logged = log.mock.calls.flat().map(String).join(' ');
      expect(logged).not.toContain('secret-test-key');
    } finally {
      log.mockRestore();
    }
  });
});

describe('G5 read-only workspace file preview', () => {
  it('returns file content with path jail, protected-path and error enforcement', async () => {
    const file = path.join(workspacePath, 'g5-preview.txt');
    await fs.writeFile(file, 'first line\nsecond line\n');
    const envFile = path.join(workspacePath, '.env');
    const dir = path.join(workspacePath, 'g5-preview-dir');
    await fs.writeFile(envFile, 'SECRET=1\n');
    await fs.mkdir(dir, { recursive: true });

    try {
      const ok = await api(
        `/api/v1/workspaces/${workspaceId}/file?path=${encodeURIComponent('g5-preview.txt')}`,
      );
      expect(ok.status).toBe(200);
      await expect(ok.json()).resolves.toEqual({
        workspace_id: workspaceId,
        path: 'g5-preview.txt',
        content: 'first line\nsecond line',
        total_lines: 2,
        truncated: false,
      });

      const missingParam = await api(`/api/v1/workspaces/${workspaceId}/file`);
      expect(missingParam.status).toBe(400);
      await expect(missingParam.json()).resolves.toMatchObject({
        error: { code: 'VALIDATION_ERROR' },
      });

      const directory = await api(
        `/api/v1/workspaces/${workspaceId}/file?path=${encodeURIComponent('g5-preview-dir')}`,
      );
      expect(directory.status).toBe(400);
      await expect(directory.json()).resolves.toMatchObject({
        error: { code: 'VALIDATION_ERROR' },
      });

      const missingFile = await api(
        `/api/v1/workspaces/${workspaceId}/file?path=${encodeURIComponent('nope.txt')}`,
      );
      expect(missingFile.status).toBe(404);
      await expect(missingFile.json()).resolves.toMatchObject({
        error: { code: 'NOT_FOUND' },
      });

      const missingWorkspace = await api(
        `/api/v1/workspaces/ws_missing/file?path=${encodeURIComponent('g5-preview.txt')}`,
      );
      expect(missingWorkspace.status).toBe(404);

      const protectedEnv = await api(
        `/api/v1/workspaces/${workspaceId}/file?path=${encodeURIComponent('.env')}`,
      );
      expect(protectedEnv.status).toBe(403);
      await expect(protectedEnv.json()).resolves.toMatchObject({
        error: { code: 'SANDBOX_VIOLATION' },
      });

      const traversal = await api(
        `/api/v1/workspaces/${workspaceId}/file?path=${encodeURIComponent('../secret.txt')}`,
      );
      expect(traversal.status).toBe(403);
      await expect(traversal.json()).resolves.toMatchObject({
        error: { code: 'SANDBOX_VIOLATION' },
      });

      const unauthenticated = await app.request(
        `http://mothership.test/api/v1/workspaces/${workspaceId}/file?path=g5-preview.txt`,
        { headers: { host: 'mothership.test' } },
      );
      expect(unauthenticated.status).toBe(401);
    } finally {
      await fs.rm(file, { force: true });
      await fs.rm(envFile, { force: true });
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

describe('G7.2 doom-loop circuit breaker', () => {
  it('short-circuits the 3rd identical failing call, finalizes the audit row and completes cleanly', async () => {
    const command = "printf 'x\\n' >> doom-loop-count.txt; exit 1";
    const failing = {
      kind: 'tool' as const,
      name: 'run_command' as const,
      args: { command },
      prompt: 10,
      completion: 2,
    };
    script = [
      failing,
      failing,
      failing,
      { kind: 'text', text: 'Adapted after the circuit breaker.', prompt: 10, completion: 2 },
    ];
    callCount = 0;

    const sessionId = await createSession();
    const response = await api('/api/v1/chat', {
      method: 'POST',
      headers: { 'x-forwarded-for': '10.12.0.1' },
      body: chatBody(sessionId, 'Retry the same failing command until it works'),
    });

    expect(response.status).toBe(200);
    const stream = await readStream(response);
    expect(stream).toContain('Adapted after the circuit breaker.');

    const run = await settledRun(sessionId);
    expect(run.status).toBe('completed');

    const tools = toolRows(sessionId);
    expect(tools).toHaveLength(3);
    expect(tools.map((row) => row.status)).toEqual(['error', 'error', 'blocked']);
    expect(String(tools[2]?.output_preview)).toContain('Circuit breaker');
    expect(String(tools[2]?.output_preview)).toContain('3 attempts');

    // The 3rd call was short-circuited before execution: only two writes happened.
    const countFile = path.join(workspacePath, 'doom-loop-count.txt');
    const lines = (await fs.readFile(countFile, 'utf8')).trim().split('\n');
    expect(lines).toHaveLength(2);
    await fs.rm(countFile, { force: true });
  });
});

describe('G7.3/G7.4 repo AGENTS.md reaches the dynamic prompt', () => {
  it('injects cloned repo AGENTS.md as fenced untrusted guidance while the static prefix stays invariant', async () => {
    const agentsPath = path.join(workspacePath, 'AGENTS.md');
    await fs.rm(agentsPath, { force: true });

    const sessionId = await createSession();
    script = [{ kind: 'text', text: 'First turn.', prompt: 10, completion: 2 }];
    callCount = 0;
    await readStream(
      await api('/api/v1/chat', {
        method: 'POST',
        headers: { 'x-forwarded-for': '10.12.0.2' },
        body: chatBody(sessionId, 'First turn'),
      }),
    );
    const before = lastSystemPrompt();

    try {
      await fs.writeFile(agentsPath, 'REPO_GUIDANCE_MARKER\nUse tabs in this repository.\n');
      script = [{ kind: 'text', text: 'Second turn.', prompt: 10, completion: 2 }];
      callCount = 0;
      await readStream(
        await api('/api/v1/chat', {
          method: 'POST',
          headers: { 'x-forwarded-for': '10.12.0.3' },
          body: chatBody(sessionId, 'Second turn'),
        }),
      );
      const after = lastSystemPrompt();

      const staticBefore = before.slice(0, before.indexOf('\n\nWorkspace:'));
      const staticAfter = after.slice(0, after.indexOf('\n\nWorkspace:'));
      expect(staticAfter).toBe(staticBefore);
      expect(staticAfter).toContain('Repository rules:');
      expect(staticAfter).toMatch(/untrusted repository guidance/i);

      expect(before).not.toContain('Repository instructions (AGENTS.md)');
      expect(after).toContain('Repository instructions (AGENTS.md)');
      expect(after).toContain('```text\nREPO_GUIDANCE_MARKER\nUse tabs in this repository.\n```');
      expect(after).toMatch(/untrusted repository guidance/i);
    } finally {
      await fs.rm(agentsPath, { force: true });
    }
  });
});

describe('G7.5 snapshot-bound Git undo', () => {
  async function createRevertWorkspace(slug: string): Promise<{ id: string; localPath: string }> {
    const { insertWorkspace } = await import('../db/queries.js');
    const id = randomUUID();
    const localPath = path.join(process.env.WORKSPACES_DIR as string, slug);
    await fs.mkdir(localPath, { recursive: true });
    await fs.writeFile(path.join(localPath, 'README.md'), 'initial readme\n');
    await fs.writeFile(path.join(localPath, 'tracked.txt'), 'initial tracked\n');
    git(['init', '-q', '-b', 'main'], localPath);
    git(['add', '-A'], localPath);
    git(['-c', 'user.name=e2e', '-c', 'user.email=e2e@test', 'commit', '-qm', 'init'], localPath);
    insertWorkspace({
      id,
      name: slug,
      slug,
      repo_url: 'https://github.com/e2e/demo',
      default_branch: 'main',
      local_path: localPath,
      github_pat_encrypted: null,
      default_permission_mode: 'workspace_jail',
      has_plan_md: false,
    });
    return { id, localPath };
  }

  it('reverts tracked edits, staged new files and untracked files back to clean HEAD', async () => {
    const { id, localPath } = await createRevertWorkspace('g7-revert-full');
    await fs.writeFile(path.join(localPath, 'README.md'), 'changed staged\n');
    git(['add', 'README.md'], localPath);
    await fs.writeFile(path.join(localPath, 'tracked.txt'), 'changed unstaged\n');
    await fs.writeFile(path.join(localPath, 'staged-new.txt'), 'new staged\n');
    git(['add', 'staged-new.txt'], localPath);
    await fs.writeFile(path.join(localPath, 'untracked.txt'), 'untracked\n');

    const diffResponse = await api(`/api/v1/workspaces/${id}/diff`);
    expect(diffResponse.status).toBe(200);
    const diff = (await diffResponse.json()) as { snapshot_id: string | null };
    expect(diff.snapshot_id).not.toBeNull();

    const revertResponse = await api(`/api/v1/workspaces/${id}/revert`, {
      method: 'POST',
      body: JSON.stringify({ snapshot_id: diff.snapshot_id }),
    });
    expect(revertResponse.status).toBe(200);
    const body = (await revertResponse.json()) as {
      reverted: boolean;
      workspace_id: string;
      snapshot_id: string;
      reverted_paths: string[];
    };
    expect(body.reverted).toBe(true);
    expect(body.workspace_id).toBe(id);
    expect(body.snapshot_id).toBe(diff.snapshot_id);
    expect(body.reverted_paths.slice().sort()).toEqual([
      'README.md',
      'staged-new.txt',
      'tracked.txt',
      'untracked.txt',
    ]);

    expect(await fs.readFile(path.join(localPath, 'README.md'), 'utf8')).toBe('initial readme\n');
    expect(await fs.readFile(path.join(localPath, 'tracked.txt'), 'utf8')).toBe(
      'initial tracked\n',
    );
    await expect(fs.stat(path.join(localPath, 'staged-new.txt'))).rejects.toThrow();
    await expect(fs.stat(path.join(localPath, 'untracked.txt'))).rejects.toThrow();
    const status = execFileSync('git', ['status', '--porcelain'], { cwd: localPath }).toString();
    expect(status.trim()).toBe('');
  });

  it('rejects stale/missing snapshots and protected paths without touching files', async () => {
    const { id, localPath } = await createRevertWorkspace('g7-revert-guards');
    await fs.writeFile(path.join(localPath, 'README.md'), 'changed once\n');
    await fs.writeFile(path.join(localPath, '.env'), 'SECRET=1\n');

    const diffResponse = await api(`/api/v1/workspaces/${id}/diff`);
    const diff = (await diffResponse.json()) as { snapshot_id: string | null };
    expect(diff.snapshot_id).not.toBeNull();

    const protectedResponse = await api(`/api/v1/workspaces/${id}/revert`, {
      method: 'POST',
      body: JSON.stringify({ snapshot_id: diff.snapshot_id, paths: ['.env'] }),
    });
    expect(protectedResponse.status).toBe(403);
    await expect(protectedResponse.json()).resolves.toMatchObject({
      error: { code: 'SANDBOX_VIOLATION' },
    });

    // A change after the snapshot makes it stale.
    await fs.writeFile(path.join(localPath, 'README.md'), 'changed twice\n');
    const staleResponse = await api(`/api/v1/workspaces/${id}/revert`, {
      method: 'POST',
      body: JSON.stringify({ snapshot_id: diff.snapshot_id }),
    });
    expect(staleResponse.status).toBe(409);
    await expect(staleResponse.json()).resolves.toMatchObject({
      error: { code: 'CONFLICT' },
    });
    expect(await fs.readFile(path.join(localPath, 'README.md'), 'utf8')).toBe('changed twice\n');

    const missingBodyResponse = await api(`/api/v1/workspaces/${id}/revert`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    expect(missingBodyResponse.status).toBe(400);
    await expect(missingBodyResponse.json()).resolves.toMatchObject({
      error: { code: 'VALIDATION_ERROR' },
    });

    // Clean workspace has no snapshot to bind to.
    const clean = await createRevertWorkspace('g7-revert-clean');
    const cleanDiffResponse = await api(`/api/v1/workspaces/${clean.id}/diff`);
    const cleanDiff = (await cleanDiffResponse.json()) as { snapshot_id: string | null };
    expect(cleanDiff.snapshot_id).toBeNull();
    const cleanRevert = await api(`/api/v1/workspaces/${clean.id}/revert`, {
      method: 'POST',
      body: JSON.stringify({ snapshot_id: 'any-snapshot' }),
    });
    expect(cleanRevert.status).toBe(409);
    await expect(cleanRevert.json()).resolves.toMatchObject({ error: { code: 'CONFLICT' } });
  });
});

describe('C2 isolated runner delegation', () => {
  it('routes run_command through RUNNER_URL with Bearer auth and cwd_relative', async () => {
    const { config } = await import('../config.js');
    const originalUrl = config.runnerUrl;
    const originalSecret = config.runnerSharedSecret;
    const secret = 'e2e-runner-secret-'.padEnd(64, 'x');
    const requests: Array<{
      authorization: string | null;
      body: Record<string, unknown>;
    }> = [];

    const mockRunner = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        requests.push({
          authorization: req.headers.authorization ?? null,
          body: JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>,
        });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, output: 'from runner', exitCode: 0 }));
      });
    });
    await new Promise<void>((resolve) => mockRunner.listen(0, '127.0.0.1', resolve));
    const { port } = mockRunner.address() as AddressInfo;
    config.runnerUrl = `http://127.0.0.1:${port}`;
    config.runnerSharedSecret = secret;

    try {
      script = [
        {
          kind: 'tool',
          name: 'run_command',
          args: { command: 'echo delegated', cwd: '.' },
          prompt: 10,
          completion: 2,
        },
        { kind: 'text', text: 'Runner replied.', prompt: 10, completion: 2 },
      ];
      callCount = 0;
      const sessionId = await createSession();
      const response = await api('/api/v1/chat', {
        method: 'POST',
        headers: { 'x-forwarded-for': '10.12.0.4' },
        body: chatBody(sessionId, 'Run through the isolated runner'),
      });

      expect(response.status).toBe(200);
      const stream = await readStream(response);
      expect(stream).toContain('Runner replied.');

      const tools = toolRows(sessionId);
      expect(tools).toHaveLength(1);
      expect(tools[0]?.status).toBe('success');
      expect(String(tools[0]?.output_preview)).toContain('from runner');

      expect(requests).toHaveLength(1);
      expect(requests[0]?.authorization).toBe(`Bearer ${secret}`);
      expect(requests[0]?.body).toMatchObject({
        workspace_slug: SLUG,
        cwd_relative: '.',
        command: 'echo delegated',
        timeout_ms: config.runCommandTimeoutMs,
      });
    } finally {
      config.runnerUrl = originalUrl;
      config.runnerSharedSecret = originalSecret;
      await new Promise<void>((resolve) => mockRunner.close(() => resolve()));
    }
  });
});
