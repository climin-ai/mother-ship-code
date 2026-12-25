import { spawn } from 'node:child_process';
import path from 'node:path';
import { TOOL_LIMITS, runCommandArgsSchema, type ToolResult } from '@mothership/shared';
import { config } from '../../config.js';
import { shellEnv } from '../../shell-env.js';
import { checkCommand, resolveSandboxPath, type SandboxContext } from './sandbox.js';
import { redactForLog } from '../../lib/redact.js';

/**
 * Tool 5 — `run_command`.
 *
 * Runs through `sh -c` because the model sends a command string, but the call is
 * fenced by the denylist, a hard timeout and a 20 KB combined output cap
 * (PRD.md §4). The timeout defaults to 60 s and the operator may raise it to
 * 600 s with RUN_COMMAND_TIMEOUT_SECONDS; the model cannot change it. The process
 * runs as the same non-root user as the server.
 */
export async function executeRunCommand(
  ctx: SandboxContext,
  rawArgs: unknown,
  /** Test seam only: shortens the timeout so the kill path can be exercised. */
  options: { timeoutMs?: number } = {},
): Promise<ToolResult> {
  const args = runCommandArgsSchema.parse(rawArgs);
  const timeoutMs = options.timeoutMs ?? config.runCommandTimeoutMs;

  const check = checkCommand(args.command, ctx);
  if (!check.ok) {
    return {
      ok: false,
      output: check.reason ?? 'Command blocked',
      blocked: 'sandbox_violation',
    };
  }

  const cwd = await resolveSandboxPath(ctx, args.cwd ?? '.');

  /**
   * C2: when the isolated runner is configured, the server never spawns the
   * command itself. It proxies the validated request with Bearer auth and
   * propagates Stop through the fetch signal; the runner re-checks the path-jail
   * and command denylist before spawning.
   */
  if (config.runnerUrl && config.runnerSharedSecret) {
    const workspaceSlug = ctx.workspaceSlug ?? path.basename(ctx.workspaceRoot);
    const cwdRelative = path.relative(ctx.workspaceRoot, cwd) || '.';
    const controller = new AbortController();
    const abortFromContext = (): void => controller.abort();
    const safetyTimer = setTimeout(() => controller.abort(), timeoutMs + 5_000);

    if (ctx.abortSignal) {
      if (ctx.abortSignal.aborted) {
        clearTimeout(safetyTimer);
        return { ok: false, output: 'Aborted by operator' };
      }
      ctx.abortSignal.addEventListener('abort', abortFromContext, { once: true });
    }

    try {
      const response = await fetch(`${config.runnerUrl.replace(/\/+$/, '')}/exec`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${config.runnerSharedSecret}`,
        },
        body: JSON.stringify({
          workspace_slug: workspaceSlug,
          cwd_relative: cwdRelative,
          command: args.command,
          timeout_ms: timeoutMs,
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        return {
          ok: false,
          output: `Runner request failed with status ${response.status}`,
        };
      }

      const payload = (await response.json().catch(() => null)) as Partial<ToolResult> | null;
      if (
        !payload ||
        typeof payload !== 'object' ||
        typeof payload.ok !== 'boolean' ||
        typeof payload.output !== 'string'
      ) {
        return { ok: false, output: 'Runner returned an invalid response' };
      }

      return {
        ok: payload.ok,
        output: payload.output,
        ...(typeof payload.exitCode === 'number' ? { exitCode: payload.exitCode } : {}),
        ...(payload.truncated ? { truncated: true } : {}),
        ...(payload.blocked ? { blocked: payload.blocked } : {}),
      };
    } catch (error) {
      if (ctx.abortSignal?.aborted) return { ok: false, output: 'Aborted by operator' };
      if (controller.signal.aborted) return { ok: false, output: 'Runner request timed out' };
      console.error('[runner] request failed', redactForLog(error));
      return { ok: false, output: 'Runner request failed' };
    } finally {
      clearTimeout(safetyTimer);
      ctx.abortSignal?.removeEventListener('abort', abortFromContext);
    }
  }

  return new Promise<ToolResult>((resolve) => {
    const child = spawn('sh', ['-c', args.command], {
      cwd,
      env: shellEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
      // A5: a group of its own, so the timeout and the abort can kill the whole
      // tree. `sh` alone leaves `sleep 31337` running.
      detached: true,
    });

    /** Kill the whole process group, not just the shell. */
    const killTree = (): void => {
      if (!child.pid) return;
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
    };

    let output = '';
    let truncated = false;
    let settled = false;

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

    child.stdout.on('data', append);
    child.stderr.on('data', append);

    const onAbort = (): void => {
      if (settled) return;
      settled = true;
      cleanup();
      killTree();
      resolve({ ok: false, output: 'Aborted by operator' });
    };

    const cleanup = (): void => {
      clearTimeout(timer);
      ctx.abortSignal?.removeEventListener('abort', onAbort);
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      killTree();
      resolve({
        ok: false,
        output: `Command timed out after ${Math.round(timeoutMs / 1000)}s\n${output}`.trim(),
        truncated,
      });
    }, timeoutMs);

    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      console.error('[runner] command spawn failed', redactForLog(error));
      resolve({ ok: false, output: 'Failed to start command' });
    });

    if (ctx.abortSignal) {
      if (ctx.abortSignal.aborted) {
        onAbort();
        return;
      }
      ctx.abortSignal.addEventListener('abort', onAbort, { once: true });
    }

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      cleanup();

      const exitCode = code ?? -1;
      const body = output.trim().length > 0 ? output.trimEnd() : '(no output)';

      resolve({
        ok: exitCode === 0,
        output: truncated ? `${body}\n[output truncated at 20 KB]` : body,
        exitCode,
        ...(truncated ? { truncated: true } : {}),
      });
    });
  });
}
