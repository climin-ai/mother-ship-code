import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRunnerHandler, parseRunnerConfig, type RunnerOptions } from '../server.js';

const SECRET = 'c2'.repeat(32);

let tempRoot: string;
let workspacesDir: string;
let server: http.Server;
let baseUrl = '';

async function startRunner(
  options: Omit<RunnerOptions, 'workspacesDir'> & { workspacesDir?: string },
): Promise<{ server: http.Server; baseUrl: string }> {
  const runner = http.createServer(
    createRunnerHandler({
      sharedSecret: options.sharedSecret,
      workspacesDir: options.workspacesDir ?? workspacesDir,
      sandbox: options.sandbox,
    }),
  );
  await new Promise<void>((resolve) => runner.listen(0, '127.0.0.1', resolve));
  const { port } = runner.address() as AddressInfo;
  return { server: runner, baseUrl: `http://127.0.0.1:${port}` };
}

async function exec(
  body: unknown,
  options: { authorization?: string; signal?: AbortSignal; base?: string } = {},
): Promise<{ status: number; body: Record<string, unknown> }> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (options.authorization !== undefined) headers.authorization = options.authorization;
  const response = await fetch(`${options.base ?? baseUrl}/exec`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: options.signal,
  });
  const text = await response.text();
  let parsed: Record<string, unknown> = {};
  try {
    parsed = JSON.parse(text) as Record<string, unknown>;
  } catch {
    parsed = { raw: text };
  }
  return { status: response.status, body: parsed };
}

function validBody(overrides: Record<string, unknown> = {}) {
  return {
    workspace_slug: 'alpha',
    cwd_relative: '.',
    command: 'echo hi',
    timeout_ms: 5_000,
    ...overrides,
  };
}

function processExists(token: string): boolean {
  try {
    execFileSync('pgrep', ['-f', token], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

beforeAll(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'mothership-c2-runner-'));
  workspacesDir = path.join(tempRoot, 'workspaces');
  const alpha = path.join(workspacesDir, 'alpha');
  await fs.mkdir(path.join(alpha, 'sub'), { recursive: true });
  await fs.mkdir(path.join(alpha, '.git'), { recursive: true });
  await fs.mkdir(path.join(workspacesDir, 'sibling'), { recursive: true });
  await fs.writeFile(path.join(alpha, 'hello.txt'), 'alpha\n');
  await fs.writeFile(path.join(workspacesDir, 'sibling', 'secret.txt'), 'sibling\n');

  const started = await startRunner({ sharedSecret: SECRET, sandbox: 'off' });
  server = started.server;
  baseUrl = started.baseUrl;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await fs.rm(tempRoot, { recursive: true, force: true });
});

describe('C2 runner health and auth', () => {
  it('reports health and sandbox mode without auth', async () => {
    const response = await fetch(`${baseUrl}/health`);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ status: 'ok', sandbox: 'off' });
  });

  it('rejects missing and wrong Bearer secrets with 401', async () => {
    const missing = await exec(validBody());
    expect(missing.status).toBe(401);

    const wrong = await exec(validBody(), { authorization: `Bearer ${'zz'.repeat(32)}` });
    expect(wrong.status).toBe(401);
  });

  it('refuses /exec when the shared secret was not provisioned', async () => {
    const unconfigured = await startRunner({ sharedSecret: null, sandbox: 'off' });
    try {
      const response = await exec(validBody(), {
        authorization: `Bearer ${SECRET}`,
        base: unconfigured.baseUrl,
      });
      expect(response.status).toBe(503);
    } finally {
      await new Promise<void>((resolve) => unconfigured.server.close(() => resolve()));
    }
  });

  it('validates the strict exec schema', async () => {
    const invalid = await exec(validBody({ workspace_slug: '../alpha' }), {
      authorization: `Bearer ${SECRET}`,
    });
    expect(invalid.status).toBe(400);

    const extra = await exec(validBody({ extra: true }), {
      authorization: `Bearer ${SECRET}`,
    });
    expect(extra.status).toBe(400);
  });
});

describe('C2 runner path-jail and denylist', () => {
  it('blocks traversal, protected cwd and sibling workspace writes', async () => {
    const traversal = await exec(validBody({ cwd_relative: '..' }), {
      authorization: `Bearer ${SECRET}`,
    });
    expect(traversal.status).toBe(200);
    expect(traversal.body).toMatchObject({ ok: false, blocked: 'sandbox_violation' });

    const gitCwd = await exec(validBody({ cwd_relative: '.git' }), {
      authorization: `Bearer ${SECRET}`,
    });
    expect(gitCwd.body).toMatchObject({ ok: false, blocked: 'sandbox_violation' });

    const siblingWrite = await exec(validBody({ command: 'echo x > ../sibling/owned.txt' }), {
      authorization: `Bearer ${SECRET}`,
    });
    expect(siblingWrite.body).toMatchObject({ ok: false, blocked: 'sandbox_violation' });
  });

  it('blocks protected path writes and denylisted commands', async () => {
    const envWrite = await exec(validBody({ command: 'echo SECRET=1 > .env' }), {
      authorization: `Bearer ${SECRET}`,
    });
    expect(envWrite.body).toMatchObject({ ok: false, blocked: 'sandbox_violation' });

    const sudo = await exec(validBody({ command: 'sudo rm -rf /' }), {
      authorization: `Bearer ${SECRET}`,
    });
    expect(sudo.body).toMatchObject({ ok: false, blocked: 'sandbox_violation' });
  });
});

describe('C2 runner execution', () => {
  it('executes an allowed command in the workspace cwd', async () => {
    const result = await exec(validBody({ cwd_relative: 'sub', command: 'pwd' }), {
      authorization: `Bearer ${SECRET}`,
    });
    expect(result.status).toBe(200);
    expect(result.body.ok).toBe(true);
    expect(result.body.exitCode).toBe(0);
    expect(String(result.body.output)).toContain(path.join(workspacesDir, 'alpha', 'sub'));
  });

  it('enforces the 20 KB output cap', async () => {
    const result = await exec(
      validBody({ command: 'node -e "process.stdout.write(\'x\'.repeat(25000))"' }),
      { authorization: `Bearer ${SECRET}` },
    );
    expect(result.body.ok).toBe(true);
    expect(result.body.truncated).toBe(true);
    expect(String(result.body.output)).toContain('[output truncated at 20 KB]');
    expect(String(result.body.output).length).toBeLessThan(25_000);
  });

  it('keeps MOTHERSHIP_*, RUNNER_* and the shared secret out of child env', async () => {
    const original = {
      MOTHERSHIP_ENCRYPTION_KEY: process.env.MOTHERSHIP_ENCRYPTION_KEY,
      MOTHERSHIP_JWT_SECRET: process.env.MOTHERSHIP_JWT_SECRET,
      MOTHERSHIP_ADMIN_PASSWORD: process.env.MOTHERSHIP_ADMIN_PASSWORD,
      RUNNER_SHARED_SECRET: process.env.RUNNER_SHARED_SECRET,
    };
    process.env.MOTHERSHIP_ENCRYPTION_KEY = 'synthetic-encryption-key';
    process.env.MOTHERSHIP_JWT_SECRET = 'synthetic-jwt-secret';
    process.env.MOTHERSHIP_ADMIN_PASSWORD = 'synthetic-admin-password';
    process.env.RUNNER_SHARED_SECRET = SECRET;

    try {
      const result = await exec(validBody({ command: 'env' }), {
        authorization: `Bearer ${SECRET}`,
      });
      const output = String(result.body.output);
      expect(output).not.toContain('MOTHERSHIP_');
      expect(output).not.toContain('RUNNER_');
      expect(output).not.toContain(SECRET);
      expect(output).toMatch(/PATH=/);
    } finally {
      for (const [key, value] of Object.entries(original)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it('kills the process tree on timeout', async () => {
    const token = `c2-timeout-${Date.now()}`;
    const result = await exec(
      validBody({ command: `sh -c 'sleep 31337' ${token}`, timeout_ms: 300 }),
      { authorization: `Bearer ${SECRET}` },
    );
    expect(result.body.ok).toBe(false);
    expect(String(result.body.output)).toContain('timed out');
    expect(processExists(token)).toBe(false);
  });

  it('kills the process tree when the client aborts', async () => {
    const token = `c2-abort-${Date.now()}`;
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 150);

    await expect(
      exec(validBody({ command: `sh -c 'sleep 31337' ${token}`, timeout_ms: 30_000 }), {
        authorization: `Bearer ${SECRET}`,
        signal: controller.signal,
      }),
    ).rejects.toThrow();

    for (let attempt = 0; attempt < 20 && processExists(token); attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(processExists(token)).toBe(false);
  });
});

describe('C2 runner config', () => {
  it('parses only runner env vars and defaults safely', () => {
    expect(parseRunnerConfig({})).toEqual({
      port: 3001,
      sharedSecret: null,
      workspacesDir: path.resolve('/workspaces'),
      sandbox: 'off',
    });
    expect(
      parseRunnerConfig({
        RUNNER_PORT: '4001',
        RUNNER_SHARED_SECRET: SECRET,
        WORKSPACES_DIR: '/workspaces',
        RUNNER_SANDBOX: 'bwrap',
      }),
    ).toMatchObject({ port: 4001, sharedSecret: SECRET, sandbox: 'bwrap' });
    expect(() => parseRunnerConfig({ RUNNER_SANDBOX: 'invalid' })).toThrow(/RUNNER_SANDBOX/);
  });
});
