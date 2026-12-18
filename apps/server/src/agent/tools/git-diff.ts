import path from 'node:path';
import { TOOL_LIMITS, gitDiffArgsSchema, type ToolResult } from '@mothership/shared';
import { assertTrustedReadRoot, pathHasProtectedSegment } from '../../services/read-containment.js';
import { runGit, workspaceGitContext } from '../../services/git.service.js';
import type { SandboxContext } from './sandbox.js';

/**
 * Tool 6 — `git_diff`.
 *
 * Read-only. The LLM sees at most 50 KB and is told when output was cut
 * (PRD.md §4). The 250 KB browser preview is a separate endpoint, not this tool.
 */
export async function executeGitDiff(ctx: SandboxContext, rawArgs: unknown): Promise<ToolResult> {
  const args = gitDiffArgsSchema.parse(rawArgs ?? {});
  await assertTrustedReadRoot(ctx.workspaceRoot, {
    ...(ctx.workspaceSlug !== undefined ? { workspaceSlug: ctx.workspaceSlug } : {}),
  });

  // H1: runs through the hardened git helper (no hooks, no fsmonitor, config
  // preflight) and without external diff or textconv programs.
  const baseArgs = ['diff', '--no-color', '--no-ext-diff', '--no-textconv'];
  if (args.staged === true) baseArgs.push('--cached');
  const context = workspaceGitContext(ctx.workspaceRoot);

  const { stdout: namesOut } = await runGit([...baseArgs, '--name-only', '-z'], {
    context,
    timeoutMs: 30_000,
  });
  const safePaths = namesOut
    .split('\0')
    .filter((name) => name.length > 0)
    .filter((name) => !path.isAbsolute(name) && !name.split('/').includes('..'))
    .filter((name) => !pathHasProtectedSegment(name));

  if (safePaths.length === 0) {
    return { ok: true, output: 'Working tree clean — no changes against HEAD' };
  }

  const { stdout } = await runGit([...baseArgs, '--', ...safePaths], {
    context,
    timeoutMs: 30_000,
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
