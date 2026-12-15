import { execFile } from 'node:child_process';
import {
  TOOL_LIMITS,
  isProtectedPathSegment,
  searchCodeArgsSchema,
  type ToolResult,
} from '@mothership/shared';
import { resolveSandboxPath, type SandboxContext } from './sandbox.js';

/**
 * Tool 4 — `search_code`.
 *
 * ripgrep with a hard 5s timeout and a 50-match cap (PRD.md §4). Arguments are
 * passed as an array, never a shell string, so a query can never be executed.
 *
 * `--hidden` is deliberate (dotfiles are part of a repo), which is exactly why
 * `.env` has to be excluded explicitly: otherwise a search returns the secret
 * that `read_file` refuses to open.
 */
export async function executeSearchCode(
  ctx: SandboxContext,
  rawArgs: unknown,
): Promise<ToolResult> {
  const args = searchCodeArgsSchema.parse(rawArgs);
  const searchRoot = await resolveSandboxPath(ctx, args.path ?? '.');

  const result = await new Promise<{ stdout: string; timedOut: boolean }>((resolve, reject) => {
    const child = execFile(
      'rg',
      [
        '--line-number',
        '--no-heading',
        '--color',
        'never',
        '--hidden',
        '--glob',
        '!.git/**',
        '--glob',
        '!node_modules/**',
        '--max-count',
        // Fetch one past the cap so "exactly at the limit" can be distinguished
        // from "there is more to see".
        String(TOOL_LIMITS.SEARCH_CODE_MAX_MATCHES + 1),
        '--',
        args.query,
        searchRoot,
      ],
      {
        timeout: TOOL_LIMITS.SEARCH_CODE_TIMEOUT_MS,
        maxBuffer: 8 * 1024 * 1024,
        killSignal: 'SIGKILL',
      },
      (error, stdout) => {
        const timedOut = Boolean(error && (error as { killed?: boolean }).killed);

        // ripgrep exits 1 when there are simply no matches — not a failure.
        if (error && !timedOut && (error as { code?: number }).code !== 1) {
          reject(error);
          return;
        }

        resolve({ stdout, timedOut });
      },
    );

    child.on('error', reject);
  });

  /**
   * F1: read_file refuses `.env`, so a search must not hand its contents back.
   * ripgrep's own globs cannot express "everything except .env, but keep
   * .env.example" — a positive glob narrows the search — so the result lines are
   * filtered with the same rule the file tools use.
   */
  const isProtectedLine = (line: string): boolean => {
    const filePath = line.slice(0, line.indexOf(':'));
    return filePath.split('/').some((segment) => isProtectedPathSegment(segment));
  };

  const lines = result.stdout
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .filter((line) => !isProtectedLine(line));
  const matches = lines.slice(0, TOOL_LIMITS.SEARCH_CODE_MAX_MATCHES);
  const truncated = lines.length > TOOL_LIMITS.SEARCH_CODE_MAX_MATCHES || result.timedOut;

  const formatted = matches.map((line) => line.replace(`${ctx.workspaceRoot}/`, '')).join('\n');

  if (matches.length === 0) {
    return {
      ok: true,
      output: result.timedOut ? 'Search timed out after 5s with no matches' : 'No matches found',
      ...(result.timedOut ? { truncated: true } : {}),
    };
  }

  return {
    ok: true,
    output: formatted,
    ...(truncated ? { truncated: true } : {}),
  };
}
