import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { config } from '../../config.js';
import { runGit } from '../git.service.js';
import { getDiff } from '../diff.service.js';

/**
 * The review preview. Shipping is covered by `ship.service.test.ts`, which needs
 * a database row for the workspace and a URL-aware GitHub stub; the A2 assertions
 * that used to live here moved there and were extended for D5.
 */
const DEFAULT_BRANCH = 'main';

let root: string;

beforeEach(async () => {
  const base = path.resolve(
    config.workspacesDir,
    `diff-${Date.now()}-${Math.random().toString(16).slice(2)}`,
  );
  root = path.join(base, 'proj');

  await fs.mkdir(root, { recursive: true });
  await runGit(['init', '-q', '-b', DEFAULT_BRANCH], { cwd: root });
  await fs.writeFile(path.join(root, 'README.md'), 'hello\n');
  await runGit(['add', '-A'], { cwd: root });
  await runGit(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init'], {
    cwd: root,
  });
});

afterEach(async () => {
  await fs.rm(path.dirname(root), { recursive: true, force: true });
});

describe('getDiff', () => {
  it('reviews .env.example but hides .env (B3)', async () => {
    await fs.writeFile(path.join(root, '.env.example'), 'API_KEY=\n');
    await fs.writeFile(path.join(root, '.env'), 'API_KEY=real-secret\n');

    const diff = await getDiff('ws-b3', root);
    const paths = diff.files.map((file) => file.path);

    // The template is a normal tracked file; the real file must never be reviewable.
    expect(paths).toContain('.env.example');
    expect(paths).not.toContain('.env');
  });

  it('binds the snapshot to the workspace, HEAD and file hashes', async () => {
    await fs.writeFile(path.join(root, 'README.md'), 'hello\nchanged\n');

    const first = await getDiff('ws-1', root);
    const second = await getDiff('ws-1', root);
    const other = await getDiff('ws-2', root);

    expect(first.snapshot_id).toBe(second.snapshot_id);
    // A different workspace must not share a snapshot id.
    expect(other.snapshot_id).not.toBe(first.snapshot_id);
  });

  it('refuses to produce a snapshot when the preview is truncated', async () => {
    // Larger than the 250 KB HTTP preview cap.
    await fs.writeFile(path.join(root, 'huge.txt'), `${'x'.repeat(300 * 1024)}\n`);

    const diff = await getDiff('ws-1', root);

    expect(diff.truncated).toBe(true);
    expect(diff.snapshot_id).toBeNull();
  });
});

describe('D5-R22 repository boundaries for reviewed files', () => {
  it('reviews a regular file', async () => {
    await fs.writeFile(path.join(root, 'ok.txt'), 'ok\n');
    const diff = await getDiff('ws-1', root);

    expect(diff.files.map((file) => file.path)).toContain('ok.txt');
    expect(diff.snapshot_id).not.toBeNull();
  });

  it('refuses a symlink that escapes the repository', async () => {
    await fs.symlink('/etc/passwd', path.join(root, 'escape.txt'));

    await expect(getDiff('ws-1', root)).rejects.toMatchObject({ code: 'SANDBOX_VIOLATION' });
  });

  it('refuses a symlink into a sibling directory', async () => {
    const sibling = path.join(path.dirname(root), 'sibling');
    await fs.mkdir(sibling, { recursive: true });
    await fs.writeFile(path.join(sibling, 'secret.txt'), 'secret\n');
    await fs.symlink(path.join(sibling, 'secret.txt'), path.join(root, 'sibling.txt'));

    await expect(getDiff('ws-1', root)).rejects.toMatchObject({ code: 'SANDBOX_VIOLATION' });
  });

  it('refuses a symlink that resolves to a protected file', async () => {
    await fs.writeFile(path.join(root, '.env'), 'SECRET=1\n');
    await fs.symlink(path.join(root, '.env'), path.join(root, 'env-link.txt'));

    await expect(getDiff('ws-1', root)).rejects.toMatchObject({ code: 'SANDBOX_VIOLATION' });
  });

  it('refuses a tracked file replaced by a special file', async () => {
    // A FIFO in place of a tracked file: git reports a type change, and the
    // review must refuse rather than block reading it.
    await fs.rm(path.join(root, 'README.md'));
    execFileSync('mkfifo', [path.join(root, 'README.md')]);

    await expect(getDiff('ws-1', root)).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('reviews a tracked deletion without reading a file', async () => {
    await fs.rm(path.join(root, 'README.md'));
    await runGit(['add', '-A'], { cwd: root });

    const diff = await getDiff('ws-1', root);
    const entry = diff.files.find((file) => file.path === 'README.md');

    expect(entry?.status).toBe('D');
    expect(entry?.hash).toBe('deleted');
    expect(diff.diff).toContain('-hello');
  });
});

describe('D5-R23 baseline retrieval', () => {
  /** Removes a blob object so `git cat-file` fails while `ls-tree` still lists it. */
  async function breakBaseline(relative: string): Promise<void> {
    const oid = execFileSync('git', ['rev-parse', `HEAD:${relative}`], { cwd: root })
      .toString()
      .trim();
    await fs.rm(path.join(root, '.git', 'objects', oid.slice(0, 2), oid.slice(2)), {
      force: true,
    });
  }

  it('refuses a modified file whose baseline cannot be read', async () => {
    await breakBaseline('README.md');
    await fs.writeFile(path.join(root, 'README.md'), 'hello\nchanged\n');

    await expect(getDiff('ws-1', root)).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('refuses a deleted file whose baseline cannot be read', async () => {
    await breakBaseline('README.md');
    await fs.rm(path.join(root, 'README.md'));

    await expect(getDiff('ws-1', root)).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('reports a mode-only change in the preview', async () => {
    await fs.chmod(path.join(root, 'README.md'), 0o755);

    const diff = await getDiff('ws-1', root);

    expect(diff.diff).toContain('old mode 100644');
    expect(diff.diff).toContain('new mode 100755');
    // The mode is part of the snapshot, so a later chmod invalidates it.
    expect(diff.snapshot_id).not.toBeNull();
  });

  it('still reviews valid additions and deletions', async () => {
    await fs.writeFile(path.join(root, 'added.txt'), 'added\n');
    await fs.rm(path.join(root, 'README.md'));

    const diff = await getDiff('ws-1', root);
    const statuses = Object.fromEntries(diff.files.map((file) => [file.path, file.status]));

    expect(statuses['added.txt']).toBe('A');
    expect(statuses['README.md']).toBe('D');
  });
});
