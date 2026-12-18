import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ApiError, branchNameSchema } from '@mothership/shared';
import {
  attachPullRequestPr,
  findPullRequestBySnapshot,
  findPullRequestForCommit,
  insertPullRequest,
} from '../db/queries.js';
import { assertNotProtected } from '../agent/tools/sandbox.js';
import {
  assertTrustedReadRootSync,
  openCanonicalReadFile,
  pathHasProtectedSegment,
} from './read-containment.js';
import {
  assertApprovedWorkspaceRemote,
  assertInsideWorkspaces,
  parseCanonicalGitHubRepo,
  parseGitObjectId,
  resolveGitRemoteUrl,
  runGit,
  runGitBuffer,
  runGitRaw,
  scratchGitContext,
  validateGitHubPullRequestUrl,
  workspaceGitContext,
  type CanonicalGitHubRepository,
  type GitTransportDependencies,
} from './git.service.js';

type FileHandle = Awaited<ReturnType<typeof fs.promises.open>>;
const FS_O = fs.constants;
const NO_FOLLOW = FS_O.O_NOFOLLOW ?? 0;
const NON_BLOCK = FS_O.O_NONBLOCK ?? 0;
const DIRECTORY_FLAGS = FS_O.O_RDONLY | (FS_O.O_DIRECTORY ?? 0) | NO_FOLLOW;
const READ_FLAGS = FS_O.O_RDONLY | NO_FOLLOW | NON_BLOCK;

function errnoCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

/**
 * Diff review and Pull Request shipping (docs/API.md §3.3, docs/FEATURES.md
 * Feature 5).
 *
 * The security property here is that the browser preview and the commit are the
 * *same* snapshot. `snapshot_id` is a hash of the workspace, HEAD, the complete
 * reviewed file list and every file's content hash — computed before any hunks
 * are collapsed or dropped. Shipping recomputes it and refuses on any mismatch,
 * so a file that changed between review and commit can never be committed.
 */

/** The HTTP preview cap. The LLM's `git_diff` tool keeps its own 50 KB cap. */
export const DIFF_PREVIEW_MAX_BYTES = 250 * 1024;

/** Defensive ceiling before allocating a reviewed worktree file. */
export const MAX_REVIEWED_FILE_BYTES = 16 * 1024 * 1024;

/** Lockfiles are collapsed out of the preview but stay in the reviewed snapshot. */
export const COLLAPSIBLE_LOCKFILES: ReadonlySet<string> = new Set([
  'pnpm-lock.yaml',
  'package-lock.json',
  'npm-shrinkwrap.json',
  'yarn.lock',
  'Cargo.lock',
  'poetry.lock',
  'Pipfile.lock',
  'go.sum',
  'composer.lock',
  'Gemfile.lock',
]);

export type FileChangeStatus = 'M' | 'A' | 'D' | 'R' | 'C' | 'U';

export interface DiffFileEntry {
  path: string;
  status: FileChangeStatus;
  additions: number;
  deletions: number;
  collapsed: boolean;
  /** SHA-256 of the full file content (or the deletion marker). */
  hash: string;
}

export interface DiffPreview {
  workspace_id: string;
  branch: string;
  files_changed: number;
  additions: number;
  deletions: number;
  files: DiffFileEntry[];
  snapshot_id: string | null;
  truncated: boolean;
  diff: string;
}

function isProtected(relativePath: string): boolean {
  return pathHasProtectedSegment(relativePath);
}

interface StatusEntry {
  path: string;
  status: FileChangeStatus;
}

/**
 * Changed files from `git status --porcelain=v1 -uall`.
 *
 * Ignored files are already excluded by git; protected paths are filtered here
 * so the agent can never ship `.git` or `.env` through the review flow.
 */
async function listChangedFiles(root: string): Promise<StatusEntry[]> {
  /**
   * D5-R10: `-z` is required. Without it git quotes and escapes paths that
   * contain spaces, quotes or non-ASCII bytes, and the parsed path would no
   * longer name the real file.
   */
  const { stdout } = await runGit(['status', '--porcelain=v1', '-uall', '--no-renames', '-z'], {
    context: workspaceGitContext(root),
  });

  const entries: StatusEntry[] = [];

  for (const record of stdout.split('\0')) {
    if (record.length < 4) continue;

    const index = record[0] ?? ' ';
    const worktree = record[1] ?? ' ';
    const filePath = record.slice(3);

    if (filePath.length === 0 || isProtected(filePath)) continue;

    let status: FileChangeStatus = 'M';
    if (index === '?' && worktree === '?') status = 'A';
    else if (index === 'A' || worktree === 'A') status = 'A';
    else if (index === 'D' || worktree === 'D') status = 'D';

    entries.push({ path: filePath, status });
  }

  return entries;
}

/** Unified diff of one file, used to build the preview and its counts. */
/**
 * D5-R10: a diff command can fail in ways that must not look like an empty
 * change. `--no-index` exits 1 when files differ, which is a normal result; a
 * timeout, a buffer overflow or a git error is not.
 */
export function isDiffFailure(
  result: { exitCode: number; killed: boolean; failure: string | null; stderr: string },
  untracked: boolean,
): boolean {
  // A timeout, buffer overflow or spawn failure is never a diff result.
  if (result.killed || result.failure !== null) return true;

  const allowed = untracked ? [0, 1] : [0];
  if (!allowed.includes(result.exitCode)) return true;

  // Exit code 1 is only a difference for `--no-index`, and that writes nothing to
  // stderr; anything on stderr means git complained.
  return untracked && result.stderr.trim().length > 0;
}

/** Added and removed lines in a unified diff. */
function countChanges(diff: string): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;

  for (const line of diff.split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++')) additions += 1;
    else if (line.startsWith('-') && !line.startsWith('---')) deletions += 1;
  }

  return { additions, deletions };
}

/**
 * The git blob OID for bytes we already hold, so the preview and the snapshot
 * cannot disagree about content. SHA-1 object format, which is git's default and
 * this repository's format; a SHA-256 repository fails closed at ship time.
 */
function gitBlobOidFromContent(content: Buffer): string {
  return createHash('sha1').update(`blob ${content.length}\0`).update(content).digest('hex');
}

/** Stable hash of everything the operator is about to ship. */
function buildSnapshotId(workspaceId: string, head: string, files: ReviewedFile[]): string {
  const canonical = JSON.stringify({
    workspace: workspaceId,
    head,
    files: [...files]
      .sort((a, b) => a.path.localeCompare(b.path))
      .map((file) => ({
        path: file.path,
        status: file.status,
        oid: file.oid,
        mode: file.mode,
      })),
  });

  return createHash('sha256').update(canonical).digest('hex');
}

interface ReviewedFile {
  path: string;
  status: FileChangeStatus;
  /** Git blob OID of the reviewed content, or null for a deletion. */
  oid: string | null;
  /** `100644` or `100755`, or null for a deletion. */
  mode: string | null;
}

interface ReviewResult {
  preview: DiffPreview;
  head: string;
  branch: string;
  reviewed: ReviewedFile[];
}

type Baseline =
  { kind: 'content'; bytes: Buffer; mode: string } | { kind: 'absent' } | { kind: 'error' };

/**
 * D5-R23: the committed side of the review, read from the **captured HEAD** and
 * compared byte for byte.
 *
 * `absent` is a fact from `ls-tree`, not a guess from an exit code; a timeout, a
 * buffer overflow, a spawn failure, an unexpected exit or a non-regular tree
 * entry is `error`, and the review refuses rather than shipping an incomplete
 * preview.
 */
async function headContent(root: string, head: string, relative: string): Promise<Baseline> {
  const tree = await runGitBuffer(['ls-tree', head, '--', relative], {
    context: workspaceGitContext(root),
  });

  if (tree.failure !== null || tree.killed || tree.exitCode !== 0) return { kind: 'error' };

  const line = tree.stdout.toString('utf8').split('\n')[0]?.trim() ?? '';
  if (line.length === 0) return { kind: 'absent' };

  const [meta] = line.split('\t');
  const [mode, type, oid] = (meta ?? '').split(' ');

  // Only regular blobs are reviewable; a symlink or submodule entry is not.
  if (type !== 'blob' || !oid || (mode !== '100644' && mode !== '100755')) {
    return { kind: 'error' };
  }

  const blob = await runGitBuffer(['cat-file', 'blob', oid], {
    context: workspaceGitContext(root),
  });

  if (blob.failure !== null || blob.killed || blob.exitCode !== 0) return { kind: 'error' };

  return { kind: 'content', bytes: blob.stdout, mode };
}

/**
 * D5-R22: read a reviewed file only after its canonical destination has been
 * checked against the repository root and the protected-path rule.
 *
 * A symlink may point inside the repository, but never outside it and never at a
 * protected file; anything that is not a regular file is refused.
 */
async function captureReviewedFile(
  root: string,
  relative: string,
): Promise<{ content: Buffer; mode: string }> {
  const normalized = path.posix.normalize(relative);
  if (
    relative.includes('\0') ||
    path.isAbsolute(relative) ||
    normalized === '.' ||
    normalized === '..' ||
    normalized.startsWith('../') ||
    normalized.includes('/../') ||
    isProtected(relative) ||
    isProtected(normalized)
  ) {
    throw new ApiError('SANDBOX_VIOLATION', 'Blocked read of protected path');
  }

  assertTrustedReadRootSync(root);
  const realRoot = await fs.promises.realpath(root);
  const absolute = path.resolve(realRoot, relative);
  if (absolute !== realRoot && !absolute.startsWith(realRoot + path.sep)) {
    throw new ApiError('SANDBOX_VIOLATION', 'Resolved path escapes the repository root');
  }

  const link = await fs.promises.lstat(absolute).catch(() => null);
  if (!link) {
    throw new ApiError('CONFLICT', `Could not read ${relative} for review. Try again.`, {
      path: relative,
    });
  }

  let realPath = absolute;
  if (link.isSymbolicLink()) {
    try {
      realPath = await fs.promises.realpath(absolute);
    } catch {
      throw new ApiError('SANDBOX_VIOLATION', `The symlink ${relative} could not be resolved`);
    }
    if (realPath !== realRoot && !realPath.startsWith(realRoot + path.sep)) {
      throw new ApiError('SANDBOX_VIOLATION', `The symlink ${relative} escapes the repository`);
    }
    if (isProtected(path.relative(realRoot, realPath))) {
      throw new ApiError('SANDBOX_VIOLATION', 'Blocked read of protected path');
    }
  }

  const opened = await openCanonicalReadFile(realRoot, realPath, {
    missingCode: 'CONFLICT',
    missingMessage: `Could not read ${relative} for review. Try again.`,
    nonRegularCode: 'CONFLICT',
    nonRegularMessage: `${relative} is not a regular file and cannot be reviewed`,
    directoryCode: 'CONFLICT',
    directoryMessage: `${relative} is not a regular file and cannot be reviewed`,
    symlinkCode: 'CONFLICT',
    symlinkMessage: `${relative} is not a regular file and cannot be reviewed`,
    protectedMessage: 'Blocked read of protected path',
    changedCode: 'CONFLICT',
    changedMessage: `${relative} changed while it was being read. Try again.`,
  });

  try {
    const stats = opened.stats;
    if (stats.size > MAX_REVIEWED_FILE_BYTES) {
      throw new ApiError('CONFLICT', `${relative} is too large to review`, {
        path: relative,
      });
    }

    const content = Buffer.alloc(stats.size);
    let offset = 0;
    while (offset < stats.size) {
      const { bytesRead } = await opened.handle.read(content, offset, stats.size - offset, offset);
      if (bytesRead <= 0) break;
      offset += bytesRead;
    }
    if (offset !== stats.size) {
      throw new ApiError('CONFLICT', `${relative} changed while it was being read. Try again.`, {
        path: relative,
      });
    }

    return { content, mode: stats.mode & 0o111 ? '100755' : '100644' };
  } finally {
    await opened.handle.close().catch(() => undefined);
  }
}

/**
 * D5-R16/R22: the diff is generated from the captured bytes on both sides, so
 * the worktree is never read here. A mode-only change still has to appear in the
 * review, so it is synthesized explicitly.
 */
export async function diffFromCapturedContent(input: {
  scratch: string;
  path: string;
  status: FileChangeStatus;
  content: Buffer | null;
  baseline: Buffer | null;
  oldMode: string | null;
  newMode: string | null;
}): Promise<string> {
  const sameBytes =
    input.content !== null && input.baseline !== null && input.content.equals(input.baseline);

  if (sameBytes && input.oldMode && input.newMode && input.oldMode !== input.newMode) {
    return [
      `diff --git a/${input.path} b/${input.path}`,
      `old mode ${input.oldMode}`,
      `new mode ${input.newMode}`,
    ].join('\n');
  }

  const oldRelative = `a/${input.path}`;
  const newRelative = `b/${input.path}`;

  if (input.baseline) {
    const absolute = path.join(input.scratch, oldRelative);
    await fs.promises.mkdir(path.dirname(absolute), { recursive: true });
    await fs.promises.writeFile(absolute, input.baseline);
  }

  if (input.content) {
    const absolute = path.join(input.scratch, newRelative);
    await fs.promises.mkdir(path.dirname(absolute), { recursive: true });
    await fs.promises.writeFile(absolute, input.content);
  }

  const result = await runGitRaw(
    [
      'diff',
      '--no-index',
      '--no-color',
      // The scratch paths already start with a/ and b/, so git must not add its
      // own prefixes (which produced a/a/<path>).
      '--src-prefix=',
      '--dst-prefix=',
      '--',
      input.baseline ? oldRelative : '/dev/null',
      input.content ? newRelative : '/dev/null',
    ],
    { context: scratchGitContext(input.scratch) },
  );

  // `--no-index` exits 1 whenever the sides differ, which is the normal case.
  if (isDiffFailure(result, true)) {
    throw new ApiError('CONFLICT', `Could not generate the diff for ${input.path}. Try again.`, {
      path: input.path,
    });
  }

  return result.stdout;
}

/**
 * Build the combined review: staged, unstaged and eligible new files against
 * HEAD. Lockfiles are collapsed after the snapshot is computed.
 */
async function reviewWorkspaceUnsafe(workspaceId: string, root: string): Promise<ReviewResult> {
  assertInsideWorkspaces(root);
  assertTrustedReadRootSync(root);

  const { stdout: headOut } = await runGit(['rev-parse', 'HEAD'], {
    context: workspaceGitContext(root),
  });
  const head = headOut.trim();

  const { stdout: branchOut } = await runGit(['rev-parse', '--abbrev-ref', 'HEAD'], {
    context: workspaceGitContext(root),
  });
  const branch = branchOut.trim();

  const changed = await listChangedFiles(root);

  if (changed.length === 0) {
    return {
      head,
      branch,
      reviewed: [],
      preview: {
        workspace_id: workspaceId,
        branch,
        files_changed: 0,
        additions: 0,
        deletions: 0,
        files: [],
        snapshot_id: null,
        truncated: false,
        diff: '',
      },
    };
  }

  const files: DiffFileEntry[] = [];
  const reviewed: ReviewedFile[] = [];
  const hunks: string[] = [];
  const scratch = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'mothership-review-'));

  try {
    for (const entry of changed) {
      const deleted = entry.status === 'D';
      const captured = deleted ? null : await captureReviewedFile(root, entry.path);

      // Additions have no committed side; everything else must have one.
      const baseline =
        entry.status === 'A'
          ? ({ kind: 'absent' } as Baseline)
          : await headContent(root, head, entry.path);

      if (baseline.kind === 'error') {
        throw new ApiError(
          'CONFLICT',
          `Could not read the committed version of ${entry.path}. Try again.`,
          { path: entry.path },
        );
      }

      if (entry.status !== 'A' && baseline.kind !== 'content') {
        throw new ApiError(
          'CONFLICT',
          `The committed version of ${entry.path} is missing from the reviewed commit.`,
          { path: entry.path },
        );
      }

      const content = captured?.content ?? null;
      const oldBytes = baseline.kind === 'content' ? baseline.bytes : null;
      const oldMode = baseline.kind === 'content' ? baseline.mode : null;

      const fileDiff = await diffFromCapturedContent({
        scratch,
        path: entry.path,
        status: entry.status,
        content,
        baseline: oldBytes,
        oldMode,
        newMode: captured?.mode ?? null,
      });

      const { additions, deletions } = countChanges(fileDiff);
      const collapsed = COLLAPSIBLE_LOCKFILES.has(path.basename(entry.path));
      const sha256 = content ? createHash('sha256').update(content).digest('hex') : 'deleted';

      files.push({
        path: entry.path,
        status: entry.status,
        additions,
        deletions,
        collapsed,
        hash: sha256,
      });

      reviewed.push({
        path: entry.path,
        status: entry.status,
        oid: content ? gitBlobOidFromContent(content) : null,
        mode: captured?.mode ?? null,
      });

      // Collapsing keeps the file in the reviewed list but drops its hunks.
      if (!collapsed && fileDiff.length > 0) hunks.push(fileDiff);
    }
  } finally {
    await fs.promises.rm(scratch, { recursive: true, force: true }).catch(() => undefined);
  }

  // Snapshot covers every reviewed file, including collapsed lockfiles.
  const snapshotId = buildSnapshotId(workspaceId, head, reviewed);

  let diff = hunks.join('\n');
  let truncated = false;

  if (Buffer.byteLength(diff, 'utf8') > DIFF_PREVIEW_MAX_BYTES) {
    // Never silently drop files to make a review shippable.
    diff = Buffer.from(diff, 'utf8').subarray(0, DIFF_PREVIEW_MAX_BYTES).toString('utf8');
    truncated = true;
  }

  return {
    head,
    branch,
    reviewed,
    preview: {
      workspace_id: workspaceId,
      branch,
      files_changed: files.length,
      additions: files.reduce((total, file) => total + file.additions, 0),
      deletions: files.reduce((total, file) => total + file.deletions, 0),
      files,
      // A truncated preview cannot ship: there is no complete snapshot to bind to.
      snapshot_id: truncated ? null : snapshotId,
      truncated,
      diff,
    },
  };
}

/**
 * D5-R14: git failures carry stderr, which can name absolute paths or repository
 * internals. Review failures are sanitized here so no caller can leak them.
 */
async function reviewWorkspace(workspaceId: string, root: string): Promise<ReviewResult> {
  try {
    return await reviewWorkspaceUnsafe(workspaceId, root);
  } catch (error) {
    if (
      error instanceof ApiError &&
      (error.code === 'CONFLICT' || error.code === 'SANDBOX_VIOLATION')
    ) {
      throw error;
    }

    throw new ApiError('UPSTREAM_ERROR', 'Could not read the workspace for review.');
  }
}

export async function getDiff(workspaceId: string, root: string): Promise<DiffPreview> {
  const { preview } = await reviewWorkspace(workspaceId, root);
  return preview;
}

export interface RevertWorkspaceChangesInput {
  workspaceId: string;
  root: string;
  workspaceSlug?: string;
  snapshotId: string;
  paths?: string[];
}

export interface RevertWorkspaceChangesResult {
  reverted: true;
  workspace_id: string;
  snapshot_id: string;
  reverted_paths: string[];
}

async function revertStatusMap(
  root: string,
): Promise<Map<string, { index: string; worktree: string }>> {
  const { stdout } = await runGit(['status', '--porcelain=v1', '-z', '-uall', '--no-renames'], {
    context: workspaceGitContext(root),
  });
  const map = new Map<string, { index: string; worktree: string }>();

  for (const record of stdout.split('\0')) {
    if (record.length < 4) continue;
    const index = record[0] ?? ' ';
    const worktree = record[1] ?? ' ';
    const filePath = record.slice(3);
    if (filePath.length === 0) continue;
    map.set(filePath, { index, worktree });
  }

  return map;
}

async function pathExistsInHead(root: string, relative: string): Promise<boolean> {
  const result = await runGitRaw(['ls-tree', 'HEAD', '--', relative], {
    context: workspaceGitContext(root),
  });

  if (result.failure !== null || result.killed || result.exitCode !== 0) {
    throw new ApiError('UPSTREAM_ERROR', "Could not inspect the workspace's last commit.");
  }

  return result.stdout.trim().length > 0;
}

async function removeReviewedUntrackedFile(
  rootPath: string,
  relative: string,
  workspaceSlug?: string,
): Promise<void> {
  const lexical = path.resolve(rootPath, relative);
  assertNotProtected(rootPath, lexical);

  const normalized = path.posix.normalize(relative);
  if (
    relative.includes('\0') ||
    path.isAbsolute(relative) ||
    normalized === '.' ||
    normalized === '..' ||
    normalized.startsWith('../') ||
    normalized.includes('/../') ||
    normalized.includes('\\')
  ) {
    throw new ApiError('SANDBOX_VIOLATION', 'Revert path escapes the workspace', {
      path: relative,
    });
  }
  const segments = normalized.split('/').filter((segment) => segment.length > 0);
  if (segments.length === 0 || segments.some((segment) => segment === '.' || segment === '..')) {
    throw new ApiError('SANDBOX_VIOLATION', 'Revert path escapes the workspace', {
      path: relative,
    });
  }
  if (pathHasProtectedSegment(segments.join(path.sep))) {
    throw new ApiError('SANDBOX_VIOLATION', 'Protected path cannot be modified', {
      path: relative,
    });
  }

  const validatedRoot = assertTrustedReadRootSync(
    rootPath,
    workspaceSlug !== undefined ? { workspaceSlug } : {},
  );
  const realRoot = await fs.promises.realpath(validatedRoot).catch(() => {
    throw new ApiError('SANDBOX_VIOLATION', 'Workspace root is not accessible');
  });

  // AUD-05: traverse parent components through anchored O_DIRECTORY|O_NOFOLLOW
  // descriptors and unlink the final entry through the open parent fd. A parent
  // directory swapped for a symlink before unlink cannot redirect the deletion.
  let current: FileHandle | null = null;
  try {
    const rootEntry = await fs.promises.lstat(realRoot).catch(() => null);
    if (!rootEntry || rootEntry.isSymbolicLink() || !rootEntry.isDirectory()) {
      throw new ApiError('SANDBOX_VIOLATION', 'Workspace root is not accessible');
    }
    try {
      current = await fs.promises.open(realRoot, DIRECTORY_FLAGS);
    } catch {
      throw new ApiError('SANDBOX_VIOLATION', 'Workspace root is not accessible');
    }
    const rootOpened = await current.stat();
    if (
      !rootOpened.isDirectory() ||
      rootOpened.dev !== rootEntry.dev ||
      rootOpened.ino !== rootEntry.ino
    ) {
      throw new ApiError('SANDBOX_VIOLATION', 'Workspace root identity changed during revert');
    }

    for (let index = 0; index < segments.length - 1; index += 1) {
      const parent = current;
      const segment = segments[index] as string;
      const anchored = `/proc/self/fd/${parent.fd}/${segment}`;
      let entry: fs.Stats;
      try {
        entry = await fs.promises.lstat(anchored);
      } catch (error) {
        if (errnoCode(error) === 'ENOENT') {
          throw new ApiError('NOT_FOUND', 'Path does not exist inside the workspace');
        }
        throw new ApiError('VALIDATION_ERROR', 'Revert path could not be inspected', {
          path: relative,
        });
      }
      if (entry.isSymbolicLink()) {
        throw new ApiError(
          'SANDBOX_VIOLATION',
          'Refusing to traverse a symbolic link during revert',
          { path: relative },
        );
      }
      if (!entry.isDirectory()) {
        throw new ApiError(
          'VALIDATION_ERROR',
          `Cannot revert path through non-directory ${relative}`,
          {
            path: relative,
          },
        );
      }

      let next: FileHandle | null = null;
      try {
        next = await fs.promises.open(anchored, DIRECTORY_FLAGS);
        const opened = await next.stat();
        if (!opened.isDirectory() || opened.dev !== entry.dev || opened.ino !== entry.ino) {
          throw new ApiError('SANDBOX_VIOLATION', 'Path changed during revert', { path: relative });
        }
      } catch (error) {
        if (next) await next.close().catch(() => undefined);
        if (error instanceof ApiError) throw error;
        const code = errnoCode(error);
        if (code === 'ELOOP' || code === 'ENOTDIR') {
          throw new ApiError(
            'SANDBOX_VIOLATION',
            'Refusing to traverse a symbolic link during revert',
            { path: relative },
          );
        }
        if (code === 'ENOENT') {
          throw new ApiError('NOT_FOUND', 'Path does not exist inside the workspace');
        }
        throw new ApiError('VALIDATION_ERROR', 'Revert path could not be opened', {
          path: relative,
        });
      }

      await parent.close().catch(() => undefined);
      current = next;
    }

    const parent = current;
    const finalName = segments[segments.length - 1] as string;
    const finalAnchored = `/proc/self/fd/${parent.fd}/${finalName}`;

    let finalEntry: fs.Stats;
    try {
      finalEntry = await fs.promises.lstat(finalAnchored);
    } catch (error) {
      if (errnoCode(error) === 'ENOENT') return;
      throw new ApiError('VALIDATION_ERROR', 'Revert path could not be inspected', {
        path: relative,
      });
    }
    if (finalEntry.isSymbolicLink()) {
      throw new ApiError('SANDBOX_VIOLATION', 'Refusing to remove a symbolic link during revert', {
        path: relative,
      });
    }
    if (!finalEntry.isFile()) {
      throw new ApiError('VALIDATION_ERROR', `Cannot revert non-regular file ${relative}`, {
        path: relative,
      });
    }

    let finalHandle: FileHandle | null = null;
    try {
      try {
        finalHandle = await fs.promises.open(finalAnchored, READ_FLAGS);
      } catch (error) {
        const code = errnoCode(error);
        if (code === 'ENOENT') return;
        if (code === 'ELOOP' || code === 'ENOTDIR') {
          throw new ApiError(
            'SANDBOX_VIOLATION',
            'Refusing to remove a symbolic link during revert',
            { path: relative },
          );
        }
        throw new ApiError('VALIDATION_ERROR', `Cannot revert non-regular file ${relative}`, {
          path: relative,
        });
      }
      const opened = await finalHandle.stat();
      if (!opened.isFile()) {
        throw new ApiError('VALIDATION_ERROR', `Cannot revert non-regular file ${relative}`, {
          path: relative,
        });
      }
      if (opened.dev !== finalEntry.dev || opened.ino !== finalEntry.ino) {
        throw new ApiError('CONFLICT', 'The new file changed while discarding. Try again.', {
          path: relative,
        });
      }

      const beforeUnlink = await fs.promises.lstat(finalAnchored).catch(() => null);
      if (
        !beforeUnlink ||
        beforeUnlink.isSymbolicLink() ||
        !beforeUnlink.isFile() ||
        beforeUnlink.dev !== opened.dev ||
        beforeUnlink.ino !== opened.ino
      ) {
        throw new ApiError('CONFLICT', 'The new file changed while discarding. Try again.', {
          path: relative,
        });
      }

      try {
        await fs.promises.unlink(finalAnchored);
      } catch (error) {
        if (errnoCode(error) === 'ENOENT') return;
        throw new ApiError('CONFLICT', 'Could not remove the new file while discarding.', {
          path: relative,
        });
      }
    } finally {
      if (finalHandle) await finalHandle.close().catch(() => undefined);
    }
  } finally {
    if (current) await current.close().catch(() => undefined);
  }
}

function normalizeRevertPath(rootPath: string, raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new ApiError('VALIDATION_ERROR', 'Revert paths must not be empty');
  }
  if (trimmed.includes('\0') || path.posix.isAbsolute(trimmed) || path.isAbsolute(trimmed)) {
    throw new ApiError('SANDBOX_VIOLATION', 'Revert paths must be relative to the workspace', {
      path: raw,
    });
  }

  const normalized = path.posix.normalize(trimmed);
  if (
    normalized === '.' ||
    normalized === '..' ||
    normalized.startsWith('../') ||
    normalized.includes('/../')
  ) {
    throw new ApiError('SANDBOX_VIOLATION', 'Revert path escapes the workspace', { path: raw });
  }

  assertNotProtected(rootPath, path.resolve(rootPath, normalized));
  return normalized;
}

/**
 * G7.5 — snapshot-bound Git undo. Reverts only the reviewed working-tree changes
 * back to HEAD (tracked edits/deletions/staged files and untracked files).
 */
export async function revertWorkspaceChanges(
  input: RevertWorkspaceChangesInput,
): Promise<RevertWorkspaceChangesResult> {
  const rootPath = assertInsideWorkspaces(input.root);
  assertTrustedReadRootSync(
    rootPath,
    input.workspaceSlug !== undefined ? { workspaceSlug: input.workspaceSlug } : {},
  );
  const current = await getDiff(input.workspaceId, rootPath);

  if (
    current.files_changed === 0 ||
    !current.snapshot_id ||
    current.snapshot_id !== input.snapshotId
  ) {
    throw new ApiError(
      'CONFLICT',
      'This review is out of date. Refresh the changes and try again.',
      {
        workspace_id: input.workspaceId,
        snapshot_id: input.snapshotId,
        current_snapshot_id: current.snapshot_id,
      },
    );
  }

  const reviewed = new Map(current.files.map((file) => [file.path, file]));
  let targets: string[];

  if (input.paths === undefined) {
    targets = current.files.map((file) => file.path);
  } else {
    const normalized = input.paths.map((raw) => normalizeRevertPath(rootPath, raw));
    targets = Array.from(new Set(normalized));
    for (const target of targets) {
      if (!reviewed.has(target)) {
        throw new ApiError('VALIDATION_ERROR', 'This path is not part of the reviewed changes.', {
          path: target,
        });
      }
    }
  }

  const status = await revertStatusMap(rootPath);

  for (const target of targets) {
    const entry = status.get(target);
    if (!entry) {
      throw new ApiError(
        'CONFLICT',
        'Files changed since this review. Refresh the changes and try again.',
        { path: target },
      );
    }

    const untracked = entry.index === '?' && entry.worktree === '?';
    if (untracked) {
      await removeReviewedUntrackedFile(rootPath, target, input.workspaceSlug);
      continue;
    }

    // Staged tracked paths are unstaged first; a staged-only new file then
    // becomes an untracked file that is safely unlinked instead of failing
    // `git checkout HEAD` because it is absent from HEAD.
    if (entry.index !== ' ' && entry.index !== '?') {
      await runGit(['reset', 'HEAD', '--', target], { context: workspaceGitContext(rootPath) });
    }

    if (await pathExistsInHead(rootPath, target)) {
      await runGit(['checkout', 'HEAD', '--', target], { context: workspaceGitContext(rootPath) });
    } else {
      await removeReviewedUntrackedFile(rootPath, target, input.workspaceSlug);
    }
  }

  return {
    reverted: true,
    workspace_id: input.workspaceId,
    snapshot_id: input.snapshotId,
    reverted_paths: targets,
  };
}

const BOT_NAME = 'Mothership Code';
const BOT_EMAIL = 'bot@mothership.local';

export interface ShipPullRequestInput {
  workspaceId: string;
  root: string;
  repoUrl: string;
  githubPat: string;
  snapshotId: string;
  branchName: string;
  commitMessage: string;
  prTitle: string;
  prBody: string;
  /** The workspace's default branch. PRs always target this, never the checkout. */
  baseBranch: string;
  /** Recorded with the pull request for audit; never used for authorization. */
  sessionId?: string | null;
}

export type ShipDependencies = GitTransportDependencies;

export interface ShippedPullRequest {
  record_id: string;
  branch_name: string;
  commit_sha: string;
  pr_number: number;
  pr_url: string;
  /** True when an existing pull request was reused instead of creating one. */
  reconciled: boolean;
}

/** D5: the shipping step a failure happened in, for the operator. */
export type ShipStage =
  'validate' | 'prepare' | 'stage' | 'commit' | 'push' | 'pull_request' | 'record';

interface ShipFailureDetails {
  stage: ShipStage;
  branch_name: string;
  commit_sha: string | null;
  snapshot_id: string;
  retryable: boolean;
}

/**
 * D5: a push that succeeded but whose pull request did not.
 *
 * The reviewed commit is already on the remote, so a retry must finish the PR,
 * not commit or push again. Deliberately in-process; see VERIFICATION.md for the
 * durable-state limitation.
 */
interface PendingShip {
  workspaceId: string;
  repoKey: string;
  snapshotId: string;
  branchName: string;
  commitSha: string;
  baseBranch: string;
  owner: string;
  name: string;
  /**
   * D5-R25/R27: the push state for this operation.
   *
   * - `unknown`    — the initial push outcome was never determined; a verified
   *                  absence may be re-pushed.
   * - `confirmed`  — the remote held our commit; a later absence means the branch
   *                  was deleted, so it is never recreated automatically.
   * - `conflicted` — the remote held a *different* commit. This permanently
   *                  disables automatic re-push for the operation, even if the
   *                  branch later disappears.
   */
  pushState: 'unknown' | 'confirmed' | 'conflicted';
}

const pendingShips = new Map<string, PendingShip>();
const inFlight = new Set<string>();

/** Test-only: clears recovery and concurrency state between cases. */
export function resetShipStateForTests(): void {
  pendingShips.clear();
  inFlight.clear();
}

/** Test-only: how many pushed-but-unfinished ships are tracked. */
export function pendingShipCountForTests(): number {
  return pendingShips.size;
}

/**
 * D5-R15: the push timeout is a constant in production; the seam lets a test
 * exercise a genuine timeout without waiting two minutes.
 */
let pushTimeoutMs = 120_000;

export function setPushTimeoutForTests(ms: number): void {
  pushTimeoutMs = ms;
}

function pendingKey(workspaceId: string, branchName: string): string {
  return `${workspaceId}:${branchName}`;
}

function githubHeaders(pat: string): Record<string, string> {
  return {
    Authorization: `Bearer ${pat}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'Content-Type': 'application/json',
    'User-Agent': 'mothership-code',
  };
}

/**
 * D5-R6: only these fields ever reach the client. Git stderr, upstream bodies,
 * headers, credentials and absolute paths never do.
 */
function safeDetails(
  details: ShipFailureDetails,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    stage: details.stage,
    branch_name: details.branch_name,
    snapshot_id: details.snapshot_id,
    retryable: details.retryable,
    ...(details.commit_sha ? { commit_sha: details.commit_sha } : {}),
    ...extra,
  };
}

function shipFailure(
  details: ShipFailureDetails,
  message: string,
  extra?: Record<string, unknown>,
): ApiError {
  return new ApiError('UPSTREAM_ERROR', message, safeDetails(details, extra));
}

/** Paths in the index, NUL-separated so spaces and quotes are safe. */
async function stagedPaths(root: string): Promise<string[]> {
  const { stdout } = await runGit(['diff', '--cached', '--name-only', '--no-renames', '-z'], {
    context: workspaceGitContext(root),
  });
  return stdout.split('\0').filter((entry) => entry.length > 0);
}

/**
 * The *changed* entries of the index or of a commit, with their resulting mode
 * and blob OID. Uses `--raw` so only the change set is compared — the rest of the
 * tree is not part of the review.
 *
 * `git diff --cached --raw` and `git diff-tree -r --raw` share the format:
 * `:oldmode newmode oldsha newsha status\0path\0`.
 */
async function changedEntries(
  root: string,
  args: string[],
): Promise<Map<string, { mode: string; oid: string }>> {
  // `--no-abbrev` is required: the default abbreviates OIDs to 7 characters.
  const { stdout } = await runGit([...args, '--raw', '--no-abbrev', '-z', '--no-renames'], {
    context: workspaceGitContext(root),
  });
  const parts = stdout.split('\0');
  const map = new Map<string, { mode: string; oid: string }>();

  for (let index = 0; index < parts.length; index += 1) {
    const meta = parts[index];
    if (!meta || !meta.startsWith(':')) continue;

    const fields = meta.slice(1).split(' ');
    const newMode = fields[1] ?? '';
    const newSha = fields[3] ?? '';
    const filePath = parts[index + 1];
    index += 1;

    if (!filePath) continue;

    // A deletion has a zero mode and a zero OID.
    const deleted = newMode === '000000' || /^0+$/.test(newSha);
    map.set(filePath, deleted ? { mode: '000000', oid: '' } : { mode: newMode, oid: newSha });
  }

  return map;
}

/**
 * D5-R1: the staged tree and the committed tree must be the reviewed content —
 * same paths, same blob OIDs, same modes. Path names alone would let a file be
 * swapped for different content between review and commit.
 */
function verifyAgainstReview(
  entries: Map<string, { mode: string; oid: string }>,
  reviewed: ReviewedFile[],
  label: 'index' | 'commit',
): void {
  const mismatched: string[] = [];
  const missing: string[] = [];
  const unexpected: string[] = [];

  const expected = new Map(reviewed.map((file) => [file.path, file]));

  for (const file of reviewed) {
    const entry = entries.get(file.path);

    if (file.oid === null) {
      // A reviewed deletion must be a deletion in the change set.
      if (entry && entry.oid !== '') unexpected.push(file.path);
      else if (!entry) missing.push(file.path);
      continue;
    }

    if (!entry) {
      missing.push(file.path);
      continue;
    }

    if (entry.oid !== file.oid || entry.mode !== file.mode) mismatched.push(file.path);
  }

  for (const filePath of entries.keys()) {
    if (!expected.has(filePath)) unexpected.push(filePath);
  }

  if (mismatched.length > 0 || missing.length > 0 || unexpected.length > 0) {
    throw new ApiError(
      'CONFLICT',
      `The ${label} does not match the reviewed content. Refresh the changes and review again.`,
      {
        stage: 'validate',
        ...(mismatched.length ? { changed: mismatched.slice(0, 20) } : {}),
        ...(missing.length ? { missing: missing.slice(0, 20) } : {}),
        ...(unexpected.length ? { unexpected: unexpected.slice(0, 20) } : {}),
      },
    );
  }
}

/**
 * D5: a commit must contain exactly the reviewed paths.
 *
 * `git commit` commits the whole index, so a file the operator staged earlier
 * would silently ship. This refuses before anything is mutated.
 */
async function assertNoUnrelatedStaged(root: string, reviewed: Set<string>): Promise<void> {
  const staged = await stagedPaths(root);
  const unrelated = staged.filter((entry) => !reviewed.has(entry));

  if (unrelated.length > 0) {
    throw new ApiError(
      'CONFLICT',
      'Unrelated staged changes would be included in the commit. Unstage them and review again.',
      { stage: 'validate', paths: unrelated.slice(0, 20) },
    );
  }
}

/**
 * Stage exactly the reviewed paths.
 *
 * A path that exists is added. A tracked path that is gone stages its deletion. A
 * path gone from both — what `git mv` leaves behind — is already staged and must
 * not be passed to `git add`, which would fail with "pathspec did not match".
 */
async function stageReviewedPaths(root: string, reviewedPaths: string[]): Promise<void> {
  const stageable: string[] = [];

  for (const relative of reviewedPaths) {
    if (fs.existsSync(path.join(root, relative))) {
      stageable.push(relative);
      continue;
    }

    const { exitCode } = await runGitRaw(['ls-files', '--error-unmatch', '--', relative], {
      context: workspaceGitContext(root),
    });

    if (exitCode === 0) stageable.push(relative);
  }

  if (stageable.length > 0) {
    await runGit(['add', '-A', '--', ...stageable], { context: workspaceGitContext(root) });
  }
}

/** The index captured as a tree object, so `read-tree` can restore it exactly. */
async function captureIndexTree(root: string): Promise<string> {
  try {
    const { stdout } = await runGit(['write-tree'], { context: workspaceGitContext(root) });
    return stdout.trim();
  } catch {
    throw new ApiError(
      'CONFLICT',
      'Some files still have merge conflicts. Resolve them before shipping.',
      { stage: 'validate' },
    );
  }
}

/** The commit SHA the remote branch points at, or null when it does not exist. */
function singleRefPushArgs(remoteUrl: string, refspec: string): string[] {
  return ['push', '--no-follow-tags', '--recurse-submodules=no', remoteUrl, refspec];
}

function gitCredential(
  githubPat: string,
  remoteUrl: string,
  allowLocalTransport: boolean,
): { githubPat: string; remoteUrl: string; allowLocalTransport?: true } {
  return {
    githubPat,
    remoteUrl,
    ...(allowLocalTransport ? { allowLocalTransport: true as const } : {}),
  };
}

function invalidRemoteReference(): ApiError {
  return new ApiError('UPSTREAM_ERROR', 'Could not verify the remote branch.', {
    stage: 'push',
    retryable: true,
  });
}

/**
 * A-R9/A-R12: explicit `git ls-remote` response grammar. Genuinely empty stdout
 * is absence. Otherwise exactly one `<object-id>\trefs/heads/<branch>` record is
 * accepted, optionally terminated by one LF or CRLF. Blank records, extra line
 * endings, duplicates, extra fields and malformed records are rejected.
 */
function parseRemoteReferenceOutput(stdout: string, expectedRef: string): string | null {
  if (stdout === '') return null;

  let record = stdout;
  if (record.endsWith('\r\n')) record = record.slice(0, -2);
  else if (record.endsWith('\n')) record = record.slice(0, -1);

  if (record.includes('\n') || record.includes('\r')) throw invalidRemoteReference();

  const fields = record.split('\t');
  if (fields.length !== 2) throw invalidRemoteReference();

  const [rawOid, ref] = fields;
  const oid = parseGitObjectId(rawOid);
  if (!oid || ref !== expectedRef) throw invalidRemoteReference();
  return oid;
}

async function remoteBranchSha(
  root: string,
  pat: string,
  branch: string,
  remoteUrl: string,
  allowLocalTransport: boolean,
): Promise<string | null> {
  const { stdout } = await runGit(['ls-remote', remoteUrl, `refs/heads/${branch}`], {
    context: workspaceGitContext(root),
    timeoutMs: 60_000,
    credential: gitCredential(pat, remoteUrl, allowLocalTransport),
  });

  return parseRemoteReferenceOutput(stdout, `refs/heads/${branch}`);
}

/**
 * D5-R3: what the remote actually holds. A failed lookup is *unknown*, never
 * "absent" — treating it as absent would roll back a push that may have landed.
 */
type RemoteOutcome = 'matches' | 'absent' | 'different' | 'unknown';

export async function resolveRemoteOutcome(
  root: string,
  pat: string,
  branch: string,
  commitSha: string,
  remoteUrl: string,
  allowLocalTransport = false,
): Promise<RemoteOutcome> {
  try {
    const sha = await remoteBranchSha(root, pat, branch, remoteUrl, allowLocalTransport);
    if (!sha) return 'absent';
    const expected = parseGitObjectId(commitSha);
    if (!expected) return 'unknown';
    return sha === expected ? 'matches' : 'different';
  } catch {
    return 'unknown';
  }
}

/**
 * D5-R19B: an unknown push later confirmed absent. The commit was verified before
 * the push, so re-pushing that exact SHA is not a blind retry — but the local
 * branch must still point at it, otherwise the identity is gone.
 */
async function repushVerifiedCommit(input: {
  root: string;
  pat: string;
  branch: string;
  commitSha: string;
  remoteUrl: string;
  allowLocalTransport: boolean;
}): Promise<'pushed' | 'missing' | 'failed'> {
  const local = await runGit(['rev-parse', `refs/heads/${input.branch}`], {
    context: workspaceGitContext(input.root),
  }).catch(() => null);

  if (!local || local.stdout.trim() !== input.commitSha) return 'missing';

  try {
    await runGit(
      singleRefPushArgs(input.remoteUrl, `${input.commitSha}:refs/heads/${input.branch}`),
      {
        context: workspaceGitContext(input.root),
        timeoutMs: pushTimeoutMs,
        credential: gitCredential(input.pat, input.remoteUrl, input.allowLocalTransport),
      },
    );

    return 'pushed';
  } catch {
    return 'failed';
  }
}

interface ExistingPullRequest {
  number: number;
  url: string;
  headSha: string | null;
}

interface ValidatedPullRequestIdentity {
  number: number;
  url: string;
  headSha: string;
  headBranch: string;
  headRepo: string;
  baseBranch: string;
  baseRepo: string;
}

function invalidPullRequestLookup(): ApiError {
  return new ApiError('UPSTREAM_ERROR', 'GitHub returned an unexpected pull request response.', {
    stage: 'pull_request',
    retryable: true,
  });
}

function invalidPullRequestCreation(): ApiError {
  return new ApiError('UPSTREAM_ERROR', 'Could not verify the GitHub pull request response.', {
    stage: 'pull_request',
    retryable: true,
  });
}

function canonicalRepoFullNameMatches(
  value: unknown,
  canonical: CanonicalGitHubRepository,
): boolean {
  return typeof value === 'string' && value.toLowerCase() === canonical.key;
}

function objectRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

/**
 * A-R10/A-R12: shared runtime identity validation for PR lookup and creation
 * responses. Returns only trusted, canonical fields; malformed, missing,
 * conflicting, all-zero or ambiguous upstream values return null.
 */
function validatePullRequestIdentity(
  raw: unknown,
  canonical: CanonicalGitHubRepository,
  expected: { branch: string; base: string },
): ValidatedPullRequestIdentity | null {
  const entry = objectRecord(raw);
  if (!entry) return null;

  const number = entry.number;
  if (typeof number !== 'number' || !Number.isSafeInteger(number) || number <= 0) return null;

  const validatedUrl = validateGitHubPullRequestUrl(entry.html_url, canonical, number);
  if (!validatedUrl) return null;

  const head = objectRecord(entry.head);
  const base = objectRecord(entry.base);
  if (!head || !base) return null;

  const headSha = parseGitObjectId(head.sha);
  if (!headSha || head.ref !== expected.branch) return null;
  const headRepo = objectRecord(head.repo);
  if (!headRepo || !canonicalRepoFullNameMatches(headRepo.full_name, canonical)) return null;

  if (base.ref !== expected.base) return null;
  const baseRepo = objectRecord(base.repo);
  if (!baseRepo || !canonicalRepoFullNameMatches(baseRepo.full_name, canonical)) return null;

  return {
    number: validatedUrl.number,
    url: validatedUrl.url,
    headSha,
    headBranch: expected.branch,
    headRepo: canonical.key,
    baseBranch: expected.base,
    baseRepo: canonical.key,
  };
}

/**
 * D5: never create a second pull request for the same reviewed commit.
 *
 * A PR whose head is a different commit is a conflict — the remote branch has
 * moved, so the review no longer describes what would ship.
 */
async function findOpenPullRequest(input: {
  canonical: CanonicalGitHubRepository;
  branch: string;
  base: string;
  pat: string;
  commitSha: string;
}): Promise<ExistingPullRequest | null> {
  const { canonical } = input;
  const expectedCommit = parseGitObjectId(input.commitSha);
  if (!expectedCommit) throw invalidPullRequestLookup();

  const query = `state=open&head=${encodeURIComponent(`${canonical.owner}:${input.branch}`)}&base=${encodeURIComponent(input.base)}`;

  const response = await fetch(
    `https://api.github.com/repos/${canonical.owner}/${canonical.name}/pulls?${query}`,
    { headers: githubHeaders(input.pat), redirect: 'error' },
  );

  if (!response.ok) {
    throw new ApiError('UPSTREAM_ERROR', 'Could not check for an existing pull request.', {
      status: response.status,
    });
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw invalidPullRequestLookup();
  }

  if (!Array.isArray(payload)) throw invalidPullRequestLookup();
  if (payload.length === 0) return null;
  if (payload.length > 1) throw invalidPullRequestLookup();

  const identity = validatePullRequestIdentity(payload[0], canonical, {
    branch: input.branch,
    base: input.base,
  });
  if (!identity) throw invalidPullRequestLookup();

  if (identity.headSha === expectedCommit) {
    return { number: identity.number, url: identity.url, headSha: identity.headSha };
  }

  throw new ApiError(
    'CONFLICT',
    'A pull request already exists for this branch with a different commit. Review again.',
    { pr_url: identity.url, stage: 'pull_request' },
  );
}

async function createPullRequest(input: {
  canonical: CanonicalGitHubRepository;
  branch: string;
  base: string;
  pat: string;
  commitSha: string;
  title: string;
  body: string;
}): Promise<ExistingPullRequest> {
  const { canonical } = input;
  const response = await fetch(
    `https://api.github.com/repos/${canonical.owner}/${canonical.name}/pulls`,
    {
      method: 'POST',
      headers: githubHeaders(input.pat),
      body: JSON.stringify({
        title: input.title,
        head: input.branch,
        // The workspace's default branch, never the checkout (A2).
        base: input.base,
        body: input.body,
      }),
      redirect: 'error',
    },
  );

  if (!response.ok) {
    throw new ApiError('UPSTREAM_ERROR', 'GitHub rejected the pull request.', {
      status: response.status,
    });
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw invalidPullRequestCreation();
  }

  const identity = validatePullRequestIdentity(payload, canonical, {
    branch: input.branch,
    base: input.base,
  });
  if (!identity) throw invalidPullRequestCreation();

  const expectedCommit = parseGitObjectId(input.commitSha);
  if (!expectedCommit || identity.headSha !== expectedCommit) {
    throw invalidPullRequestCreation();
  }

  return { number: identity.number, url: identity.url, headSha: identity.headSha };
}

async function openOrReconcilePullRequest(input: {
  canonical: CanonicalGitHubRepository;
  branch: string;
  base: string;
  pat: string;
  commitSha: string;
  title: string;
  body: string;
}): Promise<{ pr: ExistingPullRequest; reconciled: boolean }> {
  const existing = await findOpenPullRequest(input);
  if (existing) return { pr: existing, reconciled: true };

  return { pr: await createPullRequest(input), reconciled: false };
}

/**
 * Ship exactly the reviewed snapshot.
 *
 * Stages: validate → prepare → stage → commit → push → pull_request → record.
 * A failure before the push restores the checkout and the operator's index; a
 * failure after it keeps the pushed branch and returns enough to finish the PR
 * without committing or pushing again.
 */
export async function shipPullRequest(
  input: ShipPullRequestInput,
  dependencies: ShipDependencies = {},
): Promise<ShippedPullRequest> {
  const branchCheck = branchNameSchema.safeParse(input.branchName);
  if (!branchCheck.success) {
    throw new ApiError('VALIDATION_ERROR', 'Enter a valid branch name.', {
      field: 'branch_name',
    });
  }

  if (inFlight.has(input.workspaceId)) {
    throw new ApiError('CONFLICT', 'A shipping operation is already running for this workspace.', {
      stage: 'validate',
      retryable: true,
    });
  }

  inFlight.add(input.workspaceId);

  try {
    const canonical = parseCanonicalGitHubRepo(input.repoUrl);
    const remoteUrl = resolveGitRemoteUrl(canonical, dependencies);
    const allowLocalTransport = dependencies.remoteUrl !== undefined;
    const { owner, name } = canonical;

    // SEC-02: verify the workspace's own remote config matches the approved
    // repository before any pending/recovery path or mutation can run.
    await assertApprovedWorkspaceRemote(input.root, canonical);

    const key = pendingKey(input.workspaceId, input.branchName);
    const pending = pendingShips.get(key);

    if (pending && pending.repoKey !== canonical.key) {
      throw new ApiError(
        'CONFLICT',
        'The pending shipping operation belongs to a different repository. Refresh and review again.',
        safeDetails({
          stage: 'validate',
          branch_name: input.branchName,
          commit_sha: null,
          snapshot_id: input.snapshotId,
          retryable: false,
        }),
      );
    }

    /**
     * D5-R27: a conflicted operation stays non-retryable for this request,
     * whatever the remote looks like now. The guard runs *before* reconciliation,
     * so an unavailable remote cannot turn it into "unknown, retryable" and a
     * branch that later matches our commit cannot slip through to PR creation.
     */
    if (pending && pending.snapshotId === input.snapshotId && pending.pushState === 'conflicted') {
      throw new ApiError(
        'CONFLICT',
        'This operation conflicted with a different remote commit. Refresh and review again.',
        safeDetails({
          stage: 'push',
          branch_name: input.branchName,
          commit_sha: null,
          snapshot_id: input.snapshotId,
          retryable: false,
        }),
      );
    }

    // D5: the reviewed commit is already on the remote — finish the PR only.
    if (pending && pending.snapshotId === input.snapshotId) {
      const outcome = await resolveRemoteOutcome(
        input.root,
        input.githubPat,
        input.branchName,
        pending.commitSha,
        remoteUrl,
        allowLocalTransport,
      );

      if (outcome !== 'matches') {
        if (outcome === 'absent' && pending.pushState === 'conflicted') {
          // D5-R27: a known different remote commit permanently forbids an
          // automatic re-push for this operation, even after the branch vanishes.
          throw new ApiError(
            'CONFLICT',
            'This operation conflicted with a different remote commit. Refresh and review again.',
            safeDetails({
              stage: 'push',
              branch_name: input.branchName,
              commit_sha: null,
              snapshot_id: input.snapshotId,
              retryable: false,
            }),
          );
        }

        if (outcome === 'absent' && pending.pushState === 'confirmed') {
          // A confirmed push whose branch has since disappeared is a different
          // state: never recreate it automatically.
          throw new ApiError(
            'CONFLICT',
            'The pushed branch was deleted on GitHub. Refresh and review again.',
            safeDetails({
              stage: 'push',
              branch_name: input.branchName,
              commit_sha: null,
              snapshot_id: input.snapshotId,
              retryable: false,
            }),
          );
        }

        if (outcome === 'absent') {
          const restored = await repushVerifiedCommit({
            root: input.root,
            pat: input.githubPat,
            branch: input.branchName,
            commitSha: pending.commitSha,
            remoteUrl,
            allowLocalTransport,
          });

          if (restored === 'pushed') {
            /**
             * D5-R27: the re-push confirmed the remote, so the operation is
             * confirmed from here on. Without this the next retry would treat a
             * deleted branch as "never pushed" and push it again.
             */
            pending.pushState = 'confirmed';
          } else {
            throw new ApiError(
              'CONFLICT',
              restored === 'missing'
                ? 'The preserved commit is no longer on the branch — refresh and review again'
                : 'The commit could not be pushed again — retry when the remote is reachable',
              safeDetails({
                stage: 'push',
                branch_name: input.branchName,
                commit_sha: restored === 'missing' ? null : pending.commitSha,
                snapshot_id: input.snapshotId,
                retryable: restored === 'failed',
              }),
            );
          }
        } else {
          // A known different commit invalidates automatic re-push from now on.
          if (outcome === 'different') pending.pushState = 'conflicted';

          throw new ApiError(
            'CONFLICT',
            outcome === 'unknown'
              ? 'The remote branch could not be checked — retry when the remote is reachable'
              : 'The remote branch no longer matches the reviewed commit — refresh and review again',
            safeDetails({
              stage: 'push',
              branch_name: input.branchName,
              commit_sha: pending.commitSha,
              snapshot_id: input.snapshotId,
              retryable: outcome === 'unknown',
            }),
          );
        }
      }

      /**
       * D5-R27: remote verification matched, so the push is confirmed — record
       * that *before* the PR step. A later retry that finds the branch deleted
       * must conflict, not re-push. A conflicted operation never reaches here.
       */
      pending.pushState = 'confirmed';

      // D5-R2: awaited inside the guarded operation, so the lock is held through
      // the PR lookup, creation, reconciliation and recording.
      return await finishShip({
        workspaceId: input.workspaceId,
        sessionId: input.sessionId ?? null,
        root: input.root,
        canonical,
        branch: input.branchName,
        base: pending.baseBranch,
        commitSha: pending.commitSha,
        snapshotId: input.snapshotId,
        pat: input.githubPat,
        title: input.prTitle,
        body: input.prBody,
      });
    }

    /**
     * D5-R13: durable recovery after a restart. Only a row that matches this
     * workspace, branch, snapshot and commit may authorise it, and the remote must
     * still point at that commit. A legacy row with a NULL snapshot never does.
     */
    const stored = findPullRequestBySnapshot(input.workspaceId, input.branchName, input.snapshotId);

    if (
      !pending &&
      stored &&
      stored.snapshot_id !== null &&
      stored.snapshot_id === input.snapshotId &&
      stored.commit_sha.length > 0
    ) {
      const outcome = await resolveRemoteOutcome(
        input.root,
        input.githubPat,
        input.branchName,
        stored.commit_sha,
        remoteUrl,
        allowLocalTransport,
      );

      // D5-R25: a durable row only exists for a push the remote confirmed, so an
      // absent branch means it was deleted later — never recreate it.
      const recoverable = outcome === 'matches';

      if (recoverable) {
        pendingShips.set(key, {
          workspaceId: input.workspaceId,
          repoKey: canonical.key,
          snapshotId: input.snapshotId,
          branchName: input.branchName,
          commitSha: stored.commit_sha,
          baseBranch: input.baseBranch,
          owner,
          name,
          pushState: 'confirmed',
        });

        return await finishShip({
          workspaceId: input.workspaceId,
          sessionId: input.sessionId ?? null,
          root: input.root,
          canonical,
          branch: input.branchName,
          base: input.baseBranch,
          commitSha: stored.commit_sha,
          snapshotId: input.snapshotId,
          pat: input.githubPat,
          title: input.prTitle,
          body: input.prBody,
          recordId: stored.id,
        });
      }

      throw new ApiError(
        'CONFLICT',
        outcome === 'unknown'
          ? 'The remote branch could not be checked — retry when the remote is reachable'
          : 'The stored recovery no longer matches the remote — refresh and review again',
        safeDetails({
          stage: 'push',
          branch_name: input.branchName,
          commit_sha: stored.commit_sha,
          snapshot_id: input.snapshotId,
          retryable: outcome === 'unknown',
        }),
      );
    }

    const review = await reviewWorkspace(input.workspaceId, input.root);
    const current = review.preview;

    if (current.truncated) {
      throw new ApiError(
        'CONFLICT',
        'The review is incomplete. Remove some changes and try again.',
        {
          stage: 'validate',
        },
      );
    }

    if (current.snapshot_id === null || current.files.length === 0) {
      throw new ApiError('CONFLICT', 'There are no changes to ship.', {
        stage: 'validate',
      });
    }

    if (current.snapshot_id !== input.snapshotId) {
      throw new ApiError(
        'CONFLICT',
        'The review is out of date. Refresh the changes and try again.',
        {
          stage: 'validate',
          expected: current.snapshot_id,
          provided: input.snapshotId,
        },
      );
    }

    const reviewedPaths = review.reviewed.map((file) => file.path);
    const reviewed = new Set(reviewedPaths);

    await assertNoUnrelatedStaged(input.root, reviewed);

    const indexTree = await captureIndexTree(input.root);
    const originalHead = review.head;
    const originalBranch = review.branch;

    let created = false;
    let committed = false;
    let commitSha = '';
    /**
     * D5-R11: a commit SHA proves a commit exists, not that a push was tried.
     * Remote reconciliation is only meaningful after an actual push attempt.
     */
    let pushAttempted = false;

    try {
      await runGit(['checkout', '-b', input.branchName, '--'], {
        context: workspaceGitContext(input.root),
      });
      created = true;

      await stageReviewedPaths(input.root, reviewedPaths);

      // D5-R1: content and mode, not just paths.
      verifyAgainstReview(
        await changedEntries(input.root, ['diff', '--cached']),
        review.reviewed,
        'index',
      );

      await runGit(
        [
          '-c',
          `user.name=${BOT_NAME}`,
          '-c',
          `user.email=${BOT_EMAIL}`,
          'commit',
          '-m',
          input.commitMessage,
        ],
        { context: workspaceGitContext(input.root) },
      );
      committed = true;

      const { stdout: shaOut } = await runGit(['rev-parse', 'HEAD'], {
        context: workspaceGitContext(input.root),
      });
      commitSha = shaOut.trim();

      verifyAgainstReview(
        await changedEntries(input.root, ['diff-tree', '--no-commit-id', '-r', commitSha]),
        review.reviewed,
        'commit',
      );

      // D5-R1: the commit must sit directly on the reviewed HEAD.
      const { stdout: parentOut } = await runGit(['rev-parse', `${commitSha}^`], {
        context: workspaceGitContext(input.root),
      });
      if (parentOut.trim() !== originalHead) {
        throw new ApiError(
          'CONFLICT',
          'The commit parent is not the reviewed HEAD — review again',
          {
            stage: 'validate',
          },
        );
      }

      // Push the verified SHA, never the mutable HEAD.
      pushAttempted = true;
      await runGit(singleRefPushArgs(remoteUrl, `${commitSha}:refs/heads/${input.branchName}`), {
        context: workspaceGitContext(input.root),
        timeoutMs: pushTimeoutMs,
        credential: gitCredential(input.githubPat, remoteUrl, allowLocalTransport),
      });
    } catch (error) {
      /**
       * D5-R11: restore the checkout and the index, then verify the restoration.
       * Failures are reported, never swallowed.
       */
      const rollback = async (): Promise<string[]> => {
        const problems: string[] = [];

        if (committed) {
          await runGit(['reset', '--mixed', originalHead], {
            context: workspaceGitContext(input.root),
          }).catch(() => {
            problems.push('reset');
          });
        }

        await runGit(['read-tree', indexTree], { context: workspaceGitContext(input.root) }).catch(
          () => {
            problems.push('index');
          },
        );

        if (created) {
          await runGit(['checkout', originalBranch, '--'], {
            context: workspaceGitContext(input.root),
          }).catch(() => {
            problems.push('checkout');
          });
          await runGit(['branch', '-D', '--', input.branchName], {
            context: workspaceGitContext(input.root),
          }).catch(() => {
            problems.push('branch');
          });
        }

        const headNow = (
          await runGit(['rev-parse', 'HEAD'], { context: workspaceGitContext(input.root) }).catch(
            () => null,
          )
        )?.stdout.trim();
        const branchNow = (
          await runGit(['rev-parse', '--abbrev-ref', 'HEAD'], {
            context: workspaceGitContext(input.root),
          }).catch(() => null)
        )?.stdout.trim();
        // D5-R14: the index content matters as much as the branch.
        const treeNow = (
          await runGit(['write-tree'], { context: workspaceGitContext(input.root) }).catch(
            () => null,
          )
        )?.stdout.trim();

        if (headNow !== originalHead) problems.push('head');
        if (branchNow !== originalBranch) problems.push('branch-now');
        if (treeNow !== indexTree) problems.push('index-content');

        return problems;
      };

      /**
       * D5-R11: no push was attempted, so there is nothing to reconcile and no
       * recovery state to create. A verification failure is a pre-push rollback.
       */
      if (!pushAttempted) {
        const problems = await rollback();

        if (error instanceof ApiError && error.code === 'CONFLICT') {
          throw new ApiError('CONFLICT', error.message, {
            ...(error.details ?? {}),
            ...(problems.length > 0 ? { rollback: 'incomplete', steps: problems } : {}),
          });
        }

        throw shipFailure(
          {
            stage: 'commit',
            branch_name: input.branchName,
            commit_sha: commitSha || null,
            snapshot_id: input.snapshotId,
            retryable: true,
          },
          problems.length === 0
            ? 'The commit could not be created. Your changes are still in the workspace.'
            : 'The commit failed and the workspace could not be fully restored — check the checkout before retrying.',
          problems.length > 0 ? { rollback: 'incomplete', steps: problems } : {},
        );
      }

      /**
       * D5-R3: a failed push is not necessarily a failed push. Only a *confirmed
       * absent* remote may be rolled back; an unknown or different remote keeps
       * the commit and the recovery identity.
       */
      const outcome = commitSha
        ? await resolveRemoteOutcome(
            input.root,
            input.githubPat,
            input.branchName,
            commitSha,
            remoteUrl,
            allowLocalTransport,
          )
        : 'absent';

      if (outcome === 'matches') {
        // The push landed; continue to the pull request below.
      } else if (outcome === 'unknown' || outcome === 'different') {
        pendingShips.set(key, {
          workspaceId: input.workspaceId,
          repoKey: canonical.key,
          snapshotId: input.snapshotId,
          branchName: input.branchName,
          commitSha,
          baseBranch: input.baseBranch,
          owner,
          name,
          pushState: outcome === 'different' ? 'conflicted' : 'unknown',
        });

        throw new ApiError(
          'CONFLICT',
          outcome === 'unknown'
            ? 'Could not confirm whether the branch was pushed. The branch and commit are still saved. Try again when GitHub is reachable.'
            : 'The remote branch points at a different commit. Review again before shipping.',
          safeDetails({
            stage: 'push',
            branch_name: input.branchName,
            commit_sha: commitSha || null,
            snapshot_id: input.snapshotId,
            retryable: outcome === 'unknown',
          }),
        );
      } else {
        const problems = await rollback();

        // D5-R4/R14: a review mismatch stays a 409, and an incomplete rollback
        // is reported with it rather than dropped.
        if (error instanceof ApiError && error.code === 'CONFLICT') {
          throw new ApiError('CONFLICT', error.message, {
            ...(error.details ?? {}),
            ...(problems.length > 0 ? { rollback: 'incomplete', steps: problems } : {}),
          });
        }

        throw shipFailure(
          {
            stage: 'push',
            branch_name: input.branchName,
            // The commit was rolled back, so there is nothing on the remote to
            // point at. Reporting the SHA here would tell the UI a branch exists.
            commit_sha: null,
            snapshot_id: input.snapshotId,
            retryable: true,
          },
          problems.length === 0
            ? 'The branch could not be pushed. Your changes are still in the workspace.'
            : 'The branch could not be pushed and the workspace could not be fully restored — check the checkout before retrying.',
          problems.length > 0 ? { rollback: 'incomplete', steps: problems } : {},
        );
      }
    }

    // Push confirmed (or reconciled): record it so a PR retry never re-commits.
    pendingShips.set(key, {
      workspaceId: input.workspaceId,
      repoKey: canonical.key,
      snapshotId: input.snapshotId,
      branchName: input.branchName,
      commitSha,
      baseBranch: input.baseBranch,
      owner,
      name,
      pushState: 'confirmed',
    });

    const recordId = randomUUID();

    try {
      insertPullRequest({
        id: recordId,
        workspace_id: input.workspaceId,
        session_id: input.sessionId ?? null,
        branch_name: input.branchName,
        commit_sha: commitSha,
        snapshot_id: input.snapshotId,
        pr_number: null,
        pr_url: null,
        title: input.prTitle,
      });
    } catch {
      // D5-R7: the push is real; keep the recovery identity and let a retry record it.
      throw shipFailure(
        {
          stage: 'record',
          branch_name: input.branchName,
          commit_sha: commitSha,
          snapshot_id: input.snapshotId,
          retryable: true,
        },
        'The branch was pushed but the shipping record could not be saved — retry to finish it',
      );
    }

    // Leave the checkout on the default branch so the next diff is clean.
    await runGit(['checkout', input.baseBranch, '--'], {
      context: workspaceGitContext(input.root),
    }).catch(() => undefined);

    return await finishShip({
      workspaceId: input.workspaceId,
      sessionId: input.sessionId ?? null,
      root: input.root,
      canonical,
      branch: input.branchName,
      base: input.baseBranch,
      commitSha,
      snapshotId: input.snapshotId,
      pat: input.githubPat,
      title: input.prTitle,
      body: input.prBody,
      recordId,
    });
  } finally {
    inFlight.delete(input.workspaceId);
  }
}

/**
 * Create (or reconcile) the pull request for a commit that is already pushed, and
 * attach it to the pending record. On failure the pending record and the
 * in-process state survive, so the same request can be retried safely.
 */
async function finishShip(input: {
  workspaceId: string;
  sessionId: string | null;
  root: string;
  canonical: CanonicalGitHubRepository;
  branch: string;
  base: string;
  commitSha: string;
  snapshotId: string;
  pat: string;
  title: string;
  body: string;
  recordId?: string;
}): Promise<ShippedPullRequest> {
  const key = pendingKey(input.workspaceId, input.branch);

  /**
   * D5-R24: resolve the record for *this shipment* — pending or already
   * finalized. A retry after the PR was recorded (for example when only the
   * checkout failed) must reuse it rather than insert a second row, and an
   * explicit record id must not skip that check.
   */
  const existing = findPullRequestForCommit(
    input.workspaceId,
    input.branch,
    input.commitSha,
    input.snapshotId,
  );

  let recordId = existing?.id ?? input.recordId;
  let reconciled = false;
  let pr: ExistingPullRequest | null = null;

  if (existing && (existing.pr_number !== null || existing.pr_url !== null)) {
    const validated =
      existing.pr_number !== null && existing.pr_url !== null
        ? validateGitHubPullRequestUrl(existing.pr_url, input.canonical, existing.pr_number)
        : null;
    if (!validated) {
      throw new ApiError(
        'CONFLICT',
        'The stored pull request record is invalid — refresh and review again',
        safeDetails({
          stage: 'pull_request',
          branch_name: input.branch,
          commit_sha: input.commitSha,
          snapshot_id: input.snapshotId,
          retryable: false,
        }),
      );
    }
    pr = { number: validated.number, url: validated.url, headSha: input.commitSha };
    reconciled = true;
  }

  if (!recordId) {
    recordId = randomUUID();

    try {
      insertPullRequest({
        id: recordId,
        workspace_id: input.workspaceId,
        session_id: input.sessionId,
        branch_name: input.branch,
        commit_sha: input.commitSha,
        snapshot_id: input.snapshotId,
        pr_number: null,
        pr_url: null,
        title: input.title,
      });
    } catch {
      throw shipFailure(
        {
          stage: 'record',
          branch_name: input.branch,
          commit_sha: input.commitSha,
          snapshot_id: input.snapshotId,
          retryable: true,
        },
        'The branch was pushed but the shipping record could not be saved — retry to finish it',
      );
    }
  }

  if (!pr) {
    try {
      const opened = await openOrReconcilePullRequest({
        canonical: input.canonical,
        branch: input.branch,
        base: input.base,
        pat: input.pat,
        commitSha: input.commitSha,
        title: input.title,
        body: input.body,
      });

      pr = opened.pr;
      reconciled = opened.reconciled;
    } catch (error) {
      if (error instanceof ApiError && error.code === 'CONFLICT') {
        const validatedConflictUrl = validateGitHubPullRequestUrl(
          error.details?.pr_url,
          input.canonical,
        );
        throw new ApiError('CONFLICT', error.message, {
          ...safeDetails({
            stage: 'pull_request',
            branch_name: input.branch,
            commit_sha: input.commitSha,
            snapshot_id: input.snapshotId,
            retryable: false,
          }),
          ...(validatedConflictUrl ? { pr_url: validatedConflictUrl.url } : {}),
        });
      }

      throw shipFailure(
        {
          stage: 'pull_request',
          branch_name: input.branch,
          commit_sha: input.commitSha,
          snapshot_id: input.snapshotId,
          retryable: true,
        },
        'The branch was pushed but the pull request could not be created — retry to finish it',
      );
    }

    try {
      attachPullRequestPr(recordId, pr.number, pr.url);
    } catch {
      // D5-R7: the PR exists; a retry reconciles it and retries the record update.
      throw shipFailure(
        {
          stage: 'record',
          branch_name: input.branch,
          commit_sha: input.commitSha,
          snapshot_id: input.snapshotId,
          retryable: true,
        },
        'The pull request exists but the shipping record could not be updated — retry to finish it',
        { pr_url: pr.url },
      );
    }
  }

  /**
   * D5-R19A: a recovery path can finish with the feature branch still checked
   * out. Return to the base branch and verify it, rather than swallowing the
   * result — a later PR must never inherit this branch's changes.
   */
  const currentBranch = (
    await runGit(['rev-parse', '--abbrev-ref', 'HEAD'], {
      context: workspaceGitContext(input.root),
    }).catch(() => null)
  )?.stdout.trim();

  if (currentBranch !== input.base) {
    await runGit(['checkout', input.base, '--'], {
      context: workspaceGitContext(input.root),
    }).catch(() => undefined);

    const restored = (
      await runGit(['rev-parse', '--abbrev-ref', 'HEAD'], {
        context: workspaceGitContext(input.root),
      }).catch(() => null)
    )?.stdout.trim();

    if (restored !== input.base) {
      throw shipFailure(
        {
          stage: 'record',
          branch_name: input.branch,
          commit_sha: input.commitSha,
          snapshot_id: input.snapshotId,
          retryable: true,
        },
        'The pull request exists but the workspace could not be returned to the default branch — retry to finish it',
        { pr_url: pr.url },
      );
    }
  }

  pendingShips.delete(key);

  return {
    record_id: recordId,
    branch_name: input.branch,
    commit_sha: input.commitSha,
    pr_number: pr.number,
    pr_url: pr.url,
    reconciled,
  };
}
