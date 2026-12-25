import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { TOOL_LIMITS } from '@mothership/shared';
import { runTool } from '../index.js';
import { execFileSync } from 'node:child_process';
import { config } from '../../../config.js';
import { executeRunCommand } from '../run-command.js';
import type { SandboxContext } from '../sandbox.js';

/**
 * The six tools' caps, truncation notices and refusal behaviour
 * (docs/FEATURES.md Feature 4 acceptance criteria).
 */
let tempRoot: string;
let workspaceRoot: string;
let originalWorkspacesDir: string;

function ctx(overrides: Partial<SandboxContext> = {}): SandboxContext {
  return { workspaceRoot, workspaceSlug: 'alpha', mode: 'workspace_jail', ...overrides };
}

beforeAll(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'mothership-tools-'));
  originalWorkspacesDir = config.workspacesDir;
  config.workspacesDir = path.join(tempRoot, 'workspaces');
  workspaceRoot = path.join(config.workspacesDir, 'alpha');

  await fs.mkdir(path.join(workspaceRoot, 'src'), { recursive: true });
  await fs.mkdir(path.join(workspaceRoot, '.git'), { recursive: true });
  await fs.mkdir(path.join(workspaceRoot, 'node_modules', 'dep'), { recursive: true });

  await fs.writeFile(path.join(workspaceRoot, 'src', 'index.ts'), 'export const answer = 42;\n');
  await fs.writeFile(path.join(workspaceRoot, '.env'), 'SECRET=1\nLEAKED_TOKEN=abc123\n');
  await fs.writeFile(path.join(workspaceRoot, '.env.example'), 'SECRET=\n');
  await fs.writeFile(path.join(workspaceRoot, '.git', 'config'), '[core]\n');
  await fs.writeFile(path.join(workspaceRoot, 'node_modules', 'dep', 'index.js'), 'x\n');

  // 600 lines: exceeds the 500-line read cap.
  await fs.writeFile(
    path.join(workspaceRoot, 'long.txt'),
    Array.from({ length: 600 }, (_, index) => `line ${index + 1}`).join('\n'),
  );

  // Many matches for the search cap.
  await fs.writeFile(
    path.join(workspaceRoot, 'matches.txt'),
    Array.from({ length: 120 }, (_, index) => `needle ${index + 1}`).join('\n'),
  );
});

afterAll(async () => {
  config.workspacesDir = originalWorkspacesDir;
  await fs.rm(tempRoot, { recursive: true, force: true });
});

describe('list_files', () => {
  it('lists files and directories', async () => {
    const result = await runTool('list_files', ctx(), {});
    expect(result.ok).toBe(true);
    expect(result.output).toContain('src/');
    expect(result.output).toContain('src/index.ts');
  });

  it('ignores .git and node_modules', async () => {
    const result = await runTool('list_files', ctx(), {});
    expect(result.output).not.toContain('.git');
    expect(result.output).not.toContain('node_modules');
  });

  it('rejects unknown arguments', async () => {
    const result = await runTool('list_files', ctx(), { path: '.', bogus: true });
    expect(result.ok).toBe(false);
  });

  it('rejects a maxDepth above the cap', async () => {
    const result = await runTool('list_files', ctx(), { maxDepth: 99 });
    expect(result.ok).toBe(false);
  });
});

describe('read_file', () => {
  it('reads a small file', async () => {
    const result = await runTool('read_file', ctx(), { path: 'src/index.ts' });
    expect(result.ok).toBe(true);
    expect(result.output).toContain('export const answer = 42;');
    expect(result.truncated).toBeUndefined();
  });

  it('stops at 500 lines and says so', async () => {
    const result = await runTool('read_file', ctx(), { path: 'long.txt' });
    expect(result.ok).toBe(true);
    expect(result.truncated).toBe(true);
    expect(result.output).toContain('truncated');
    expect(result.output.split('\n').length).toBeLessThanOrEqual(
      TOOL_LIMITS.READ_FILE_MAX_LINES + 1,
    );
  });

  it('honours an explicit line range', async () => {
    const result = await runTool('read_file', ctx(), {
      path: 'long.txt',
      startLine: 10,
      endLine: 12,
    });
    expect(result.output).toBe('line 10\nline 11\nline 12');
  });

  it('rejects an inverted range', async () => {
    const result = await runTool('read_file', ctx(), {
      path: 'long.txt',
      startLine: 10,
      endLine: 5,
    });
    expect(result.ok).toBe(false);
  });

  it('reports a missing file without throwing', async () => {
    const result = await runTool('read_file', ctx(), { path: 'nope.txt' });
    expect(result.ok).toBe(false);
    expect(result.output).toContain('not found');
  });

  it('refuses traversal', async () => {
    const result = await runTool('read_file', ctx(), { path: '../../../etc/passwd' });
    expect(result.ok).toBe(false);
    expect(result.blocked).toBe('sandbox_violation');
  });
});

describe('write_file', () => {
  it('creates a file inside the jail', async () => {
    const result = await runTool('write_file', ctx(), {
      path: 'src/created.ts',
      content: 'export const created = true;\n',
    });
    expect(result.ok).toBe(true);

    const written = await fs.readFile(path.join(workspaceRoot, 'src', 'created.ts'), 'utf8');
    expect(written).toContain('created = true');
  });

  it('refuses to write .env', async () => {
    const result = await runTool('write_file', ctx(), { path: '.env', content: 'SECRET=2\n' });
    expect(result.ok).toBe(false);
    expect(result.blocked).toBe('sandbox_violation');

    const original = await fs.readFile(path.join(workspaceRoot, '.env'), 'utf8');
    expect(original).toContain('SECRET=1');
  });

  it('refuses to write into .git', async () => {
    const result = await runTool('write_file', ctx(), {
      path: '.git/config',
      content: 'hacked\n',
    });
    expect(result.ok).toBe(false);
    expect(result.blocked).toBe('sandbox_violation');
  });

  it('refuses a write outside the jail', async () => {
    const result = await runTool('write_file', ctx(), {
      path: '../../outside.txt',
      content: 'nope\n',
    });
    expect(result.ok).toBe(false);
    expect(result.blocked).toBe('sandbox_violation');
  });

  it('is refused entirely in read_only mode', async () => {
    const result = await runTool('write_file', ctx({ mode: 'read_only' }), {
      path: 'src/blocked.ts',
      content: 'x\n',
    });
    expect(result.ok).toBe(false);
    expect(result.blocked).toBe('sandbox_violation');
  });
});

describe('search_code — protected paths (F1)', () => {
  it('does not return .env contents', async () => {
    // read_file refuses .env; a search that returns it defeats that control and
    // puts the secret in the model context and the tool_calls preview.
    const result = await runTool('search_code', ctx(), { query: 'LEAKED_TOKEN' });

    expect(result.output).not.toContain('abc123');
    expect(result.output).not.toContain('.env:');
  });

  it('still searches .env.example', async () => {
    const result = await runTool('search_code', ctx(), { query: 'SECRET=' });

    expect(result.output).toContain('.env.example');
  });
});

describe('search_code', () => {
  it('finds matches', async () => {
    const result = await runTool('search_code', ctx(), { query: 'answer = 42' });
    expect(result.ok).toBe(true);
    expect(result.output).toContain('src/index.ts');
  });

  it('caps results at 50 matches', async () => {
    const result = await runTool('search_code', ctx(), { query: 'needle' });
    expect(result.ok).toBe(true);
    expect(result.truncated).toBe(true);
    expect(
      result.output.split('\n').filter((line) => line.trim().length > 0).length,
    ).toBeLessThanOrEqual(TOOL_LIMITS.SEARCH_CODE_MAX_MATCHES);
  });

  it('reports no matches cleanly', async () => {
    const result = await runTool('search_code', ctx(), { query: 'zzz-no-such-token-zzz' });
    expect(result.ok).toBe(true);
    expect(result.output).toContain('No matches');
  });
});

/**
 * A runtime-generated token, embedded as the shell's `$0`, so `pgrep` matches
 * only the spawned process — never the test runner's own command line.
 */
function marker(): string {
  return `mthr${Date.now().toString(36)}${Math.random().toString(16).slice(2, 8)}`;
}

function processCount(token: string): number {
  try {
    const out = execFileSync('pgrep', ['-f', token], { encoding: 'utf8' }).trim();
    return out.length === 0 ? 0 : out.split('\n').length;
  } catch {
    return 0;
  }
}

describe('read_file — protected paths (B3)', () => {
  it('refuses to read .env, so the prompt rule is true', async () => {
    const result = await runTool('read_file', ctx(), { path: '.env' });

    expect(result.ok).toBe(false);
    expect(result.output).toContain('Blocked read of protected path');
  });

  it('reads .env.example, which carries no credentials', async () => {
    const result = await runTool('read_file', ctx(), { path: '.env.example' });

    expect(result.ok).toBe(true);
    expect(result.output).toContain('SECRET=');
  });
});

describe('deployment shell policy (D2.1)', () => {
  it('blocks run_command without spawning a process', async () => {
    const original = config.runCommandEnabled;
    config.runCommandEnabled = false;

    const marker = path.join(workspaceRoot, 'd21-should-not-exist.txt');

    try {
      const result = await runTool('run_command', ctx(), { command: `touch ${marker}` });

      expect(result.ok).toBe(false);
      expect(result.blocked).toBe('sandbox_violation');
      expect(result.output).toContain('disabled on this deployment');

      // Nothing ran: the side effect never happened.
      await expect(fs.stat(marker)).rejects.toThrow();
    } finally {
      config.runCommandEnabled = original;
    }
  });

  it('keeps the file tools working while the shell is disabled', async () => {
    const original = config.runCommandEnabled;
    config.runCommandEnabled = false;

    try {
      const result = await runTool('list_files', ctx(), {});
      expect(result.ok).toBe(true);
      expect(result.output).toContain('src/index.ts');
    } finally {
      config.runCommandEnabled = original;
    }
  });

  it('does not block other tools when the shell is enabled', async () => {
    const result = await runTool('read_file', ctx(), { path: 'src/index.ts' });
    expect(result.ok).toBe(true);
  });
});

describe('run_command', () => {
  it('runs a benign command and returns its output', async () => {
    const result = await runTool('run_command', ctx(), { command: 'echo hello' });
    expect(result.ok).toBe(true);
    expect(result.output).toContain('hello');
    expect(result.exitCode).toBe(0);
  });

  it('reports a non-zero exit without throwing', async () => {
    const result = await runTool('run_command', ctx(), { command: 'exit 3' });
    expect(result.ok).toBe(false);
    expect(result.exitCode).toBe(3);
  });

  it('blocks a destructive command', async () => {
    const result = await runTool('run_command', ctx(), { command: 'sudo rm -rf /' });
    expect(result.ok).toBe(false);
    expect(result.blocked).toBe('sandbox_violation');
  });

  it('blocks a shell write to a protected path', async () => {
    const result = await runTool('run_command', ctx(), { command: 'echo x > .env' });
    expect(result.ok).toBe(false);
    expect(result.blocked).toBe('sandbox_violation');
  });

  it('caps combined stdout and stderr at 20 KB', async () => {
    const result = await runTool('run_command', ctx(), {
      command: 'yes 0123456789 | head -n 5000',
    });
    expect(result.truncated).toBe(true);
    expect(Buffer.byteLength(result.output, 'utf8')).toBeLessThanOrEqual(
      TOOL_LIMITS.RUN_COMMAND_MAX_OUTPUT_BYTES + 64,
    );
  });

  it('is refused when it targets the data directory', async () => {
    // B3: checkCommand now receives the sandbox context, so the guard knows which
    // paths are off limits. Without the ctx argument this was allowed.
    const result = await runTool('run_command', ctx(), {
      command: `rm -rf "${config.dataDir}"`,
    });

    expect(result.ok).toBe(false);
    expect(result.blocked).toBe('sandbox_violation');
    expect(result.output).toContain('data directory');
  });

  it('is refused in read_only mode', async () => {
    const result = await runTool('run_command', ctx({ mode: 'read_only' }), { command: 'ls' });
    expect(result.ok).toBe(false);
    expect(result.blocked).toBe('sandbox_violation');
  });

  it('never leaks server secrets or config into the shell', async () => {
    // A1: the shell runs as the server user and can read mothership.db, so an
    // exposed encryption key or JWT secret is a full compromise.
    process.env.MOTHERSHIP_ENCRYPTION_KEY = 'ab'.repeat(32);
    process.env.MOTHERSHIP_JWT_SECRET = 'cd'.repeat(32);
    process.env.MOTHERSHIP_ADMIN_PASSWORD = 'leaked-admin-password';
    process.env.NODE_ENV = 'production';
    process.env.PORT = '3000';

    const result = await runTool('run_command', ctx(), { command: 'env' });

    expect(result.ok).toBe(true);
    expect(result.output).not.toMatch(/MOTHERSHIP_/);
    expect(result.output).not.toMatch(/^NODE_ENV=/m);
    expect(result.output).not.toMatch(/^PORT=/m);
    // The shell still needs to work.
    expect(result.output).toMatch(/^PATH=/m);
  });

  it('rejects an empty command', async () => {
    const result = await runTool('run_command', ctx(), { command: '   ' });
    expect(result.ok).toBe(false);
  });

  it('kills the whole process tree on timeout, not just the shell', async () => {
    // A5: `sh` was killed but its child survived.
    const token = marker();
    const result = await executeRunCommand(
      ctx(),
      { command: `sh -c 'sleep 31337' ${token}` },
      { timeoutMs: 400 },
    );

    expect(result.ok).toBe(false);
    expect(result.output).toContain('timed out');
    expect(processCount(token)).toBe(0);
  });

  it('aborts a running command when the operator stops the run', async () => {
    const controller = new AbortController();
    const token = marker();
    setTimeout(() => controller.abort(), 150);

    const result = await executeRunCommand(
      ctx({ abortSignal: controller.signal }),
      { command: `sh -c 'sleep 31337' ${token}` },
      { timeoutMs: 30_000 },
    );

    expect(result.ok).toBe(false);
    expect(result.output).toContain('Aborted by operator');
    expect(processCount(token)).toBe(0);
  });

  it('uses the operator-configured timeout by default', async () => {
    // B2: without the wiring, raising RUN_COMMAND_TIMEOUT_SECONDS changed nothing
    // because the tool read the fixed TOOL_LIMITS constant.
    const original = config.runCommandTimeoutMs;
    config.runCommandTimeoutMs = 300;

    try {
      const result = await executeRunCommand(ctx(), { command: 'sleep 2' });

      expect(result.ok).toBe(false);
      expect(result.output).toContain('timed out');
    } finally {
      config.runCommandTimeoutMs = original;
    }
  });

  it('removes its abort listener after a local command exits', async () => {
    const controller = new AbortController();
    const removeSpy = vi.spyOn(controller.signal, 'removeEventListener');

    const result = await executeRunCommand(
      ctx({ abortSignal: controller.signal }),
      { command: 'echo clean' },
      { timeoutMs: 5_000 },
    );

    expect(result.ok).toBe(true);
    expect(removeSpy).toHaveBeenCalledWith('abort', expect.any(Function));
  });

  it('kills a command that exceeds the timeout', async () => {
    // The production timeout is 60s; the seam shortens it so the kill path is
    // covered without making the suite wait a minute.
    const result = await executeRunCommand(ctx(), { command: 'sleep 5' }, { timeoutMs: 150 });
    expect(result.ok).toBe(false);
    expect(result.output).toContain('timed out');
  });
});

describe('git_diff', () => {
  it('reports a clean tree before any change', async () => {
    await runTool('run_command', ctx(), {
      command:
        'git init -q . && git add -A && git -c user.email=a@b -c user.name=a commit -qm init',
    });
    const result = await runTool('git_diff', ctx(), {});
    expect(result.ok).toBe(true);
    expect(result.output).toContain('clean');
  });

  it('shows a change after writing a file', async () => {
    await runTool('write_file', ctx(), {
      path: 'src/index.ts',
      content: 'export const answer = 43;\n',
    });
    const result = await runTool('git_diff', ctx(), {});
    expect(result.ok).toBe(true);
    expect(result.output).toContain('-export const answer = 42;');
    expect(result.output).toContain('+export const answer = 43;');
  });

  it('rejects unknown arguments', async () => {
    const result = await runTool('git_diff', ctx(), { staged: true, extra: 1 });
    expect(result.ok).toBe(false);
  });
});

describe('unknown tool', () => {
  it('is rejected by the permission gate rather than executed', async () => {
    // @ts-expect-error deliberately invalid tool name for the guard test
    const result = await runTool('drop_database', ctx(), {});
    expect(result.ok).toBe(false);
  });
});

describe('C2 run_command runner proxy', () => {
  it('delegates to RUNNER_URL with Bearer auth, cwd_relative and timeout', async () => {
    const originalUrl = config.runnerUrl;
    const originalSecret = config.runnerSharedSecret;
    const secret = 'r'.repeat(64);
    config.runnerUrl = 'http://runner.test:3001/';
    config.runnerSharedSecret = secret;

    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ ok: true, output: 'runner hi', exitCode: 0 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    );
    vi.stubGlobal('fetch', fetchMock);

    try {
      const result = await executeRunCommand(ctx({ workspaceSlug: 'alpha' }), {
        command: 'echo hi',
        cwd: 'src',
      });

      expect(result).toEqual({ ok: true, output: 'runner hi', exitCode: 0 });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
      expect(url).toBe('http://runner.test:3001/exec');
      expect(init.method).toBe('POST');
      expect(new Headers(init.headers).get('authorization')).toBe(`Bearer ${secret}`);
      expect(JSON.parse(String(init.body))).toMatchObject({
        workspace_slug: 'alpha',
        cwd_relative: 'src',
        command: 'echo hi',
        timeout_ms: config.runCommandTimeoutMs,
      });
      expect(init.signal).toBeInstanceOf(AbortSignal);
    } finally {
      config.runnerUrl = originalUrl;
      config.runnerSharedSecret = originalSecret;
      vi.unstubAllGlobals();
    }
  });

  it('propagates operator abort to the runner request', async () => {
    const originalUrl = config.runnerUrl;
    const originalSecret = config.runnerSharedSecret;
    config.runnerUrl = 'http://runner.test:3001';
    config.runnerSharedSecret = 'r'.repeat(64);

    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: string, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener(
              'abort',
              () => reject(new DOMException('Aborted', 'AbortError')),
              { once: true },
            );
          }),
      ),
    );

    const controller = new AbortController();
    try {
      const pending = executeRunCommand(ctx({ abortSignal: controller.signal }), {
        command: 'sleep 5',
      });
      setTimeout(() => controller.abort(), 50);
      const result = await pending;
      expect(result).toEqual({ ok: false, output: 'Aborted by operator' });
    } finally {
      config.runnerUrl = originalUrl;
      config.runnerSharedSecret = originalSecret;
      vi.unstubAllGlobals();
    }
  });

  it('returns structured failures when the runner is unreachable or rejects', async () => {
    const originalUrl = config.runnerUrl;
    const originalSecret = config.runnerSharedSecret;
    config.runnerUrl = 'http://runner.test:3001';
    config.runnerSharedSecret = 'r'.repeat(64);

    try {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response('down', { status: 502 })),
      );
      const statusFailure = await executeRunCommand(ctx(), { command: 'echo hi' });
      expect(statusFailure).toEqual({
        ok: false,
        output: 'Runner request failed with status 502',
      });

      vi.stubGlobal(
        'fetch',
        vi.fn(async () => {
          throw new Error('connect ECONNREFUSED');
        }),
      );
      const networkFailure = await executeRunCommand(ctx(), { command: 'echo hi' });
      expect(networkFailure.ok).toBe(false);
      expect(networkFailure.output).toContain('Runner request failed');
    } finally {
      config.runnerUrl = originalUrl;
      config.runnerSharedSecret = originalSecret;
      vi.unstubAllGlobals();
    }
  });
});
