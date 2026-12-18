import { execFileSync } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '../../config.js';
import { getDb, initDatabase } from '../../db/client.js';
import { runMigrations } from '../../db/migrations.js';
import type * as Queries from '../../db/queries.js';
import { runGitRaw } from '../git.service.js';

/**
 * D5-R7: the push and the pull request can succeed while persistence fails. The
 * branch and PR must survive, and a retry must finish the record without
 * duplicating either.
 */
const state = vi.hoisted(() => ({ failInsert: false, failAttach: false }));

vi.mock('../../db/queries.js', async (importOriginal) => {
  const actual = await importOriginal<typeof Queries>();

  return {
    ...actual,
    insertPullRequest: (input: Parameters<typeof actual.insertPullRequest>[0]) => {
      if (state.failInsert) throw new Error('disk I/O error');
      return actual.insertPullRequest(input);
    },
    attachPullRequestPr: (id: string, number: number, url: string) => {
      if (state.failAttach) throw new Error('disk I/O error');
      return actual.attachPullRequestPr(id, number, url);
    },
  };
});

const { insertWorkspace } = await import('../../db/queries.js');
const {
  getDiff,
  resetShipStateForTests,
  shipPullRequest: shipPullRequestService,
} = await import('../diff.service.js');

const DEFAULT_BRANCH = 'main';
const PAT = 'ghp_synthetic_persistence_test';

let root: string;
let bare: string;
let workspaceId: string;
let created: number;
/** The commit a PR already exists for, so a retry can reconcile it. */
let knownHead: string | null = null;

/** SEC-02: the local bare remote is a test dependency, never workspace config. */
function shipPullRequest(input: Parameters<typeof shipPullRequestService>[0]) {
  return shipPullRequestService(input, { remoteUrl: bare });
}

async function git(args: string[], cwd = root): Promise<string> {
  if (cwd !== root || !fsSync.existsSync(path.join(cwd, '.git'))) {
    // Fixture initialization and bare remote inspection bypass workspace preflight.
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    }).trim();
  }
  const translated =
    args.length > 1 &&
    (args[0] === 'push' || args[0] === 'ls-remote' || args[0] === 'fetch') &&
    args.includes('origin')
      ? args.map((arg) => (arg === 'origin' ? bare : arg))
      : args;
  const { stdout } = await runGitRaw(translated, { cwd });
  return stdout.trim();
}

function scriptCreatedReset(): void {
  created = 0;
}

function stubGithub(): void {
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if ((init?.method ?? 'GET') === 'GET') {
      const requestUrl = new URL(url);
      const headParam = requestUrl.searchParams.get('head') ?? '';
      const branch = headParam.includes(':') ? headParam.slice(headParam.indexOf(':') + 1) : '';
      const base = requestUrl.searchParams.get('base') ?? '';
      const list = knownHead
        ? [
            {
              number: 21,
              html_url: 'https://github.com/owner/name/pull/21',
              head: { sha: knownHead, ref: branch, repo: { full_name: 'owner/name' } },
              base: { ref: base, repo: { full_name: 'owner/name' } },
            },
          ]
        : [];
      return new Response(JSON.stringify(list), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }

    const body = JSON.parse(String(init?.body ?? '{}')) as { head?: string; base?: string };
    const headSha = await git(['rev-parse', `refs/heads/${body.head}`], bare).catch(() => null);

    created += 1;
    return new Response(
      JSON.stringify({
        number: 20 + created,
        html_url: `https://github.com/owner/name/pull/${20 + created}`,
        head: { sha: headSha, ref: body.head, repo: { full_name: 'owner/name' } },
        base: { ref: body.base, repo: { full_name: 'owner/name' } },
      }),
      { status: 201, headers: { 'content-type': 'application/json' } },
    );
  });
}

function shipInput(snapshotId: string, branchName: string) {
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

beforeAll(() => {
  const db = initDatabase();
  runMigrations(db);
});

beforeEach(async () => {
  resetShipStateForTests();
  state.failInsert = false;
  state.failAttach = false;
  created = 0;
  knownHead = null;

  const base = path.resolve(
    config.workspacesDir,
    `persist-${Date.now()}-${Math.random().toString(16).slice(2)}`,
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
  await git(['remote', 'add', 'origin', 'https://github.com/owner/name']);
  await git(['push', '-q', bare, DEFAULT_BRANCH]);

  insertWorkspace({
    id: workspaceId,
    name: 'persist-test',
    slug: `persist-${workspaceId.slice(0, 8)}`,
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

describe('D5-R7 persistence failures', () => {
  it('keeps the pushed branch when the record insert fails, then records it on retry', async () => {
    await fs.writeFile(path.join(root, 'README.md'), 'hello\nchanged\n');
    const snapshotId = (await getDiff(workspaceId, root)).snapshot_id as string;

    state.failInsert = true;

    const error = (await shipPullRequest(shipInput(snapshotId, 'feat-insert')).catch(
      (caught: unknown) => caught,
    )) as { details?: Record<string, unknown> };

    expect(error.details).toMatchObject({ stage: 'record', retryable: true });

    // The branch is on the remote even though nothing was recorded.
    const remote = await git(['ls-remote', 'origin', 'refs/heads/feat-insert']);
    expect(remote.length).toBeGreaterThan(0);

    state.failInsert = false;
    const shipped = await shipPullRequest(shipInput(snapshotId, 'feat-insert'));

    expect(shipped.pr_number).toBe(21);
    expect(created).toBe(1);

    const rows = getDb()
      .prepare('SELECT COUNT(*) AS n FROM pull_requests WHERE workspace_id = ?')
      .get(workspaceId) as { n: number };
    expect(rows.n).toBe(1);
  });

  it('reconciles when the record update fails after the PR exists', async () => {
    await fs.writeFile(path.join(root, 'README.md'), 'hello\nchanged\n');
    const snapshotId = (await getDiff(workspaceId, root)).snapshot_id as string;

    state.failAttach = true;

    const error = (await shipPullRequest(shipInput(snapshotId, 'feat-attach')).catch(
      (caught: unknown) => caught,
    )) as { details?: Record<string, unknown> };

    expect(error.details).toMatchObject({ stage: 'record', retryable: true });
    expect(created).toBe(1);

    // GitHub did create it; the retry must find it rather than create another.
    knownHead = String(error.details?.commit_sha);
    state.failAttach = false;
    const shipped = await shipPullRequest(shipInput(snapshotId, 'feat-attach'));

    // The PR already exists; the retry must not create a second one.
    expect(created).toBe(1);
    expect(shipped.pr_number).toBe(21);

    const row = getDb()
      .prepare(
        'SELECT pr_number FROM pull_requests WHERE workspace_id = ? AND branch_name = ? AND pr_number IS NOT NULL',
      )
      .get(workspaceId, 'feat-attach') as { pr_number: number } | undefined;
    expect(row?.pr_number).toBe(21);
  });

  it('does not reuse a pending record that belongs to a different commit', async () => {
    await fs.writeFile(path.join(root, 'README.md'), 'hello\nchanged\n');
    const snapshotId = (await getDiff(workspaceId, root)).snapshot_id as string;

    // A stale pending row from an earlier attempt.
    getDb()
      .prepare(
        `INSERT INTO pull_requests (id, workspace_id, session_id, branch_name, commit_sha, pr_number, pr_url, title)
         VALUES (?, ?, NULL, ?, ?, NULL, NULL, ?)`,
      )
      .run(randomUUID(), workspaceId, 'feat-stale', 'f'.repeat(40), 'stale');

    await shipPullRequest(shipInput(snapshotId, 'feat-stale'));

    // A second row was created for the real commit; the stale one was not reused.
    const rows = getDb()
      .prepare('SELECT commit_sha, pr_number FROM pull_requests WHERE workspace_id = ?')
      .all(workspaceId) as Array<{ commit_sha: string; pr_number: number | null }>;

    expect(rows).toHaveLength(2);
    expect(rows.some((row) => row.commit_sha === 'f'.repeat(40))).toBe(true);
    expect(rows.some((row) => row.pr_number !== null)).toBe(true);
  });
});

describe('D5-R13 migration and legacy rows', () => {
  it('adds snapshot_id once and survives repeated runs', () => {
    const db = getDb();
    const columns = (): string[] =>
      (db.prepare('PRAGMA table_info(pull_requests)').all() as Array<{ name: string }>).map(
        (entry) => entry.name,
      );

    expect(columns()).toContain('snapshot_id');

    // The runner executes every statement on each startup.
    runMigrations(db);
    runMigrations(db);

    expect(columns()).toContain('snapshot_id');
    expect(columns().filter((name) => name === 'snapshot_id')).toHaveLength(1);
  });

  it('never authorises recovery from a legacy row with a NULL snapshot', async () => {
    // A commit that was pushed and recorded before the column existed.
    await fs.writeFile(path.join(root, 'README.md'), 'hello\nchanged\n');
    await git(['checkout', '-q', '-b', 'feat-legacy']);
    await git(['add', '-A']);
    await git(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'legacy']);
    const commitSha = await git(['rev-parse', 'HEAD']);
    await git(['push', '-q', 'origin', 'HEAD:refs/heads/feat-legacy']);
    await git(['checkout', '-q', DEFAULT_BRANCH]);

    getDb()
      .prepare(
        `INSERT INTO pull_requests (id, workspace_id, session_id, branch_name, commit_sha, snapshot_id, pr_number, pr_url, title)
         VALUES (?, ?, NULL, ?, ?, NULL, NULL, NULL, ?)`,
      )
      .run(randomUUID(), workspaceId, 'feat-legacy', commitSha, 'legacy');

    resetShipStateForTests();
    scriptCreatedReset();

    const error = await shipPullRequest(shipInput('any-snapshot', 'feat-legacy')).catch(
      (caught: unknown) => caught,
    );

    // A NULL snapshot cannot authorise recovery; the clean tree has nothing to ship.
    expect(error).toMatchObject({ code: 'CONFLICT' });
    expect(created).toBe(0);
  });
});

describe('D5-R19A checkout after recovered recovery', () => {
  it('returns to the default branch and allows a later PR', async () => {
    await fs.writeFile(path.join(root, 'README.md'), 'hello\nchanged\n');
    const snapshotId = (await getDiff(workspaceId, root)).snapshot_id as string;

    state.failInsert = true;
    await shipPullRequest(shipInput(snapshotId, 'feat-recover')).catch(() => undefined);

    state.failInsert = false;
    const shipped = await shipPullRequest(shipInput(snapshotId, 'feat-recover'));

    expect(shipped.pr_number).toBe(21);
    // The recovery path must not leave the feature branch checked out.
    expect(await git(['rev-parse', '--abbrev-ref', 'HEAD'])).toBe(DEFAULT_BRANCH);

    // A later, unrelated ship starts from the default branch and creates a PR.
    await fs.writeFile(path.join(root, 'second.txt'), 'second\n');
    const next = (await getDiff(workspaceId, root)).snapshot_id as string;
    const second = await shipPullRequest(shipInput(next, 'feat-second'));

    expect(second.pr_number).toBe(22);
    expect(created).toBe(2);
    expect(await git(['rev-parse', '--abbrev-ref', 'HEAD'])).toBe(DEFAULT_BRANCH);
  });
});

describe('D5-R24 checkout failure after a recorded PR', () => {
  it('reuses the finalized record instead of inserting a second row', async () => {
    await fs.writeFile(path.join(root, 'README.md'), 'hello\nchanged\n');
    const snapshotId = (await getDiff(workspaceId, root)).snapshot_id as string;

    // The workspace targets a branch that does not exist yet, so the checkout
    // after a successful PR fails.
    const input = { ...shipInput(snapshotId, 'feat-checkout'), baseBranch: 'trunk' };

    const first = (await shipPullRequest(input).catch((caught: unknown) => caught)) as {
      details?: Record<string, unknown>;
    };

    expect(first.details).toMatchObject({ stage: 'record', retryable: true });
    expect(created).toBe(1);

    // The branch now exists, so only the checkout remains.
    await git(['branch', 'trunk', 'HEAD']);
    const shipped = await shipPullRequest(input);

    expect(shipped.pr_number).toBe(21);
    // No second PR, no second commit.
    expect(created).toBe(1);
    const count = await git(['rev-list', '--count', 'refs/heads/feat-checkout'], bare);
    expect(count).toBe('2');

    // Exactly one row for this shipment.
    const rows = getDb()
      .prepare('SELECT COUNT(*) AS n FROM pull_requests WHERE workspace_id = ?')
      .get(workspaceId) as { n: number };
    expect(rows.n).toBe(1);

    // The default branch is restored.
    expect(await git(['rev-parse', '--abbrev-ref', 'HEAD'])).toBe('trunk');

    // A repeated retry stays idempotent.
    resetShipStateForTests();
    const again = await shipPullRequest(input);
    expect(again.pr_number).toBe(21);
    const after = getDb()
      .prepare('SELECT COUNT(*) AS n FROM pull_requests WHERE workspace_id = ?')
      .get(workspaceId) as { n: number };
    expect(after.n).toBe(1);
    expect(created).toBe(1);
  });
});

describe('A-R5 recovered pull request record validation', () => {
  it('rejects an invalid stored PR URL/number without returning it to the client', async () => {
    await fs.writeFile(path.join(root, 'README.md'), 'hello\nchanged\n');
    const snapshotId = (await getDiff(workspaceId, root)).snapshot_id as string;

    await shipPullRequest(shipInput(snapshotId, 'feat-bad-record'));
    expect(created).toBe(1);

    getDb()
      .prepare('UPDATE pull_requests SET pr_url = ? WHERE workspace_id = ? AND branch_name = ?')
      .run('https://evil.example/owner/name/pull/21', workspaceId, 'feat-bad-record');
    resetShipStateForTests();
    const badUrl = await shipPullRequest(shipInput(snapshotId, 'feat-bad-record')).catch(
      (caught: unknown) => caught,
    );
    expect(badUrl).toMatchObject({
      code: 'CONFLICT',
      details: { stage: 'pull_request', retryable: false },
    });
    expect(JSON.stringify(badUrl)).not.toContain('https://evil.example');

    getDb()
      .prepare(
        'UPDATE pull_requests SET pr_url = ?, pr_number = ? WHERE workspace_id = ? AND branch_name = ?',
      )
      .run('https://github.com/owner/name/pull/21', 99, workspaceId, 'feat-bad-record');
    resetShipStateForTests();
    const badNumber = await shipPullRequest(shipInput(snapshotId, 'feat-bad-record')).catch(
      (caught: unknown) => caught,
    );
    expect(badNumber).toMatchObject({
      code: 'CONFLICT',
      details: { stage: 'pull_request', retryable: false },
    });
    expect(JSON.stringify(badNumber)).not.toContain('pull/21');
    expect(created).toBe(1);
  });
});
