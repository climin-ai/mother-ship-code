import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ApiError, PROTECTED_PATH_SEGMENTS } from '@mothership/shared';
import { assertInsideWorkspaces, runGit, runGitRaw } from './git.service.js';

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
  return relativePath
    .split('/')
    .some((segment) =>
      PROTECTED_PATH_SEGMENTS.some(
        (protectedName) => segment === protectedName || segment.startsWith(`${protectedName}.`),
      ),
    );
}

/** Content hash of a reviewed file. Deleted files hash a fixed marker. */
function hashFile(absolutePath: string): string {
  try {
    const content = fs.readFileSync(absolutePath);
    return createHash('sha256').update(content).digest('hex');
  } catch {
    return 'deleted';
  }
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
  const { stdout } = await runGit(['status', '--porcelain=v1', '-uall', '--no-renames'], {
    cwd: root,
  });

  const entries: StatusEntry[] = [];

  for (const line of stdout.split('\n')) {
    if (line.trim().length === 0) continue;

    const index = line[0] ?? ' ';
    const worktree = line[1] ?? ' ';
    const filePath = line.slice(3).trim();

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
async function diffForFile(root: string, entry: StatusEntry): Promise<string> {
  if (entry.status === 'A') {
    // Untracked files are invisible to `git diff HEAD`, so diff them against
    // /dev/null instead. This exits 1 whenever differences exist, hence raw.
    const { stdout } = await runGitRaw(
      ['diff', '--no-color', '--no-index', '--', '/dev/null', entry.path],
      { cwd: root },
    );
    return stdout;
  }

  const { stdout } = await runGitRaw(['diff', '--no-color', 'HEAD', '--', entry.path], {
    cwd: root,
  });
  return stdout;
}

function countChanges(diff: string): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;

  for (const line of diff.split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++')) additions += 1;
    else if (line.startsWith('-') && !line.startsWith('---')) deletions += 1;
  }

  return { additions, deletions };
}

/** Stable hash of everything the operator is about to ship. */
function buildSnapshotId(
  workspaceId: string,
  head: string,
  files: Array<{ path: string; status: string; hash: string }>,
): string {
  const canonical = JSON.stringify({
    workspace: workspaceId,
    head,
    files: [...files].sort((a, b) => a.path.localeCompare(b.path)),
  });

  return createHash('sha256').update(canonical).digest('hex');
}

/**
 * Build the combined review: staged, unstaged and eligible new files against
 * HEAD. Lockfiles are collapsed after the snapshot is computed.
 */
export async function getDiff(workspaceId: string, root: string): Promise<DiffPreview> {
  assertInsideWorkspaces(root);

  const { stdout: headOut } = await runGit(['rev-parse', 'HEAD'], { cwd: root });
  const head = headOut.trim();

  const { stdout: branchOut } = await runGit(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: root });
  const branch = branchOut.trim();

  const changed = await listChangedFiles(root);

  if (changed.length === 0) {
    return {
      workspace_id: workspaceId,
      branch,
      files_changed: 0,
      additions: 0,
      deletions: 0,
      files: [],
      snapshot_id: null,
      truncated: false,
      diff: '',
    };
  }

  const files: DiffFileEntry[] = [];
  const hunks: string[] = [];

  for (const entry of changed) {
    const fileDiff = await diffForFile(root, entry);
    const { additions, deletions } = countChanges(fileDiff);
    const collapsed = COLLAPSIBLE_LOCKFILES.has(path.basename(entry.path));

    files.push({
      path: entry.path,
      status: entry.status,
      additions,
      deletions,
      collapsed,
      hash: hashFile(path.join(root, entry.path)),
    });

    // Collapsing keeps the file in the reviewed list but drops its hunks.
    if (!collapsed && fileDiff.length > 0) hunks.push(fileDiff);
  }

  // Snapshot covers every reviewed file, including collapsed lockfiles.
  const snapshotId = buildSnapshotId(workspaceId, head, files);

  let diff = hunks.join('\n');
  let truncated = false;

  if (Buffer.byteLength(diff, 'utf8') > DIFF_PREVIEW_MAX_BYTES) {
    // Never silently drop files to make a review shippable.
    diff = Buffer.from(diff, 'utf8').subarray(0, DIFF_PREVIEW_MAX_BYTES).toString('utf8');
    truncated = true;
  }

  return {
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
}

export interface ShippedPullRequest {
  branch_name: string;
  commit_sha: string;
  pr_number: number;
  pr_url: string;
}

/**
 * Ship exactly the reviewed snapshot.
 *
 * Every path and hash is revalidated first; a stale or incomplete review is a
 * 409 and nothing is staged.
 */
export async function shipPullRequest(input: ShipPullRequestInput): Promise<ShippedPullRequest> {
  const current = await getDiff(input.workspaceId, input.root);

  if (current.truncated) {
    throw new ApiError('CONFLICT', 'The review is incomplete — reduce the change set and retry');
  }

  if (current.snapshot_id === null || current.files.length === 0) {
    throw new ApiError('CONFLICT', 'Nothing to ship — the working tree is clean');
  }

  if (current.snapshot_id !== input.snapshotId) {
    throw new ApiError('CONFLICT', 'The review is out of date — refresh the diff and try again', {
      expected: current.snapshot_id,
      provided: input.snapshotId,
    });
  }

  const repo = /^https:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/i.exec(input.repoUrl);
  if (!repo?.[1] || !repo[2]) {
    throw new ApiError('VALIDATION_ERROR', 'Workspace repo_url is not a GitHub HTTPS URL');
  }

  const [, owner, name] = repo;

  /**
   * A2: every mutating step is tracked so a failure can restore the checkout.
   * Without this, a failed push left the repo on the new branch with the change
   * committed, the working tree looking clean, and a retry reporting
   * "Nothing to ship".
   */
  const originalBranch = current.branch;
  const reviewedPaths = current.files.map((file) => file.path);

  let created = false;
  let committed = false;
  let pushed = false;
  let commitSha = '';

  try {
    await runGit(['checkout', '-b', input.branchName], { cwd: input.root });
    created = true;

    // Stage only the reviewed paths — never `git add -A`.
    await runGit(['add', '--', ...reviewedPaths], { cwd: input.root });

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
      { cwd: input.root },
    );
    committed = true;

    const { stdout: shaOut } = await runGit(['rev-parse', 'HEAD'], { cwd: input.root });
    commitSha = shaOut.trim();

    const basic = Buffer.from(`x-access-token:${input.githubPat}`, 'utf8').toString('base64');
    await runGit(
      [
        '-c',
        `http.extraheader=Authorization: Basic ${basic}`,
        'push',
        'origin',
        `HEAD:refs/heads/${input.branchName}`,
      ],
      { cwd: input.root, timeoutMs: 120_000 },
    );
    pushed = true;
  } catch (error) {
    if (committed) {
      // Return the change to the index so the same snapshot can be retried.
      await runGit(['reset', '--soft', 'HEAD~1'], { cwd: input.root }).catch(() => undefined);
    }

    if (created) {
      await runGit(['checkout', originalBranch], { cwd: input.root }).catch(() => undefined);
      await runGit(['branch', '-D', input.branchName], { cwd: input.root }).catch(() => undefined);
    }

    if (pushed) {
      // Best effort: free the name so a retry can reuse it.
      const basic = Buffer.from(`x-access-token:${input.githubPat}`, 'utf8').toString('base64');
      await runGit(
        [
          '-c',
          `http.extraheader=Authorization: Basic ${basic}`,
          'push',
          'origin',
          '--delete',
          input.branchName,
        ],
        { cwd: input.root, timeoutMs: 60_000 },
      ).catch(() => undefined);
    }

    throw error;
  }

  // Success: leave the checkout on the default branch so the next diff is clean.
  await runGit(['checkout', input.baseBranch], { cwd: input.root }).catch(() => undefined);

  const response = await fetch(`https://api.github.com/repos/${owner}/${name}/pulls`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${input.githubPat}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'Content-Type': 'application/json',
      'User-Agent': 'mothership-code',
    },
    body: JSON.stringify({
      title: input.prTitle,
      head: input.branchName,
      // A2: the default branch, never the checkout. Using current.branch stacked
      // the second PR on top of the first feature branch.
      base: input.baseBranch,
      body: input.prBody,
    }),
  });

  if (!response.ok) {
    const detail = await response.text();
    throw new ApiError('UPSTREAM_ERROR', 'GitHub rejected the pull request', {
      status: response.status,
      detail: detail.slice(0, 500),
    });
  }

  const payload = (await response.json()) as { number?: number; html_url?: string };

  if (typeof payload.number !== 'number' || typeof payload.html_url !== 'string') {
    throw new ApiError('UPSTREAM_ERROR', 'GitHub returned an unexpected pull request payload');
  }

  return {
    branch_name: input.branchName,
    commit_sha: commitSha,
    pr_number: payload.number,
    pr_url: payload.html_url,
  };
}
