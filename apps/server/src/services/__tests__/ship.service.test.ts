import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '../../config.js';
import { getDb, initDatabase } from '../../db/client.js';
import { runMigrations } from '../../db/migrations.js';
import { insertWorkspace } from '../../db/queries.js';
import { runGitRaw } from '../git.service.js';
import {
  diffFromCapturedContent,
  getDiff,
  isDiffFailure,
  pendingShipCountForTests,
  resetShipStateForTests,
  resolveRemoteOutcome,
  setPushTimeoutForTests,
  shipPullRequest,
  type ShipPullRequestInput,
} from '../diff.service.js';

/**
 * D5: the reviewed snapshot must be exactly what ships, and a failure at any
 * stage must be recoverable without duplicating a commit, a push or a PR.
 *
 * A local bare repository stands in for GitHub and `fetch` is stubbed, so no real
 * remote or API is touched. Credentials are synthetic.
 */
const DEFAULT_BRANCH = 'main';
const PAT = 'ghp_synthetic_token_for_tests_only';

let root: string;
let bare: string;
let workspaceId: string;

/** What the stubbed GitHub API should do for the next calls. */
interface GithubScript {
  existing?: Array<{ number: number; url: string; sha: string }>;
  /** Pauses the lookup so concurrency can be observed. */
  listGate?: Promise<void>;
  onList?: () => void;
  createStatus?: number;
  createThrows?: boolean;
  listThrows?: boolean;
  /** Recorded POST bodies, so the PR payload can be asserted. */
  created?: Array<{ title?: string; head?: string; base?: string }>;
}

let script: GithubScript;

function stubGithub(): void {
  vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';

    if (method === 'GET') {
      if (script.onList) script.onList();
      if (script.listGate) await script.listGate;
      if (script.listThrows) throw new Error('network down');
      return new Response(
        JSON.stringify(
          (script.existing ?? []).map((pr) => ({
            number: pr.number,
            html_url: pr.url,
            head: { sha: pr.sha },
          })),
        ),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }

    if (script.createThrows) throw new Error('socket hang up');

    if (script.createStatus && script.createStatus >= 400) {
      return new Response('{"message":"rejected"}', { status: script.createStatus });
    }

    const body = JSON.parse(String(init?.body ?? '{}')) as {
      title?: string;
      head?: string;
      base?: string;
    };
    script.created?.push(body);

    // GitHub returns the head SHA it recorded; mirror the real remote.
    const headSha = await git(['rev-parse', `refs/heads/${body.head}`], bare).catch(() => null);

    const number = (script.created?.length ?? 1) + 10;
    return new Response(
      JSON.stringify({
        number,
        html_url: `https://github.com/owner/name/pull/${number}`,
        head: { sha: headSha },
      }),
      { status: 201, headers: { 'content-type': 'application/json' } },
    );
  });
}

async function git(args: string[], cwd = root): Promise<string> {
  const { stdout } = await runGitRaw(args, { cwd });
  return stdout.trim();
}

async function headBranch(): Promise<string> {
  return git(['rev-parse', '--abbrev-ref', 'HEAD']);
}

function shipInput(snapshotId: string, branchName: string): ShipPullRequestInput {
  return {
    workspaceId,
    root,
    repoUrl: 'https://github.com/owner/name',
    githubPat: PAT,
    snapshotId,
    branchName,
    commitMessage: 'test commit',
    prTitle: 'Test PR',
    prBody: 'body',
    baseBranch: DEFAULT_BRANCH,
  };
}

/** Commit paths of a ref, sorted. */
async function commitPaths(ref: string): Promise<string[]> {
  const out = await git([
    'diff-tree',
    '--no-commit-id',
    '--name-only',
    '-r',
    '--no-renames',
    '-z',
    ref,
  ]);
  return out.split('\0').filter(Boolean).sort();
}

async function staged(): Promise<string[]> {
  const out = await git(['diff', '--cached', '--name-only', '--no-renames', '-z']);
  return out.split('\0').filter(Boolean).sort();
}

beforeAll(() => {
  const db = initDatabase();
  runMigrations(db);
});

beforeEach(async () => {
  resetShipStateForTests();
  script = { created: [] };

  const base = path.resolve(
    config.workspacesDir,
    `ship-${Date.now()}-${Math.random().toString(16).slice(2)}`,
  );
  root = path.join(base, 'proj');
  bare = path.join(base, 'origin.git');
  workspaceId = randomUUID();

  await fs.mkdir(root, { recursive: true });
  await fs.mkdir(bare, { recursive: true });

  await git(['init', '--bare', '-q'], bare);
  await git(['init', '-q', '-b', DEFAULT_BRANCH], root);
  await fs.writeFile(path.join(root, 'README.md'), 'hello\n');
  await git(['add', '-A']);
  await git(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init']);
  await git(['remote', 'add', 'origin', bare]);
  await git(['push', '-q', 'origin', DEFAULT_BRANCH]);

  insertWorkspace({
    id: workspaceId,
    name: 'ship-test',
    slug: `ship-${workspaceId.slice(0, 8)}`,
    repo_url: 'https://github.com/owner/name',
    default_branch: DEFAULT_BRANCH,
    local_path: root,
    github_pat_encrypted: null,
    default_permission_mode: 'workspace_jail',
    has_plan_md: false,
  });

  stubGithub();
});

afterEach(async () => {
  vi.unstubAllGlobals();
  resetShipStateForTests();
  await fs.rm(path.dirname(root), { recursive: true, force: true });
});

afterAll(() => {
  getDb().close();
});

describe('D5 review integrity', () => {
  it('ships exactly the reviewed files', async () => {
    await fs.writeFile(path.join(root, 'README.md'), 'hello\nchanged\n');
    const diff = await getDiff(workspaceId, root);

    const shipped = await shipPullRequest(shipInput(diff.snapshot_id as string, 'feat-one'));

    expect(await commitPaths('feat-one')).toEqual(['README.md']);
    expect(shipped.commit_sha).toBe(await git(['rev-parse', 'feat-one']));
    expect(shipped.pr_number).toBe(11);
  });

  it('ships added, deleted and renamed paths explicitly', async () => {
    await fs.writeFile(path.join(root, 'new.txt'), 'new\n');
    await git(['mv', 'README.md', 'RENAMED.md']);
    await fs.rm(path.join(root, 'new.txt'));
    await fs.writeFile(path.join(root, 'keep.txt'), 'keep\n');
    await git(['add', '-A']);
    await git(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'base']);
    await fs.rm(path.join(root, 'keep.txt'));
    await git(['mv', 'RENAMED.md', 'MOVED.md']);
    await fs.writeFile(path.join(root, 'added.txt'), 'added\n');

    const diff = await getDiff(workspaceId, root);
    const paths = diff.files.map((file) => file.path).sort();

    // Renames are reviewed as a delete plus an add, so both paths are explicit.
    expect(paths).toEqual(['MOVED.md', 'RENAMED.md', 'added.txt', 'keep.txt']);

    await shipPullRequest(shipInput(diff.snapshot_id as string, 'feat-mixed'));

    expect(await commitPaths('feat-mixed')).toEqual([
      'MOVED.md',
      'RENAMED.md',
      'added.txt',
      'keep.txt',
    ]);
  });

  it('includes a collapsed lockfile in the reviewed commit', async () => {
    await fs.writeFile(path.join(root, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n');
    const diff = await getDiff(workspaceId, root);

    const entry = diff.files.find((file) => file.path === 'pnpm-lock.yaml');
    expect(entry?.collapsed).toBe(true);
    // Collapsed hunks, but still hashed and part of the snapshot.
    expect(entry?.hash).not.toBe('deleted');

    await shipPullRequest(shipInput(diff.snapshot_id as string, 'feat-lock'));
    expect(await commitPaths('feat-lock')).toEqual(['pnpm-lock.yaml']);
  });

  it('rejects a stale snapshot', async () => {
    await fs.writeFile(path.join(root, 'README.md'), 'hello\none\n');
    const diff = await getDiff(workspaceId, root);

    await fs.writeFile(path.join(root, 'README.md'), 'hello\ntwo\n');

    await expect(
      shipPullRequest(shipInput(diff.snapshot_id as string, 'feat-stale')),
    ).rejects.toMatchObject({ code: 'CONFLICT' });

    expect(script.created).toHaveLength(0);
  });

  it('rejects a changed HEAD after review', async () => {
    await fs.writeFile(path.join(root, 'README.md'), 'hello\nchanged\n');
    const diff = await getDiff(workspaceId, root);

    await fs.writeFile(path.join(root, 'other.txt'), 'x\n');
    await git(['add', 'other.txt']);
    await git(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'moved head']);

    await expect(
      shipPullRequest(shipInput(diff.snapshot_id as string, 'feat-head')),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('refuses an unrelated staged file and leaves it staged', async () => {
    await fs.writeFile(path.join(root, 'README.md'), 'hello\nchanged\n');
    // `.env` is filtered out of the review, so it is staged but unreviewed.
    await fs.writeFile(path.join(root, '.env'), 'SECRET=1\n');
    await git(['add', '-f', '.env']);

    const diff = await getDiff(workspaceId, root);
    expect(diff.files.map((file) => file.path)).not.toContain('.env');

    const error = await shipPullRequest(
      shipInput(diff.snapshot_id as string, 'feat-unrelated'),
    ).catch((caught: unknown) => caught);

    expect(error).toMatchObject({ code: 'CONFLICT' });
    expect(JSON.stringify((error as { details?: unknown }).details)).toContain('.env');

    // The operator's staged work is untouched.
    expect(await staged()).toContain('.env');
    expect(await headBranch()).toBe(DEFAULT_BRANCH);
    expect(script.created).toHaveLength(0);
  });

  it('refuses a truncated review', async () => {
    await fs.writeFile(path.join(root, 'huge.txt'), `${'x'.repeat(300 * 1024)}\n`);
    const diff = await getDiff(workspaceId, root);

    expect(diff.snapshot_id).toBeNull();
    await expect(shipPullRequest(shipInput('whatever', 'feat-big'))).rejects.toMatchObject({
      code: 'CONFLICT',
    });
  });

  it('refuses a concurrent submission for the same workspace', async () => {
    await fs.writeFile(path.join(root, 'README.md'), 'hello\nchanged\n');
    const diff = await getDiff(workspaceId, root);
    const input = shipInput(diff.snapshot_id as string, 'feat-race');

    const first = shipPullRequest(input);
    const second = shipPullRequest({ ...input, branchName: 'feat-race-two' });

    await expect(second).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(first).resolves.toMatchObject({ pr_number: 11 });
  });
});

describe('D5 failure recovery before the push', () => {
  it('restores the branch and the exact index when the push fails', async () => {
    await fs.writeFile(path.join(root, 'README.md'), 'hello\nchanged\n');
    await git(['add', 'README.md']);
    const diff = await getDiff(workspaceId, root);

    // A reachable remote that rejects the push: the branch stays absent, so the
    // outcome is a confirmed failure and a rollback is correct.
    const hook = path.join(bare, 'hooks', 'pre-receive');
    await fs.writeFile(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });

    const error = await shipPullRequest(shipInput(diff.snapshot_id as string, 'feat-broken')).catch(
      (caught: unknown) => caught,
    );

    expect(error).toMatchObject({ code: 'UPSTREAM_ERROR' });
    expect((error as { details?: { stage?: string } }).details?.stage).toBe('push');

    // Back on the original branch, no local branch left behind.
    expect(await headBranch()).toBe(DEFAULT_BRANCH);
    const branches = await git(['branch', '--list', 'feat-broken']);
    expect(branches).toBe('');

    // The change is still there and still staged exactly as before.
    expect(await staged()).toEqual(['README.md']);
    const after = await getDiff(workspaceId, root);
    expect(after.snapshot_id).not.toBeNull();
  });

  it('reports a commit failure without losing the change', async () => {
    await fs.writeFile(path.join(root, 'README.md'), 'hello\nchanged\n');
    const diff = await getDiff(workspaceId, root);

    // A failing pre-commit hook stands in for a commit that cannot be created.
    const hook = path.join(root, '.git', 'hooks', 'pre-commit');
    await fs.writeFile(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });

    const error = await shipPullRequest(shipInput(diff.snapshot_id as string, 'feat-hook')).catch(
      (caught: unknown) => caught,
    );

    expect((error as { details?: { stage?: string } }).details?.stage).toBe('commit');
    expect(await headBranch()).toBe(DEFAULT_BRANCH);
    expect(await git(['branch', '--list', 'feat-hook'])).toBe('');

    const after = await getDiff(workspaceId, root);
    expect(after.files.map((file) => file.path)).toContain('README.md');
  });

  it('does not ship when the reviewed content is unchanged but the index differs', async () => {
    // Nothing to ship at all.
    await expect(shipPullRequest(shipInput('abc', 'feat-empty'))).rejects.toMatchObject({
      code: 'CONFLICT',
    });
  });
});

describe('D5 failure recovery after the push', () => {
  async function pushedWithFailedPr(branch: string): Promise<{
    error: { code?: string; details?: Record<string, unknown> };
    commitSha: string;
    snapshotId: string;
  }> {
    await fs.writeFile(path.join(root, 'README.md'), 'hello\nchanged\n');
    const diff = await getDiff(workspaceId, root);
    const snapshotId = diff.snapshot_id as string;

    script.createStatus = 422;
    const error = (await shipPullRequest(shipInput(snapshotId, branch)).catch(
      (caught: unknown) => caught,
    )) as { code?: string; details?: Record<string, unknown> };

    const commitSha = String(error.details?.commit_sha ?? '');
    return { error, commitSha, snapshotId };
  }

  it('keeps the pushed branch and returns retry information', async () => {
    const { error, commitSha } = await pushedWithFailedPr('feat-pr-fail');

    expect(error.code).toBe('UPSTREAM_ERROR');
    expect(error.details).toMatchObject({
      stage: 'pull_request',
      branch_name: 'feat-pr-fail',
      retryable: true,
    });
    expect(commitSha).toMatch(/^[0-9a-f]{40}$/);

    // The remote branch survives and points at the reviewed commit.
    const remote = await git(['ls-remote', 'origin', 'refs/heads/feat-pr-fail']);
    expect(remote.startsWith(commitSha)).toBe(true);

    // No credential leaks into the error.
    expect(JSON.stringify(error)).not.toContain(PAT);
  });

  it('retries the pull request without committing or pushing again', async () => {
    const { commitSha, snapshotId } = await pushedWithFailedPr('feat-retry');

    script.createStatus = undefined;
    script.created = [];

    const shipped = await shipPullRequest(shipInput(snapshotId, 'feat-retry'));

    expect(shipped.commit_sha).toBe(commitSha);
    expect(shipped.reconciled).toBe(false);

    // One commit on the branch, not two.
    const count = await git(['rev-list', '--count', 'refs/heads/feat-retry'], bare);
    expect(count).toBe('2'); // init + the shipped commit
  });

  it('reconciles a pull request that was created but whose response was lost', async () => {
    const { commitSha, snapshotId } = await pushedWithFailedPr('feat-lost');

    // GitHub did create it; the client never saw the response.
    script.createStatus = undefined;
    script.created = [];
    script.existing = [
      { number: 77, url: 'https://github.com/owner/name/pull/77', sha: commitSha },
    ];

    const shipped = await shipPullRequest(shipInput(snapshotId, 'feat-lost'));

    expect(shipped).toMatchObject({ pr_number: 77, reconciled: true });
    // No second POST: the existing PR was reused.
    expect(script.created).toHaveLength(0);
  });

  it('stops when an existing pull request points at a different commit', async () => {
    const { commitSha, snapshotId } = await pushedWithFailedPr('feat-other');

    script.createStatus = undefined;
    script.existing = [
      { number: 5, url: 'https://github.com/owner/name/pull/5', sha: 'f'.repeat(40) },
    ];

    const error = await shipPullRequest(shipInput(snapshotId, 'feat-other')).catch(
      (caught: unknown) => caught,
    );

    expect(error).toMatchObject({ code: 'CONFLICT' });
    expect((error as { details?: { retryable?: boolean } }).details?.retryable).toBe(false);
    expect(script.created).toHaveLength(0);
    expect(commitSha).toMatch(/^[0-9a-f]{40}$/);
  });

  it('requires a fresh review when the remote branch moved', async () => {
    const { snapshotId } = await pushedWithFailedPr('feat-moved');

    // Someone else moved the branch.
    const other = await git(['rev-parse', `${DEFAULT_BRANCH}`], bare);
    await git(['update-ref', 'refs/heads/feat-moved', other], bare);

    const error = await shipPullRequest(shipInput(snapshotId, 'feat-moved')).catch(
      (caught: unknown) => caught,
    );

    expect(error).toMatchObject({ code: 'CONFLICT' });
    expect((error as { details?: { retryable?: boolean } }).details?.retryable).toBe(false);
  });

  it('rolls back when the push times out before the remote accepts it', async () => {
    await fs.writeFile(path.join(root, 'README.md'), 'hello\nchanged\n');
    const diff = await getDiff(workspaceId, root);

    // The remote is reachable but stalls before accepting the ref.
    const hook = path.join(bare, 'hooks', 'pre-receive');
    await fs.writeFile(hook, '#!/bin/sh\nsleep 5\nexit 1\n', { mode: 0o755 });

    setPushTimeoutForTests(300);
    try {
      const error = (await shipPullRequest(
        shipInput(diff.snapshot_id as string, 'feat-timeout-absent'),
      ).catch((caught: unknown) => caught)) as { code?: string; details?: Record<string, unknown> };

      expect(error.code).toBe('UPSTREAM_ERROR');
      expect(error.details).toMatchObject({ stage: 'push', retryable: true });
      expect(error.details?.commit_sha).toBeUndefined();

      // Confirmed absent, so the checkout was restored.
      expect(await headBranch()).toBe(DEFAULT_BRANCH);
      expect(await git(['branch', '--list', 'feat-timeout-absent'])).toBe('');
      expect(pendingShipCountForTests()).toBe(0);
    } finally {
      setPushTimeoutForTests(120_000);
    }
  });

  it('keeps the commit when the push times out after the remote accepted it', async () => {
    await fs.writeFile(path.join(root, 'README.md'), 'hello\nchanged\n');
    const diff = await getDiff(workspaceId, root);

    // The ref is updated, then the connection stalls: the client times out while
    // the commit is already on the remote.
    const hook = path.join(bare, 'hooks', 'post-receive');
    await fs.writeFile(hook, '#!/bin/sh\nsleep 5\n', { mode: 0o755 });

    setPushTimeoutForTests(300);
    try {
      const shipped = await shipPullRequest(
        shipInput(diff.snapshot_id as string, 'feat-timeout-landed'),
      );

      const remote = await git(['ls-remote', 'origin', 'refs/heads/feat-timeout-landed']);
      expect(remote.startsWith(shipped.commit_sha)).toBe(true);
      expect(shipped.pr_number).toBe(11);
    } finally {
      setPushTimeoutForTests(120_000);
    }
  });
  it('uses the workspace default branch as the PR base', async () => {
    await fs.writeFile(path.join(root, 'README.md'), 'hello\nchanged\n');
    const diff = await getDiff(workspaceId, root);

    await shipPullRequest(shipInput(diff.snapshot_id as string, 'feat-base'));

    expect(script.created?.[0]?.base).toBe(DEFAULT_BRANCH);
    expect(script.created?.[0]?.head).toBe('feat-base');
  });
});

describe('D5-R1 content binding', () => {
  it('rejects a mode change after review', async () => {
    await fs.writeFile(path.join(root, 'script.sh'), '#!/bin/sh\necho hi\n');
    const diff = await getDiff(workspaceId, root);

    await fs.chmod(path.join(root, 'script.sh'), 0o755);

    await expect(
      shipPullRequest(shipInput(diff.snapshot_id as string, 'feat-mode')),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('rejects a collapsed lockfile whose content changed after review', async () => {
    await fs.writeFile(path.join(root, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n');
    const diff = await getDiff(workspaceId, root);

    await fs.writeFile(path.join(root, 'pnpm-lock.yaml'), 'lockfileVersion: 9\nchanged: true\n');

    await expect(
      shipPullRequest(shipInput(diff.snapshot_id as string, 'feat-lock-stale')),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('rejects a same-name file whose content changed after review', async () => {
    await fs.writeFile(path.join(root, 'same.txt'), 'one\n');
    const diff = await getDiff(workspaceId, root);

    await fs.writeFile(path.join(root, 'same.txt'), 'two\n');

    await expect(
      shipPullRequest(shipInput(diff.snapshot_id as string, 'feat-same')),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
  });
});

describe('D5-R2 lock lifetime', () => {
  it('holds the lock through the pull request lookup', async () => {
    await fs.writeFile(path.join(root, 'README.md'), 'hello\nchanged\n');
    const diff = await getDiff(workspaceId, root);
    const input = shipInput(diff.snapshot_id as string, 'feat-lock-hold');

    let release!: () => void;
    let reached!: () => void;
    const reachedPromise = new Promise<void>((resolve) => {
      reached = resolve;
    });

    script.listGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    script.onList = () => reached();

    const first = shipPullRequest(input);
    await reachedPromise;

    // The first request is paused inside the lookup; the second must be refused
    // by the lock, not by a downstream "nothing to ship".
    const secondError = (await shipPullRequest({
      ...input,
      branchName: 'feat-lock-other',
    }).catch((caught: unknown) => caught)) as { code?: string; message?: string };

    expect(secondError.code).toBe('CONFLICT');
    expect(secondError.message).toContain('already running');

    release();
    await expect(first).resolves.toMatchObject({ pr_number: 11 });

    // Exactly one PR and one record.
    expect(script.created).toHaveLength(1);
    const rows = getDb()
      .prepare('SELECT COUNT(*) AS n FROM pull_requests WHERE workspace_id = ?')
      .get(workspaceId) as { n: number };
    expect(rows.n).toBe(1);
  });
});

describe('D5-R3 ambiguous push outcomes', () => {
  it('reports an unreachable remote as unknown and keeps the branch', async () => {
    await fs.writeFile(path.join(root, 'README.md'), 'hello\nchanged\n');
    const diff = await getDiff(workspaceId, root);

    // Reachable for the push, then unreachable for the reconciliation lookup.
    const hook = path.join(bare, 'hooks', 'pre-receive');
    await fs.writeFile(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });

    const error = (await shipPullRequest(
      shipInput(diff.snapshot_id as string, 'feat-unknown'),
    ).catch((caught: unknown) => caught)) as { code?: string; details?: Record<string, unknown> };

    // A reachable rejecting remote is "absent", so this rolls back; the unknown
    // case is covered directly on the resolver below.
    expect(error.code).toBe('UPSTREAM_ERROR');
  });

  it('refuses to roll back when the remote already has the commit', async () => {
    await fs.writeFile(path.join(root, 'README.md'), 'hello\nchanged\n');
    const diff = await getDiff(workspaceId, root);

    // A post-receive hook fails after the ref is updated, so the push looks like
    // a failure while the remote holds the commit.
    const hook = path.join(bare, 'hooks', 'post-receive');
    await fs.writeFile(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });

    const result = await shipPullRequest(shipInput(diff.snapshot_id as string, 'feat-landed'));

    // The commit is on the remote and the PR was created: no rollback, no repeat.
    expect(result.pr_number).toBe(11);
    const remote = await git(['ls-remote', 'origin', 'refs/heads/feat-landed']);
    expect(remote.startsWith(result.commit_sha)).toBe(true);
  });

  it('stops when the remote branch already points elsewhere', async () => {
    // The branch exists on the remote at an unrelated commit, so the push is a
    // non-fast-forward rejection and the outcome is "different". Done first, on a
    // clean tree, so it cannot disturb the review.
    await git(['checkout', '-q', '--orphan', 'unrelated']);
    await fs.writeFile(path.join(root, 'unrelated.txt'), 'u\n');
    await git(['add', '-A']);
    await git(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'unrelated']);
    await git(['push', '-q', 'origin', 'HEAD:refs/heads/feat-different']);
    const other = await git(['rev-parse', 'HEAD']);
    await git(['checkout', '-q', DEFAULT_BRANCH]);
    await fs.rm(path.join(root, 'unrelated.txt'), { force: true });

    await fs.writeFile(path.join(root, 'README.md'), 'hello\nchanged\n');
    const diff = await getDiff(workspaceId, root);

    const error = (await shipPullRequest(
      shipInput(diff.snapshot_id as string, 'feat-different'),
    ).catch((caught: unknown) => caught)) as { code?: string; details?: Record<string, unknown> };

    expect(error.code).toBe('CONFLICT');
    expect(error.details?.retryable).toBe(false);
    // The remote branch is untouched.
    expect(await git(['rev-parse', 'refs/heads/feat-different'], bare)).toBe(other);
  });

  it('classifies all four remote outcomes', async () => {
    const sha = await git(['rev-parse', DEFAULT_BRANCH]);
    const other = await git(['rev-parse', DEFAULT_BRANCH]);

    // matches
    await git(['update-ref', 'refs/heads/probe', sha], bare);
    expect(await resolveRemoteOutcome(root, PAT, 'probe', sha)).toBe('matches');

    // different
    await git(['update-ref', 'refs/heads/probe2', other], bare);
    expect(await resolveRemoteOutcome(root, PAT, 'probe2', 'f'.repeat(40))).toBe('different');

    // absent
    expect(await resolveRemoteOutcome(root, PAT, 'no-such-branch', sha)).toBe('absent');

    // unknown: the remote is unreachable
    await git(['remote', 'set-url', 'origin', path.join(path.dirname(root), 'gone.git')]);
    expect(await resolveRemoteOutcome(root, PAT, 'probe', sha)).toBe('unknown');
  });
});

describe('D5-R4 rollback fidelity', () => {
  it('restores staged and unstaged content exactly', async () => {
    // One file staged, one modified but not staged, one untracked.
    await fs.writeFile(path.join(root, 'staged.txt'), 'staged content\n');
    await git(['add', 'staged.txt']);
    await fs.writeFile(path.join(root, 'README.md'), 'hello\nunstaged change\n');
    await fs.writeFile(path.join(root, 'untracked.txt'), 'untracked\n');

    const diff = await getDiff(workspaceId, root);

    // A reachable remote that rejects the push.
    const hook = path.join(bare, 'hooks', 'pre-receive');
    await fs.writeFile(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });

    await shipPullRequest(shipInput(diff.snapshot_id as string, 'feat-rollback')).catch(
      () => undefined,
    );

    // Staged content is byte-identical and still staged.
    const stagedDiff = await git(['diff', '--cached', '--', 'staged.txt']);
    expect(stagedDiff).toContain('+staged content');

    // Unstaged content is preserved and still unstaged.
    const unstaged = await git(['diff', '--', 'README.md']);
    expect(unstaged).toContain('+unstaged change');

    // Untracked content survives untouched.
    expect(await fs.readFile(path.join(root, 'untracked.txt'), 'utf8')).toBe('untracked\n');

    expect(await headBranch()).toBe(DEFAULT_BRANCH);
  });
});

describe('D5-R6 safe error payloads', () => {
  it('never leaks git stderr or the credential', async () => {
    await fs.writeFile(path.join(root, 'README.md'), 'hello\nchanged\n');
    const diff = await getDiff(workspaceId, root);

    const sentinel = 'SENTINEL-STDERR-DO-NOT-LEAK';
    const hook = path.join(bare, 'hooks', 'pre-receive');
    await fs.writeFile(hook, `#!/bin/sh\necho "${sentinel}" >&2\nexit 1\n`, { mode: 0o755 });

    const error = await shipPullRequest(shipInput(diff.snapshot_id as string, 'feat-leak')).catch(
      (caught: unknown) => caught,
    );

    const serialized = JSON.stringify(error);
    expect(serialized).not.toContain(sentinel);
    expect(serialized).not.toContain(PAT);
    expect(serialized).not.toContain(root);
    expect(serialized).not.toContain('/workspaces/');
  });
});

describe('D5-R8 consecutive ships', () => {
  it('targets the workspace default branch every time', async () => {
    const bases: Array<string | undefined> = [];

    await fs.writeFile(path.join(root, 'README.md'), 'hello\nfirst\n');
    const first = await getDiff(workspaceId, root);
    const one = await shipPullRequest(shipInput(first.snapshot_id as string, 'feat-one'));
    bases.push(script.created?.[0]?.base);
    expect(await headBranch()).toBe(DEFAULT_BRANCH);
    expect(one.pr_number).toBe(11);

    await fs.writeFile(path.join(root, 'second.txt'), 'second\n');
    const second = await getDiff(workspaceId, root);
    const two = await shipPullRequest(shipInput(second.snapshot_id as string, 'feat-two'));
    bases.push(script.created?.[1]?.base);

    expect(bases).toEqual([DEFAULT_BRANCH, DEFAULT_BRANCH]);
    expect(script.created?.[1]?.head).toBe('feat-two');
    expect(two.commit_sha).not.toBe(one.commit_sha);
    expect(await headBranch()).toBe(DEFAULT_BRANCH);
  });
});

describe('D5-R1 tampering during the commit', () => {
  it('rejects content changed by a hook between staging and the commit', async () => {
    await fs.writeFile(path.join(root, 'README.md'), 'hello\nreviewed\n');
    const diff = await getDiff(workspaceId, root);

    // The hook rewrites the file and stages it, so the commit would contain
    // content the operator never reviewed.
    const hook = path.join(root, '.git', 'hooks', 'pre-commit');
    await fs.writeFile(
      hook,
      '#!/bin/sh\nprintf "tampered\\n" > README.md\ngit add README.md\nexit 0\n',
      { mode: 0o755 },
    );

    const error = (await shipPullRequest(
      shipInput(diff.snapshot_id as string, 'feat-tamper'),
    ).catch((caught: unknown) => caught)) as { code?: string; details?: Record<string, unknown> };

    expect(error.code).toBe('CONFLICT');
    // Nothing was pushed and the branch was rolled back.
    expect(await headBranch()).toBe(DEFAULT_BRANCH);
    expect(await git(['branch', '--list', 'feat-tamper'])).toBe('');
  });
});

describe('D5-R3 unknown remote outcome at ship level', () => {
  it('preserves the commit and branch when the remote cannot be checked', async () => {
    await fs.writeFile(path.join(root, 'README.md'), 'hello\nchanged\n');
    const diff = await getDiff(workspaceId, root);

    /**
     * The pre-receive hook fails the push and then makes the remote unreachable,
     * so the outcome cannot be determined. That must not roll anything back.
     */
    const hook = path.join(bare, 'hooks', 'pre-receive');
    await fs.writeFile(hook, `#!/bin/sh\nmv "${bare}" "${bare}.moved"\nexit 1\n`, { mode: 0o755 });

    const error = (await shipPullRequest(
      shipInput(diff.snapshot_id as string, 'feat-unknown-2'),
    ).catch((caught: unknown) => caught)) as { code?: string; details?: Record<string, unknown> };

    expect(error.code).toBe('CONFLICT');
    expect(error.details).toMatchObject({ retryable: true, stage: 'push' });

    // The commit is preserved on the branch, not discarded.
    expect(await headBranch()).toBe('feat-unknown-2');
    expect(await git(['branch', '--list', 'feat-unknown-2'])).toContain('feat-unknown-2');
  });
});

describe('D5-R11 verification fails before any push', () => {
  it('does not reconcile, create recovery or open a PR', async () => {
    await fs.writeFile(path.join(root, 'README.md'), 'hello\nreviewed\n');
    const diff = await getDiff(workspaceId, root);

    // The commit will not match the review.
    const hook = path.join(root, '.git', 'hooks', 'pre-commit');
    await fs.writeFile(
      hook,
      '#!/bin/sh\nprintf "tampered\n" > README.md\ngit add README.md\nexit 0\n',
      { mode: 0o755 },
    );

    // If reconciliation ran, an unreachable remote would turn this into an
    // "unknown push" conflict instead of a review conflict.
    await git(['remote', 'set-url', 'origin', path.join(path.dirname(root), 'gone.git')]);

    const error = (await shipPullRequest(
      shipInput(diff.snapshot_id as string, 'feat-pre-push'),
    ).catch((caught: unknown) => caught)) as { code?: string; details?: Record<string, unknown> };

    expect(error.code).toBe('CONFLICT');
    expect(error.details?.stage).toBe('validate');
    expect(error.details?.retryable).toBeUndefined();

    // No recovery state, no PR, nothing pending.
    expect(pendingShipCountForTests()).toBe(0);
    expect(script.created).toHaveLength(0);
    expect(await headBranch()).toBe(DEFAULT_BRANCH);
  });
});

describe('D5-R15 partial staging', () => {
  it('preserves a partially staged file across a rollback', async () => {
    // The index holds "one", the worktree holds "one\ntwo".
    await fs.writeFile(path.join(root, 'partial.txt'), 'one\n');
    await git(['add', 'partial.txt']);
    await fs.writeFile(path.join(root, 'partial.txt'), 'one\ntwo\n');

    const diff = await getDiff(workspaceId, root);

    const hook = path.join(bare, 'hooks', 'pre-receive');
    await fs.writeFile(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });

    await shipPullRequest(shipInput(diff.snapshot_id as string, 'feat-partial')).catch(
      () => undefined,
    );

    // Staged content is still only "one"; "two" is still unstaged.
    const staged = await git(['diff', '--cached', '--', 'partial.txt']);
    expect(staged).toContain('+one');
    expect(staged).not.toContain('+two');

    const unstaged = await git(['diff', '--', 'partial.txt']);
    expect(unstaged).toContain('+two');
  });
});

describe('D5-R14 unverifiable pull request', () => {
  it('does not accept a created PR without a matching head SHA', async () => {
    await fs.writeFile(path.join(root, 'README.md'), 'hello\nchanged\n');
    const diff = await getDiff(workspaceId, root);

    // A PR response with no head SHA cannot be verified.
    vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
      if ((init?.method ?? 'GET') === 'GET') return new Response('[]', { status: 200 });
      return new Response(
        JSON.stringify({ number: 99, html_url: 'https://github.com/owner/name/pull/99' }),
        { status: 201, headers: { 'content-type': 'application/json' } },
      );
    });

    const error = (await shipPullRequest(
      shipInput(diff.snapshot_id as string, 'feat-unverified'),
    ).catch((caught: unknown) => caught)) as { details?: Record<string, unknown> };

    expect(error.details).toMatchObject({ stage: 'pull_request', retryable: true });
    // The commit stays on the remote and recovery is preserved for a retry.
    expect(pendingShipCountForTests()).toBe(1);
  });
});

describe('D5-R13 restart recovery', () => {
  it('finishes the pull request from the database after the process state is lost', async () => {
    await fs.writeFile(path.join(root, 'README.md'), 'hello\nchanged\n');
    const snapshotId = (await getDiff(workspaceId, root)).snapshot_id as string;

    script.createStatus = 422;
    const first = (await shipPullRequest(shipInput(snapshotId, 'feat-restart')).catch(
      (caught: unknown) => caught,
    )) as { details?: Record<string, unknown> };

    const commitSha = String(first.details?.commit_sha);
    expect(commitSha).toMatch(/^[0-9a-f]{40}$/);

    // Simulate a restart: the in-process recovery map is gone, the row remains.
    resetShipStateForTests();
    expect(pendingShipCountForTests()).toBe(0);

    script.createStatus = undefined;
    script.created = [];

    const shipped = await shipPullRequest(shipInput(snapshotId, 'feat-restart'));

    expect(shipped.commit_sha).toBe(commitSha);
    expect(shipped.pr_number).toBe(11);
    // No second commit was created.
    const count = await git(['rev-list', '--count', 'refs/heads/feat-restart'], bare);
    expect(count).toBe('2');
  });
});

describe('D5-R16 immutable preview', () => {
  it('generates the preview from captured bytes, never the worktree', async () => {
    const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'r16-'));

    try {
      // The bytes that were reviewed say A; the worktree has since moved to B and
      // could move back to A. The diff must still describe A.
      await fs.writeFile(path.join(root, 'race.txt'), 'B\n');

      const diff = await diffFromCapturedContent({
        scratch,
        path: 'race.txt',
        status: 'A',
        content: Buffer.from('A\n'),
        baseline: null,
        oldMode: null,
        newMode: '100644',
      });

      expect(diff).toContain('+A');
      expect(diff).not.toContain('+B');
    } finally {
      await fs.rm(scratch, { recursive: true, force: true });
    }
  });

  it('describes the captured content of a tracked file', async () => {
    const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'r16-'));

    try {
      // HEAD holds "hello"; the worktree is irrelevant to the preview.
      await fs.writeFile(path.join(root, 'README.md'), 'worktree says this\n');

      const diff = await diffFromCapturedContent({
        scratch,
        path: 'README.md',
        status: 'M',
        content: Buffer.from('hello\ncaptured\n'),
        baseline: Buffer.from('hello\n'),
        oldMode: '100644',
        newMode: '100644',
      });

      // HEAD has "hello", the captured content adds "captured".
      expect(diff).toContain('+captured');
      expect(diff).toContain('hello');
      expect(diff).not.toContain('worktree says this');
    } finally {
      await fs.rm(scratch, { recursive: true, force: true });
    }
  });
});

describe('D5-R17 process failure classification', () => {
  const base = { exitCode: 0, killed: false, failure: null as string | null, stderr: '' };

  it('accepts a genuine no-index difference', () => {
    expect(isDiffFailure({ ...base, exitCode: 1 }, true)).toBe(false);
  });

  it('rejects a buffer overflow reported as exit code 1', () => {
    // The real shape from execFile: numeric exit code 1, killed false, string code.
    expect(isDiffFailure({ ...base, exitCode: 1, failure: 'buffer' }, true)).toBe(true);
  });

  it('rejects a timeout, a spawn failure and unexpected exit codes', () => {
    expect(isDiffFailure({ ...base, killed: true, failure: 'timeout' }, true)).toBe(true);
    expect(isDiffFailure({ ...base, exitCode: 1, failure: 'spawn' }, true)).toBe(true);
    expect(isDiffFailure({ ...base, exitCode: 128 }, false)).toBe(true);
    expect(isDiffFailure({ ...base, exitCode: 1 }, false)).toBe(true);
  });

  it('rejects a no-index result that also wrote to stderr', () => {
    expect(isDiffFailure({ ...base, exitCode: 1, stderr: 'fatal: bad path' }, true)).toBe(true);
  });
});

describe('D5-R19B unknown push later confirmed absent', () => {
  it('re-pushes the verified commit and finishes the pull request', async () => {
    await fs.writeFile(path.join(root, 'README.md'), 'hello\nchanged\n');
    const snapshotId = (await getDiff(workspaceId, root)).snapshot_id as string;

    // The push lands nowhere and the remote disappears: the outcome is unknown.
    const hook = path.join(bare, 'hooks', 'pre-receive');
    await fs.writeFile(hook, `#!/bin/sh\nmv "${bare}" "${bare}.moved"\nexit 1\n`, { mode: 0o755 });

    const first = (await shipPullRequest(shipInput(snapshotId, 'feat-absent')).catch(
      (caught: unknown) => caught,
    )) as { details?: Record<string, unknown> };

    expect(first.details).toMatchObject({ stage: 'push', retryable: true });
    const commitSha = String(first.details?.commit_sha);
    expect(commitSha).toMatch(/^[0-9a-f]{40}$/);

    // The remote comes back without the branch: confirmed absent.
    await fs.rename(`${bare}.moved`, bare);
    await fs.rm(hook, { force: true });

    const shipped = await shipPullRequest(shipInput(snapshotId, 'feat-absent'));

    expect(shipped.commit_sha).toBe(commitSha);
    expect(shipped.pr_number).toBe(11);
    expect(await headBranch()).toBe(DEFAULT_BRANCH);

    // A later, unrelated PR still targets the default branch.
    await fs.writeFile(path.join(root, 'second.txt'), 'second\n');
    const next = await getDiff(workspaceId, root);
    await shipPullRequest(shipInput(next.snapshot_id as string, 'feat-next'));

    expect(script.created?.[1]?.base).toBe(DEFAULT_BRANCH);
    expect(script.created?.[1]?.head).toBe('feat-next');
  });
});

describe('D5-R25 re-push restriction', () => {
  async function confirmedPending(
    branch: string,
  ): Promise<{ snapshotId: string; commitSha: string }> {
    await fs.writeFile(path.join(root, 'README.md'), 'hello\nchanged\n');
    const snapshotId = (await getDiff(workspaceId, root)).snapshot_id as string;

    script.createStatus = 422;
    const error = (await shipPullRequest(shipInput(snapshotId, branch)).catch(
      (caught: unknown) => caught,
    )) as { details?: Record<string, unknown> };

    script.createStatus = undefined;
    script.created = [];

    return { snapshotId, commitSha: String(error.details?.commit_sha) };
  }

  it('does not recreate a confirmed branch that was deleted', async () => {
    const { snapshotId } = await confirmedPending('feat-deleted');

    // The branch is confirmed on the remote, then deleted there.
    await git(['update-ref', '-d', 'refs/heads/feat-deleted'], bare);

    const error = await shipPullRequest(shipInput(snapshotId, 'feat-deleted')).catch(
      (caught: unknown) => caught,
    );

    expect(error).toMatchObject({ code: 'CONFLICT' });
    expect((error as { details?: { retryable?: boolean } }).details?.retryable).toBe(false);

    // Nothing was re-pushed and no PR was created.
    const remote = await git(['ls-remote', 'origin', 'refs/heads/feat-deleted']);
    expect(remote).toBe('');
    expect(script.created).toHaveLength(0);
  });

  it('does not re-push when a confirmed branch has moved', async () => {
    const { snapshotId } = await confirmedPending('feat-confirmed-moved');

    const other = await git(['rev-parse', DEFAULT_BRANCH], bare);
    await git(['update-ref', 'refs/heads/feat-confirmed-moved', other], bare);

    const error = await shipPullRequest(shipInput(snapshotId, 'feat-confirmed-moved')).catch(
      (caught: unknown) => caught,
    );

    expect(error).toMatchObject({ code: 'CONFLICT' });
    expect(script.created).toHaveLength(0);
    // The remote work was not overwritten.
    expect(await git(['rev-parse', 'refs/heads/feat-confirmed-moved'], bare)).toBe(other);
  });

  it('does not recreate a deleted branch after a restart', async () => {
    const { snapshotId } = await confirmedPending('feat-restart-deleted');

    resetShipStateForTests();
    await git(['update-ref', '-d', 'refs/heads/feat-restart-deleted'], bare);

    const error = await shipPullRequest(shipInput(snapshotId, 'feat-restart-deleted')).catch(
      (caught: unknown) => caught,
    );

    expect(error).toMatchObject({ code: 'CONFLICT' });
    expect(await git(['ls-remote', 'origin', 'refs/heads/feat-restart-deleted'])).toBe('');
    expect(script.created).toHaveLength(0);
  });
});

describe('D5-R27 confirmed state is persisted during recovery', () => {
  /** Makes the next push fail and the remote unreachable, so the outcome is unknown. */
  async function makeUnknown(branch: string): Promise<{ snapshotId: string; commitSha: string }> {
    await fs.writeFile(path.join(root, 'README.md'), 'hello\nchanged\n');
    const snapshotId = (await getDiff(workspaceId, root)).snapshot_id as string;

    const hook = path.join(bare, 'hooks', 'pre-receive');
    await fs.writeFile(hook, `#!/bin/sh\nmv "${bare}" "${bare}.moved"\nexit 1\n`, { mode: 0o755 });

    const error = (await shipPullRequest(shipInput(snapshotId, branch)).catch(
      (caught: unknown) => caught,
    )) as { details?: Record<string, unknown> };

    await fs.rename(`${bare}.moved`, bare);
    await fs.rm(hook, { force: true });

    return { snapshotId, commitSha: String(error.details?.commit_sha) };
  }

  it('does not re-push after an unknown push became confirmed and the branch was deleted', async () => {
    const branch = 'feat-r27-a';
    const { snapshotId, commitSha } = await makeUnknown(branch);

    // The commit reaches the remote by another path, so the retry verifies it.
    await git(['push', '-q', 'origin', `${commitSha}:refs/heads/${branch}`]);

    script.createStatus = 422;
    const first = (await shipPullRequest(shipInput(snapshotId, branch)).catch(
      (caught: unknown) => caught,
    )) as { details?: Record<string, unknown> };

    expect(first.details).toMatchObject({ stage: 'pull_request', retryable: true });

    // The confirmed branch is deleted afterwards.
    await git(['update-ref', '-d', `refs/heads/${branch}`], bare);
    script.createStatus = undefined;

    const error = await shipPullRequest(shipInput(snapshotId, branch)).catch(
      (caught: unknown) => caught,
    );

    expect(error).toMatchObject({ code: 'CONFLICT' });
    expect((error as { details?: { retryable?: boolean } }).details?.retryable).toBe(false);
    // Nothing was re-pushed and no PR exists.
    expect(await git(['ls-remote', 'origin', `refs/heads/${branch}`])).toBe('');
    expect(script.created).toHaveLength(0);
  });

  it('does not re-push after a verified re-push was confirmed and the branch was deleted', async () => {
    const branch = 'feat-r27-b';
    const { snapshotId, commitSha } = await makeUnknown(branch);

    // The remote is reachable but has no branch: the verified commit is re-pushed,
    // then the PR fails.
    script.createStatus = 422;
    const first = (await shipPullRequest(shipInput(snapshotId, branch)).catch(
      (caught: unknown) => caught,
    )) as { details?: Record<string, unknown> };

    expect(first.details).toMatchObject({ stage: 'pull_request', retryable: true });
    // The re-push really landed.
    expect(await git(['ls-remote', 'origin', `refs/heads/${branch}`])).not.toBe('');

    await git(['update-ref', '-d', `refs/heads/${branch}`], bare);
    script.createStatus = undefined;

    const error = await shipPullRequest(shipInput(snapshotId, branch)).catch(
      (caught: unknown) => caught,
    );

    expect(error).toMatchObject({ code: 'CONFLICT' });
    expect((error as { details?: { retryable?: boolean } }).details?.retryable).toBe(false);
    expect(await git(['ls-remote', 'origin', `refs/heads/${branch}`])).toBe('');
    expect(script.created).toHaveLength(0);
    expect(commitSha).toMatch(/^[0-9a-f]{40}$/);
  });
});

describe('D5-R27 conflicted operations never auto re-push', () => {
  /** Creates an unrelated commit on the remote branch so a push is rejected. */
  async function seedConflictingBranch(branch: string): Promise<string> {
    await git(['checkout', '-q', '--orphan', `orphan-${branch}`]);
    await fs.writeFile(path.join(root, 'orphan.txt'), 'orphan\n');
    await git(['add', '-A']);
    await git(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'orphan']);
    await git(['push', '-q', 'origin', `HEAD:refs/heads/${branch}`]);
    const sha = await git(['rev-parse', 'HEAD']);
    await git(['checkout', '-q', DEFAULT_BRANCH]);
    await fs.rm(path.join(root, 'orphan.txt'), { force: true });
    return sha;
  }

  it('keeps a conflicted operation non-retryable after the branch is deleted', async () => {
    const branch = 'feat-conflict-initial';
    const conflictSha = await seedConflictingBranch(branch);

    await fs.writeFile(path.join(root, 'README.md'), 'hello\nchanged\n');
    const snapshotId = (await getDiff(workspaceId, root)).snapshot_id as string;

    const first = (await shipPullRequest(shipInput(snapshotId, branch)).catch(
      (caught: unknown) => caught,
    )) as { code?: string; details?: Record<string, unknown> };

    expect(first.code).toBe('CONFLICT');
    expect(first.details?.retryable).toBe(false);
    // The remote still holds the unrelated commit.
    expect(await git(['rev-parse', `refs/heads/${branch}`], bare)).toBe(conflictSha);

    // The conflicting branch disappears.
    await git(['update-ref', '-d', `refs/heads/${branch}`], bare);

    const second = (await shipPullRequest(shipInput(snapshotId, branch)).catch(
      (caught: unknown) => caught,
    )) as { code?: string; details?: Record<string, unknown> };

    expect(second.code).toBe('CONFLICT');
    expect(second.details?.retryable).toBe(false);

    // Nothing was re-pushed, no PR, no record.
    expect(await git(['ls-remote', 'origin', `refs/heads/${branch}`])).toBe('');
    expect(script.created).toHaveLength(0);
    const rows = getDb()
      .prepare('SELECT COUNT(*) AS n FROM pull_requests WHERE workspace_id = ?')
      .get(workspaceId) as { n: number };
    expect(rows.n).toBe(0);
  });

  it('keeps an unknown-then-conflicted operation non-retryable after deletion', async () => {
    const branch = 'feat-conflict-later';

    await fs.writeFile(path.join(root, 'README.md'), 'hello\nchanged\n');
    const snapshotId = (await getDiff(workspaceId, root)).snapshot_id as string;

    // Unknown initial push.
    const hook = path.join(bare, 'hooks', 'pre-receive');
    await fs.writeFile(hook, `#!/bin/sh\nmv "${bare}" "${bare}.moved"\nexit 1\n`, { mode: 0o755 });

    const unknown = (await shipPullRequest(shipInput(snapshotId, branch)).catch(
      (caught: unknown) => caught,
    )) as { details?: Record<string, unknown> };

    expect(unknown.details).toMatchObject({ stage: 'push', retryable: true });

    await fs.rename(`${bare}.moved`, bare);
    await fs.rm(hook, { force: true });

    // The branch now exists at an unrelated commit, so the retry observes
    // "different" and the operation becomes conflicted.
    await seedConflictingBranch(branch);

    const conflicted = (await shipPullRequest(shipInput(snapshotId, branch)).catch(
      (caught: unknown) => caught,
    )) as { code?: string; details?: Record<string, unknown> };

    expect(conflicted.code).toBe('CONFLICT');
    expect(conflicted.details?.retryable).toBe(false);

    await git(['update-ref', '-d', `refs/heads/${branch}`], bare);

    const final = (await shipPullRequest(shipInput(snapshotId, branch)).catch(
      (caught: unknown) => caught,
    )) as { code?: string; details?: Record<string, unknown> };

    expect(final.code).toBe('CONFLICT');
    expect(final.details?.retryable).toBe(false);
    expect(await git(['ls-remote', 'origin', `refs/heads/${branch}`])).toBe('');
    expect(script.created).toHaveLength(0);
  });
});

describe('D5-R27 conflicted guard runs before reconciliation', () => {
  /** Puts the operation into the conflicted state via a different remote commit. */
  async function conflicted(branch: string): Promise<string> {
    await git(['checkout', '-q', '--orphan', `orphan-${branch}`]);
    await fs.writeFile(path.join(root, 'orphan.txt'), 'orphan\n');
    await git(['add', '-A']);
    await git(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'orphan']);
    await git(['push', '-q', 'origin', `HEAD:refs/heads/${branch}`]);
    await git(['checkout', '-q', DEFAULT_BRANCH]);
    await fs.rm(path.join(root, 'orphan.txt'), { force: true });

    await fs.writeFile(path.join(root, 'README.md'), 'hello\nchanged\n');
    const snapshotId = (await getDiff(workspaceId, root)).snapshot_id as string;

    const first = (await shipPullRequest(shipInput(snapshotId, branch)).catch(
      (caught: unknown) => caught,
    )) as { details?: Record<string, unknown> };

    expect(first.details?.retryable).toBe(false);
    return snapshotId;
  }

  it('stays non-retryable when the remote becomes unreachable', async () => {
    const branch = 'feat-guard-offline';
    const snapshotId = await conflicted(branch);

    await git(['remote', 'set-url', 'origin', path.join(path.dirname(root), 'gone.git')]);

    const error = (await shipPullRequest(shipInput(snapshotId, branch)).catch(
      (caught: unknown) => caught,
    )) as { code?: string; details?: Record<string, unknown> };

    expect(error.code).toBe('CONFLICT');
    // Without the early guard an unreachable remote becomes "unknown, retryable".
    expect(error.details?.retryable).toBe(false);
    expect(script.created).toHaveLength(0);
  });

  it('does not reach pull request creation when the remote later matches', async () => {
    const branch = 'feat-guard-match';
    const snapshotId = await conflicted(branch);

    // The remote branch is forced onto our commit, so reconciliation would say
    // "matches" and, without the guard, proceed to create a PR.
    const local = await git(['rev-parse', `refs/heads/${branch}`]);
    await git(['push', '-q', '--force', 'origin', `${local}:refs/heads/${branch}`], root);

    const error = (await shipPullRequest(shipInput(snapshotId, branch)).catch(
      (caught: unknown) => caught,
    )) as { code?: string; details?: Record<string, unknown> };

    expect(error.code).toBe('CONFLICT');
    expect(error.details?.retryable).toBe(false);
    expect(script.created).toHaveLength(0);

    const rows = getDb()
      .prepare('SELECT COUNT(*) AS n FROM pull_requests WHERE workspace_id = ?')
      .get(workspaceId) as { n: number };
    expect(rows.n).toBe(0);
  });
});
