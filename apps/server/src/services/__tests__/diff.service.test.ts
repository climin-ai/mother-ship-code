import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '../../config.js';
import { runGit, runGitRaw } from '../git.service.js';
import { getDiff, shipPullRequest, type ShipPullRequestInput } from '../diff.service.js';

/**
 * A2: the PR shipping flow must always target the default branch, and a failed
 * push must leave the checkout exactly as it was so the operator can retry.
 *
 * A local bare repository stands in for GitHub; only the REST call is stubbed.
 */
const DEFAULT_BRANCH = 'main';

let root: string;
let bare: string;

async function git(args: string[], cwd: string): Promise<void> {
  await runGit(args, { cwd });
}

async function head(cwd: string): Promise<string> {
  const { stdout } = await runGitRaw(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd });
  return stdout.trim();
}

beforeEach(async () => {
  const base = path.resolve(
    config.workspacesDir,
    `a2-${Date.now()}-${Math.random().toString(16).slice(2)}`,
  );
  root = path.join(base, 'proj');
  bare = path.join(base, 'origin.git');

  await fs.mkdir(root, { recursive: true });
  await fs.mkdir(bare, { recursive: true });

  await git(['init', '--bare', '-q'], bare);
  await git(['init', '-q', '-b', DEFAULT_BRANCH], root);
  await fs.writeFile(path.join(root, 'README.md'), 'hello\n');
  await git(['add', '-A'], root);
  await git(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init'], root);
  await git(['remote', 'add', 'origin', bare], root);
  await git(['push', '-q', 'origin', DEFAULT_BRANCH], root);
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await fs.rm(path.dirname(root), { recursive: true, force: true });
});

function shipInput(snapshotId: string, branchName: string): ShipPullRequestInput {
  return {
    workspaceId: 'ws-a2',
    root,
    repoUrl: 'https://github.com/owner/name',
    githubPat: 'ghp_test',
    snapshotId,
    branchName,
    commitMessage: 'test commit',
    prTitle: 'Test PR',
    prBody: 'body',
    baseBranch: DEFAULT_BRANCH,
  } as ShipPullRequestInput;
}

describe('shipPullRequest', () => {
  it('targets the default branch every time, even after a previous ship', async () => {
    const bodies: Array<{ base?: string; head?: string }> = [];

    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
      bodies.push(JSON.parse(init.body) as { base?: string; head?: string });
      return new Response(
        JSON.stringify({
          number: bodies.length,
          html_url: `https://github.com/o/n/pull/${bodies.length}`,
        }),
        { status: 201, headers: { 'content-type': 'application/json' } },
      );
    });

    await fs.writeFile(path.join(root, 'README.md'), 'hello\nsecond\n');
    const first = await getDiff('ws-a2', root);
    await shipPullRequest(shipInput(first.snapshot_id as string, 'feat-one'));

    // The checkout must be back on the default branch after shipping.
    expect(await head(root)).toBe(DEFAULT_BRANCH);

    await fs.writeFile(path.join(root, 'other.txt'), 'another\n');
    const second = await getDiff('ws-a2', root);
    await shipPullRequest(shipInput(second.snapshot_id as string, 'feat-two'));

    expect(bodies).toHaveLength(2);
    expect(bodies[0]?.base).toBe(DEFAULT_BRANCH);
    // The regression: the second PR used to be based on "feat-one".
    expect(bodies[1]?.base).toBe(DEFAULT_BRANCH);
    expect(bodies[1]?.head).toBe('feat-two');
  });

  it('reviews .env.example but hides .env (B3)', async () => {
    await fs.writeFile(path.join(root, '.env.example'), 'API_KEY=\n');
    await fs.writeFile(path.join(root, '.env'), 'API_KEY=real-secret\n');

    const diff = await getDiff('ws-b3', root);
    const paths = diff.files.map((file) => file.path);

    // The template is a normal tracked file; the real file must never be reviewable.
    expect(paths).toContain('.env.example');
    expect(paths).not.toContain('.env');
  });

  it('rolls back to the original branch when the push fails', async () => {
    await git(
      ['remote', 'set-url', 'origin', path.join(path.dirname(root), 'does-not-exist.git')],
      root,
    );

    await fs.writeFile(path.join(root, 'README.md'), 'hello\nbroken push\n');
    const diff = await getDiff('ws-a2', root);

    await expect(
      shipPullRequest(shipInput(diff.snapshot_id as string, 'feat-broken')),
    ).rejects.toThrow();

    // The change must still be shippable: on the original branch, still dirty.
    expect(await head(root)).toBe(DEFAULT_BRANCH);

    const { stdout: status } = await runGitRaw(['status', '--porcelain'], { cwd: root });
    expect(status).toContain('README.md');

    const after = await getDiff('ws-a2', root);
    expect(after.snapshot_id).not.toBeNull();

    // (d) Once the remote is reachable again, the same branch name is reusable.
    await git(['remote', 'set-url', 'origin', bare], root);

    vi.stubGlobal(
      'fetch',
      async () =>
        new Response(JSON.stringify({ number: 7, html_url: 'https://github.com/o/n/pull/7' }), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        }),
    );

    const retried = await shipPullRequest(shipInput(after.snapshot_id as string, 'feat-broken'));

    expect(retried.branch_name).toBe('feat-broken');
    expect(retried.pr_number).toBe(7);
    expect(await head(root)).toBe(DEFAULT_BRANCH);
  });
});
