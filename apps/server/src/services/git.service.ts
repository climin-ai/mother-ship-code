import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ApiError } from '@mothership/shared';
import { shellEnv } from '../shell-env.js';
import { config } from '../config.js';
import { parsePlan, PLAN_MAX_BYTES } from './plan-parser.js';

/**
 * Git operations against the VPS SSD (ARCHITECTURE.md §3.1, §3.3).
 *
 * Every call goes through `execFile` with an argument array — never a shell
 * string — so a repository name or PAT can never be interpreted as shell syntax
 * (docs/AUTH_SECURITY.md §5).
 */

const CLONE_TIMEOUT_MS = 180_000;
const GIT_TIMEOUT_MS = 60_000;
const MAX_BUFFER_BYTES = 16 * 1024 * 1024;

export interface GitResult {
  stdout: string;
  stderr: string;
}

/**
 * Why a raw git call did not exit normally. `null` means git ran and exited.
 *
 * D5-R17: `execFile` reports a buffer overflow or a spawn failure with a *string*
 * code, not a number. Collapsing those to exit code 1 made them indistinguishable
 * from `git diff --no-index` finding a difference.
 */
export type GitProcessFailure = 'timeout' | 'buffer' | 'spawn' | null;

export interface GitRawResult extends GitResult {
  exitCode: number;
  /** True when the command was killed by the timeout, not exited normally. */
  killed: boolean;
  /** Explicit process-level failure, or null when git exited on its own. */
  failure: GitProcessFailure;
}

/**
 * Git runs repository hooks as the server user, so it gets the same filtered
 * environment as the shell rather than the server's full process.env.
 */
function gitEnv(): NodeJS.ProcessEnv {
  return shellEnv();
}

export function runGit(
  args: string[],
  options: { cwd?: string; timeoutMs?: number } = {},
): Promise<GitResult> {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      args,
      {
        cwd: options.cwd,
        timeout: options.timeoutMs ?? GIT_TIMEOUT_MS,
        maxBuffer: MAX_BUFFER_BYTES,
        env: gitEnv(),
      },
      (error, stdout, stderr) => {
        if (error) {
          reject(
            new ApiError(
              'UPSTREAM_ERROR',
              `git ${args[0] ?? ''} failed: ${stderr.trim() || error.message}`,
              {
                exit_code: typeof error.code === 'number' ? error.code : null,
              },
            ),
          );
          return;
        }
        resolve({ stdout, stderr });
      },
    );
  });
}

/**
 * Run git and return its output even when it exits non-zero.
 *
 * `git diff` and `git diff --no-index` exit 1 when they find differences, which
 * is a normal result rather than a failure.
 */
export function runGitRaw(
  args: string[],
  options: { cwd?: string; timeoutMs?: number } = {},
): Promise<GitRawResult> {
  return new Promise((resolve) => {
    execFile(
      'git',
      args,
      {
        cwd: options.cwd,
        timeout: options.timeoutMs ?? GIT_TIMEOUT_MS,
        maxBuffer: MAX_BUFFER_BYTES,
        env: gitEnv(),
      },
      (error, stdout, stderr) => {
        const exitCode =
          error && typeof (error as { code?: unknown }).code === 'number'
            ? (error as { code: number }).code
            : error
              ? 1
              : 0;

        // D5-R10/R17: a timeout, a buffer overflow or a spawn failure is not a
        // diff result. Callers that interpret exit codes need to tell them apart.
        const killed = Boolean(error && (error as { killed?: boolean }).killed);
        const rawCode = (error as { code?: unknown } | null)?.code;

        const failure: GitProcessFailure = !error
          ? null
          : killed
            ? 'timeout'
            : typeof rawCode === 'number'
              ? null
              : rawCode === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
                ? 'buffer'
                : 'spawn';

        resolve({ stdout, stderr, exitCode, killed, failure });
      },
    );
  });
}

/**
 * Authenticate an HTTPS Git call without persisting the PAT anywhere.
 *
 * The token is passed as a one-shot `http.extraheader` config value, so it never
 * lands in `.git/config`, never appears in the remote URL, and never reaches disk.
 */
function authConfigArgs(githubPat?: string | null): string[] {
  if (!githubPat) return [];
  const basic = Buffer.from(`x-access-token:${githubPat}`, 'utf8').toString('base64');
  return ['-c', `http.extraheader=Authorization: Basic ${basic}`];
}

/**
 * Canonical path-jail for workspace filesystem access. A workspace root must sit
 * strictly inside WORKSPACES_DIR and may never be the root itself.
 *
 * F3: comparing strings is not enough. A symlink created inside a workspace
 * (`ln -s /etc link`) is textually inside the jail while resolving anywhere on
 * the box; the files drawer listed the app's own `mothership.db` that way. The
 * resolved path is checked whenever it exists, and its parent when it does not,
 * so a clone target that does not exist yet still passes.
 */
export function assertInsideWorkspaces(target: string): string {
  const root = path.resolve(config.workspacesDir);
  const resolved = path.resolve(target);

  const escapes = (candidate: string, base: string): boolean =>
    candidate === base || !candidate.startsWith(base + path.sep);

  if (escapes(resolved, root)) {
    throw new ApiError('SANDBOX_VIOLATION', `Path escapes ${root}`, { path: resolved });
  }

  const realRoot = fs.existsSync(root) ? fs.realpathSync(root) : root;
  let real = resolved;

  try {
    real = fs.realpathSync(resolved);
  } catch {
    try {
      real = path.join(fs.realpathSync(path.dirname(resolved)), path.basename(resolved));
    } catch {
      real = resolved;
    }
  }

  if (escapes(real, realRoot)) {
    throw new ApiError('SANDBOX_VIOLATION', `Path escapes ${realRoot} through a symlink`, {
      path: real,
    });
  }

  return resolved;
}

export interface CloneRepositoryInput {
  repoUrl: string;
  slug: string;
  localPath: string;
  githubPat?: string | null;
}

export interface CloneRepositoryResult {
  defaultBranch: string;
}

/**
 * Clone a repository into `${WORKSPACES_DIR}/<slug>` and report its checked-out
 * branch. The caller is responsible for the duplicate-slug check.
 */
export async function cloneRepository(input: CloneRepositoryInput): Promise<CloneRepositoryResult> {
  const localPath = assertInsideWorkspaces(input.localPath);

  if (fs.existsSync(localPath)) {
    throw new ApiError('CONFLICT', 'Workspace directory already exists on the VPS', {
      local_path: localPath,
    });
  }

  fs.mkdirSync(path.dirname(localPath), { recursive: true });

  try {
    await runGit(
      [...authConfigArgs(input.githubPat), 'clone', '--no-tags', input.repoUrl, localPath],
      { timeoutMs: CLONE_TIMEOUT_MS },
    );
  } catch (error) {
    // Never leave a half-written checkout behind for a retry to collide with.
    fs.rmSync(localPath, { recursive: true, force: true });
    throw error;
  }

  return { defaultBranch: await detectDefaultBranch(localPath) };
}

/** The branch HEAD points at after clone, e.g. `main`. */
export async function detectDefaultBranch(localPath: string): Promise<string> {
  const { stdout } = await runGit(['symbolic-ref', '--short', 'HEAD'], { cwd: localPath });
  const branch = stdout.trim();
  return branch.length > 0 ? branch : 'main';
}

/**
 * `/next` mode is only offered for repositories that ship a PLAN.md with at
 * least one runnable `- [ ] **Title**` / `- [x] **Title**` slice at the root.
 * A PLAN.md containing only prose or tables is not a runnable plan.
 */
export function detectPlanMd(localPath: string): boolean {
  const root = path.resolve(localPath);
  const planPath = path.join(root, 'PLAN.md');

  try {
    if (!fs.existsSync(planPath)) return false;

    const realRoot = fs.realpathSync(root);
    const realPlan = fs.realpathSync(planPath);
    const relative = path.relative(realRoot, realPlan);

    if (relative.length === 0 || relative.startsWith('..') || path.isAbsolute(relative)) {
      return false;
    }

    const stats = fs.statSync(realPlan);
    if (!stats.isFile() || stats.size > PLAN_MAX_BYTES) return false;

    return parsePlan(fs.readFileSync(realPlan, 'utf8')).has_plan_md;
  } catch {
    return false;
  }
}

/** Remove a cloned checkout after a soft delete with `?purge_files=true`. */
export function purgeWorkspaceFiles(localPath: string): boolean {
  const resolved = assertInsideWorkspaces(localPath);

  if (!fs.existsSync(resolved)) return false;

  fs.rmSync(resolved, { recursive: true, force: true });
  return true;
}

/** Verify a local checkout still exists before any tool touches it. */
export function workspaceCheckoutExists(localPath: string): boolean {
  return fs.existsSync(path.join(localPath, '.git'));
}

export const git = {
  run: runGit,
  cloneRepository,
  detectDefaultBranch,
  detectPlanMd,
  purgeWorkspaceFiles,
  workspaceCheckoutExists,
  assertInsideWorkspaces,
};

export interface GitBufferResult {
  stdout: Buffer;
  stderr: string;
  exitCode: number;
  killed: boolean;
  failure: GitProcessFailure;
}

/**
 * D5-R23: binary-safe git output. Review baselines must be compared byte for
 * byte; decoding to UTF-8 first would silently change the content.
 */
export function runGitBuffer(
  args: string[],
  options: { cwd?: string; timeoutMs?: number } = {},
): Promise<GitBufferResult> {
  return new Promise((resolve) => {
    execFile(
      'git',
      args,
      {
        cwd: options.cwd,
        timeout: options.timeoutMs ?? GIT_TIMEOUT_MS,
        maxBuffer: MAX_BUFFER_BYTES,
        env: gitEnv(),
        encoding: 'buffer',
      },
      (error, stdout, stderr) => {
        const rawCode = (error as { code?: unknown } | null)?.code;
        const killed = Boolean(error && (error as { killed?: boolean }).killed);

        const exitCode = typeof rawCode === 'number' ? rawCode : error ? 1 : 0;

        const failure: GitProcessFailure = !error
          ? null
          : killed
            ? 'timeout'
            : typeof rawCode === 'number'
              ? null
              : rawCode === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
                ? 'buffer'
                : 'spawn';

        resolve({
          stdout: Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout ?? ''),
          stderr: Buffer.isBuffer(stderr) ? stderr.toString('utf8') : String(stderr ?? ''),
          exitCode,
          killed,
          failure,
        });
      },
    );
  });
}
