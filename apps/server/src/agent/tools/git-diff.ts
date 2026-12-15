import { execFile } from 'node:child_process';
import { TOOL_LIMITS, gitDiffArgsSchema, type ToolResult } from '@mothership/shared';
import { shellEnv } from '../../shell-env.js';
import type { SandboxContext } from './sandbox.js';

/**
 * Tool 6 — `git_diff`.
 *
 * Read-only. The LLM sees at most 50 KB and is told when output was cut
 * (PRD.md §4). The 250 KB browser preview is a separate endpoint, not this tool.
 */
export async function executeGitDiff(ctx: SandboxContext, rawArgs: unknown): Promise<ToolResult> {
  const args = gitDiffArgsSchema.parse(rawArgs ?? {});
  const diffArgs = ['diff', '--no-color', '--no-ext-diff'];

  if (args.staged === true) {
    diffArgs.push('--cached');
  }

  const stdout = await new Promise<string>((resolve, reject) => {
    execFile(
      'git',
      diffArgs,
      {
        cwd: ctx.workspaceRoot,
        timeout: 30_000,
        maxBuffer: 8 * 1024 * 1024,
        env: shellEnv(),
      },
      (error, out) => {
        if (error) {
          reject(error);
          return;
        }
        resolve(out);
      },
    );
  });

  if (stdout.trim().length === 0) {
    return { ok: true, output: 'Working tree clean — no changes against HEAD' };
  }

  const bytes = Buffer.from(stdout, 'utf8');

  if (bytes.byteLength <= TOOL_LIMITS.GIT_DIFF_MAX_BYTES) {
    return { ok: true, output: stdout };
  }

  const clipped = bytes.subarray(0, TOOL_LIMITS.GIT_DIFF_MAX_BYTES).toString('utf8');

  return {
    ok: true,
    truncated: true,
    output: `${clipped}\n[diff truncated at 50 KB — inspect specific files with read_file]`,
  };
}
