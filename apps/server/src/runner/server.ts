import { spawn } from 'node:child_process';
import { timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import { z } from 'zod';
import {
  ApiError,
  formatZodIssuePath,
  TOOL_LIMITS,
  workspaceSlugSchema,
  type ToolResult,
} from '@mothership/shared';
import {
  assertInsideRoot,
  assertNotProtected,
  checkCommand,
  resolveSandboxPath,
} from '../agent/tools/sandbox-core.js';
import { shellEnv } from '../shell-env.js';

/**
 * Phase C2 — isolated command runner micro-service.
 *
 * This module is bundled separately (`dist/runner.js`) and imports no config,
 * database, provider or secret material. It reads only the runner env in
 * `index.ts`, accepts one authenticated `/exec` request shape, enforces the
 * workspace path-jail and command denylist again, and executes inside a
 * throwaway child process group.
 */
export type RunnerSandbox = 'off' | 'bwrap';

export interface RunnerConfig {
  port: number;
  sharedSecret: string | null;
  workspacesDir: string;
  sandbox: RunnerSandbox;
}

export interface RunnerOptions {
  sharedSecret: string | null;
  workspacesDir: string;
  sandbox: RunnerSandbox;
  /** Test seam: defaults to the safe allowlist used by the server. */
  childEnv?: () => NodeJS.ProcessEnv;
}

export function parseRunnerConfig(source: NodeJS.ProcessEnv = process.env): RunnerConfig {
  const portRaw = source.RUNNER_PORT?.trim() || '3001';
  const port = Number.parseInt(portRaw, 10);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('RUNNER_PORT must be an integer between 1 and 65535');
  }

  const sharedSecret = source.RUNNER_SHARED_SECRET?.trim() || null;
  const workspacesDir = path.resolve(source.WORKSPACES_DIR?.trim() || '/workspaces');
  const sandboxRaw = (source.RUNNER_SANDBOX?.trim() || 'off').toLowerCase();
  if (sandboxRaw !== 'off' && sandboxRaw !== 'bwrap') {
    throw new Error('RUNNER_SANDBOX must be "off" or "bwrap"');
  }

  return {
    port,
    sharedSecret,
    workspacesDir,
    sandbox: sandboxRaw,
  };
}

const runnerExecSchema = z
  .object({
    workspace_slug: workspaceSlugSchema,
    cwd_relative: z.string().default('.'),
    command: z.string().min(1),
    timeout_ms: z.number().int().min(1).max(TOOL_LIMITS.RUN_COMMAND_MAX_TIMEOUT_MS),
  })
  .strict();

type RunnerExecRequest = z.infer<typeof runnerExecSchema>;

function sendJson(response: http.ServerResponse, status: number, body: unknown): void {
  if (response.writableEnded) return;
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(body));
}

function sendToolResult(response: http.ServerResponse, result: ToolResult): void {
  sendJson(response, 200, result);
}

function bearerMatches(header: string | string[] | undefined, secret: string | null): boolean {
  if (!secret || typeof header !== 'string') return false;
  const prefix = 'Bearer ';
  if (!header.startsWith(prefix)) return false;

  const provided = Buffer.from(header.slice(prefix.length), 'utf8');
  const expected = Buffer.from(secret, 'utf8');
  if (provided.length !== expected.length) return false;

  return timingSafeEqual(provided, expected);
}

async function readJsonBody(request: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;

  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > 1024 * 1024) {
      throw new ApiError('VALIDATION_ERROR', 'Runner request body is too large');
    }
    chunks.push(buffer);
  }

  const raw = Buffer.concat(chunks).toString('utf8');
  if (raw.trim().length === 0) return null;

  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new ApiError('VALIDATION_ERROR', 'Runner request body must be valid JSON');
  }
}

function killProcessTree(child: ReturnType<typeof spawn>): void {
  if (!child.pid) return;
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    child.kill('SIGKILL');
  }
}

function spawnCommand(input: {
  sandbox: RunnerSandbox;
  workspaceRoot: string;
  workspacesRoot: string;
  cwd: string;
  command: string;
  env: NodeJS.ProcessEnv;
}): { file: string; args: string[]; cwd: string } {
  if (input.sandbox === 'off') {
    return { file: 'sh', args: ['-c', input.command], cwd: input.cwd };
  }

  const args = [
    '--ro-bind',
    '/',
    '/',
    '--dev',
    '/dev',
    '--proc',
    '/proc',
    '--tmpfs',
    '/tmp',
    // Hide the application directory (including any empty /app/data mountpoint)
    // and sibling workspaces; only the active workspace is rebound writable.
    '--tmpfs',
    '/app',
    '--tmpfs',
    input.workspacesRoot,
    '--dir',
    input.workspaceRoot,
    '--bind',
    input.workspaceRoot,
    input.workspaceRoot,
  ];

  if (fs.existsSync('/cache')) args.push('--bind', '/cache', '/cache');

  args.push('--chdir', input.cwd, '--', 'sh', '-c', input.command);
  return { file: 'bwrap', args, cwd: input.workspaceRoot };
}

async function executeRunnerCommand(
  parsed: RunnerExecRequest,
  options: RunnerOptions,
  request: http.IncomingMessage,
  response: http.ServerResponse,
): Promise<ToolResult> {
  const workspacesRoot = path.resolve(options.workspacesDir);
  const workspaceRoot = path.join(workspacesRoot, parsed.workspace_slug);

  try {
    assertInsideRoot(workspaceRoot, workspacesRoot);
  } catch (error) {
    return {
      ok: false,
      output: error instanceof Error ? error.message : 'Workspace escapes the runner root',
      blocked: 'sandbox_violation',
    };
  }

  const workspaceStats = await fs.promises.stat(workspaceRoot).catch(() => null);
  if (!workspaceStats || !workspaceStats.isDirectory()) {
    return {
      ok: false,
      output: `Workspace ${parsed.workspace_slug} is not available inside the runner`,
      blocked: 'sandbox_violation',
    };
  }

  let cwd: string;
  try {
    cwd = await resolveSandboxPath({ workspaceRoot, mode: 'workspace_jail' }, parsed.cwd_relative);
    assertNotProtected(workspaceRoot, cwd);
  } catch (error) {
    return {
      ok: false,
      output: error instanceof Error ? error.message : 'Working directory is outside the workspace',
      blocked: 'sandbox_violation',
    };
  }

  const cwdStats = await fs.promises.stat(cwd).catch(() => null);
  if (!cwdStats || !cwdStats.isDirectory()) {
    return {
      ok: false,
      output: 'Working directory does not exist inside the workspace',
      blocked: 'sandbox_violation',
    };
  }

  const check = checkCommand(
    parsed.command,
    { workspaceRoot, mode: 'workspace_jail' },
    { workspacesDir: workspacesRoot },
  );
  if (!check.ok) {
    return {
      ok: false,
      output: check.reason ?? 'Command blocked',
      blocked: 'sandbox_violation',
    };
  }

  const env = (options.childEnv ?? shellEnv)();
  const spawnSpec = spawnCommand({
    sandbox: options.sandbox,
    workspaceRoot,
    workspacesRoot,
    cwd,
    command: parsed.command,
    env,
  });

  return new Promise<ToolResult>((resolve) => {
    const child = spawn(spawnSpec.file, spawnSpec.args, {
      cwd: spawnSpec.cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });

    let output = '';
    let truncated = false;
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const onRequestClose = (): void => {
      if (settled || response.writableEnded) return;
      // IncomingMessage emits close after the request body completes too; only a
      // destroyed socket is a real client abort.
      if (request.socket.destroyed) {
        killProcessTree(child);
        finish({ ok: false, output: 'Aborted by operator' });
      }
    };

    const onResponseClose = (): void => {
      if (settled || response.writableEnded) return;
      killProcessTree(child);
      finish({ ok: false, output: 'Aborted by operator' });
    };

    const cleanup = (): void => {
      if (timer) clearTimeout(timer);
      timer = null;
      request.off('close', onRequestClose);
      response.off('close', onResponseClose);
    };

    const finish = (result: ToolResult): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    const append = (chunk: Buffer): void => {
      if (truncated) return;
      const text = chunk.toString('utf8');
      const remaining =
        TOOL_LIMITS.RUN_COMMAND_MAX_OUTPUT_BYTES - Buffer.byteLength(output, 'utf8');

      if (Buffer.byteLength(text, 'utf8') > remaining) {
        output += Buffer.from(text, 'utf8').subarray(0, Math.max(0, remaining)).toString('utf8');
        truncated = true;
        return;
      }

      output += text;
    };

    child.stdout?.on('data', append);
    child.stderr?.on('data', append);

    timer = setTimeout(() => {
      if (settled) return;
      killProcessTree(child);
      finish({
        ok: false,
        output:
          `Command timed out after ${Math.round(parsed.timeout_ms / 1000)}s\n${output}`.trim(),
        truncated,
      });
    }, parsed.timeout_ms);

    child.on('error', (error) => {
      finish({ ok: false, output: `Failed to start command: ${error.message}` });
    });

    request.on('close', onRequestClose);
    response.on('close', onResponseClose);

    child.on('close', (code) => {
      if (settled) return;
      const exitCode = code ?? -1;
      const body = output.trim().length > 0 ? output.trimEnd() : '(no output)';
      finish({
        ok: exitCode === 0,
        output: truncated ? `${body}\n[output truncated at 20 KB]` : body,
        exitCode,
        ...(truncated ? { truncated: true } : {}),
      });
    });
  });
}

export function createRunnerHandler(
  options: RunnerOptions,
): (request: http.IncomingMessage, response: http.ServerResponse) => void {
  return (request, response) => {
    void (async () => {
      try {
        const pathname = new URL(request.url ?? '/', 'http://runner.local').pathname;

        if (request.method === 'GET' && pathname === '/health') {
          sendJson(response, 200, { status: 'ok', sandbox: options.sandbox });
          return;
        }

        if (pathname !== '/exec' || request.method !== 'POST') {
          sendJson(response, 404, { error: 'Not found' });
          return;
        }

        if (!options.sharedSecret) {
          sendJson(response, 503, { error: 'Runner shared secret is not configured' });
          return;
        }

        if (!bearerMatches(request.headers.authorization, options.sharedSecret)) {
          sendJson(response, 401, { error: 'Unauthorized' });
          return;
        }

        let raw: unknown;
        try {
          raw = await readJsonBody(request);
        } catch (error) {
          sendJson(response, 400, {
            error: error instanceof Error ? error.message : 'Invalid request body',
          });
          return;
        }

        const parsed = runnerExecSchema.safeParse(raw);
        if (!parsed.success) {
          sendJson(response, 400, {
            error: 'Invalid runner request',
            issues: parsed.error.issues.map((issue) => ({
              path: formatZodIssuePath(issue.path),
              message: issue.message,
            })),
          });
          return;
        }

        const result = await executeRunnerCommand(parsed.data, options, request, response);
        sendToolResult(response, result);
      } catch (error) {
        sendJson(response, 500, {
          error: error instanceof Error ? error.message : 'Runner request failed',
        });
      }
    })();
  };
}
