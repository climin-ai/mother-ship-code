import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getDb, initDatabase } from '../../db/client.js';
import { runMigrations } from '../../db/migrations.js';
import { attachPullRequestPr, insertPullRequest, insertWorkspace } from '../../db/queries.js';

/**
 * D5-R20: attaching a pull request must touch exactly the expected pending row.
 */
let workspaceId: string;

beforeAll(() => {
  const db = initDatabase();
  runMigrations(db);
});

beforeEach(() => {
  workspaceId = randomUUID();
  insertWorkspace({
    id: workspaceId,
    name: 'attach-test',
    slug: `attach-${workspaceId.slice(0, 8)}`,
    repo_url: 'https://github.com/owner/name',
    default_branch: 'main',
    local_path: `/tmp/attach-${workspaceId}`,
    github_pat_encrypted: null,
    default_permission_mode: 'workspace_jail',
    has_plan_md: false,
  });
});

afterAll(() => {
  getDb().close();
});

function insertRecord(id: string, commitSha = 'a'.repeat(40)): void {
  insertPullRequest({
    id,
    workspace_id: workspaceId,
    session_id: null,
    branch_name: 'feat-x',
    commit_sha: commitSha,
    snapshot_id: 'snap-1',
    pr_number: null,
    pr_url: null,
    title: 'Test',
  });
}

function row(id: string): { pr_number: number | null; pr_url: string | null } | undefined {
  return getDb().prepare('SELECT pr_number, pr_url FROM pull_requests WHERE id = ?').get(id) as
    { pr_number: number | null; pr_url: string | null } | undefined;
}

describe('attachPullRequestPr', () => {
  it('records the PR on a pending row', () => {
    const id = randomUUID();
    insertRecord(id);

    attachPullRequestPr(id, 42, 'https://github.com/owner/name/pull/42');

    expect(row(id)).toEqual({
      pr_number: 42,
      pr_url: 'https://github.com/owner/name/pull/42',
    });
  });

  it('rejects a missing record', () => {
    expect(() => attachPullRequestPr(randomUUID(), 1, 'https://github.com/o/n/pull/1')).toThrow(
      /does not exist/,
    );
  });

  it('never overwrites a row finalized with a different PR', () => {
    const id = randomUUID();
    insertRecord(id);
    attachPullRequestPr(id, 42, 'https://github.com/owner/name/pull/42');

    expect(() => attachPullRequestPr(id, 43, 'https://github.com/owner/name/pull/43')).toThrow(
      /already finalized/,
    );
    expect(row(id)?.pr_number).toBe(42);
  });

  it('is idempotent for the same PR on a duplicate retry', () => {
    const id = randomUUID();
    insertRecord(id);
    attachPullRequestPr(id, 42, 'https://github.com/owner/name/pull/42');

    expect(() =>
      attachPullRequestPr(id, 42, 'https://github.com/owner/name/pull/42'),
    ).not.toThrow();
  });
});
