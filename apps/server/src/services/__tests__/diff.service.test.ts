import { execFileSync } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '../../config.js';
import { runGit } from '../git.service.js';
import { getDiff, revertWorkspaceChanges } from '../diff.service.js';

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
  execFileSync('git', ['init', '-q', '-b', DEFAULT_BRANCH], { cwd: root });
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

describe('G7.5 revertWorkspaceChanges', () => {
  it('reverts tracked edits, staged new files and untracked files back to clean HEAD', async () => {
    await fs.writeFile(path.join(root, 'tracked.txt'), 'initial tracked\n');
    await runGit(['add', 'tracked.txt'], { cwd: root });
    await runGit(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'add tracked'], {
      cwd: root,
    });
    await fs.writeFile(path.join(root, 'README.md'), 'changed staged\n');
    await runGit(['add', 'README.md'], { cwd: root });
    await fs.writeFile(path.join(root, 'tracked.txt'), 'changed unstaged\n');
    await fs.writeFile(path.join(root, 'staged-new.txt'), 'new staged\n');
    await runGit(['add', 'staged-new.txt'], { cwd: root });
    await fs.writeFile(path.join(root, 'untracked.txt'), 'untracked\n');

    const diff = await getDiff('ws-revert', root);
    expect(diff.snapshot_id).not.toBeNull();

    const result = await revertWorkspaceChanges({
      workspaceId: 'ws-revert',
      root,
      snapshotId: diff.snapshot_id!,
    });

    expect(result.reverted).toBe(true);
    expect(result.reverted_paths.sort()).toEqual([
      'README.md',
      'staged-new.txt',
      'tracked.txt',
      'untracked.txt',
    ]);
    expect(await fs.readFile(path.join(root, 'README.md'), 'utf8')).toBe('hello\n');
    expect(await fs.readFile(path.join(root, 'tracked.txt'), 'utf8')).toBe('initial tracked\n');
    await expect(fs.stat(path.join(root, 'staged-new.txt'))).rejects.toThrow();
    await expect(fs.stat(path.join(root, 'untracked.txt'))).rejects.toThrow();
    const status = await runGit(['status', '--porcelain'], { cwd: root });
    expect(status.stdout.trim()).toBe('');
  });

  it('supports a reviewed paths subset and rejects stale, unknown and protected paths', async () => {
    await fs.writeFile(path.join(root, 'README.md'), 'changed one\n');
    await fs.writeFile(path.join(root, 'other.txt'), 'other change\n');
    await fs.writeFile(path.join(root, '.env'), 'SECRET=1\n');

    const diff = await getDiff('ws-revert', root);
    expect(diff.snapshot_id).not.toBeNull();

    const partial = await revertWorkspaceChanges({
      workspaceId: 'ws-revert',
      root,
      snapshotId: diff.snapshot_id!,
      paths: ['README.md'],
    });
    expect(partial.reverted_paths).toEqual(['README.md']);
    expect(await fs.readFile(path.join(root, 'README.md'), 'utf8')).toBe('hello\n');
    expect(await fs.readFile(path.join(root, 'other.txt'), 'utf8')).toBe('other change\n');

    const refreshed = await getDiff('ws-revert', root);
    await expect(
      revertWorkspaceChanges({
        workspaceId: 'ws-revert',
        root,
        snapshotId: diff.snapshot_id!,
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });

    await expect(
      revertWorkspaceChanges({
        workspaceId: 'ws-revert',
        root,
        snapshotId: refreshed.snapshot_id!,
        paths: ['missing.txt'],
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    await expect(
      revertWorkspaceChanges({
        workspaceId: 'ws-revert',
        root,
        snapshotId: refreshed.snapshot_id!,
        paths: ['.env'],
      }),
    ).rejects.toMatchObject({ code: 'SANDBOX_VIOLATION' });

    await expect(
      revertWorkspaceChanges({
        workspaceId: 'ws-revert',
        root,
        snapshotId: refreshed.snapshot_id!,
        paths: ['../outside.txt'],
      }),
    ).rejects.toMatchObject({ code: 'SANDBOX_VIOLATION' });
  });

  it('refuses to revert a symlink reviewed as an untracked file', async () => {
    await fs.writeFile(path.join(root, 'target.txt'), 'target\n');
    await fs.symlink(path.join(root, 'target.txt'), path.join(root, 'link.txt'));

    const diff = await getDiff('ws-revert', root);
    expect(diff.snapshot_id).not.toBeNull();

    await expect(
      revertWorkspaceChanges({
        workspaceId: 'ws-revert',
        root,
        snapshotId: diff.snapshot_id!,
        paths: ['link.txt'],
      }),
    ).rejects.toMatchObject({ code: 'SANDBOX_VIOLATION' });
  });

  it('reverts an untracked file in a nested directory', async () => {
    await fs.mkdir(path.join(root, 'nested', 'deep'), { recursive: true });
    await fs.writeFile(path.join(root, 'nested', 'deep', 'untracked.txt'), 'nested\n');

    const diff = await getDiff('ws-revert', root);
    expect(diff.snapshot_id).not.toBeNull();

    const result = await revertWorkspaceChanges({
      workspaceId: 'ws-revert',
      root,
      snapshotId: diff.snapshot_id!,
      paths: ['nested/deep/untracked.txt'],
    });
    expect(result.reverted_paths).toEqual(['nested/deep/untracked.txt']);
    await expect(fs.stat(path.join(root, 'nested', 'deep', 'untracked.txt'))).rejects.toThrow();
  });

  it('does not follow a parent symlink swapped in before untracked unlink', async () => {
    const parentDir = path.join(root, 'dir');
    await fs.mkdir(parentDir, { recursive: true });
    await fs.writeFile(path.join(parentDir, 'untracked.txt'), 'inside-original\n');

    const diff = await getDiff('ws-revert', root);
    expect(diff.snapshot_id).not.toBeNull();

    const outsideDir = path.join(path.dirname(root), 'outside-revert-dir');
    const backupDir = path.join(path.dirname(root), 'backup-revert-dir');
    await fs.mkdir(outsideDir, { recursive: true });
    const outsideFile = path.join(outsideDir, 'untracked.txt');
    await fs.writeFile(outsideFile, 'outside-sentinel\n');

    const originalUnlink = fs.unlink.bind(fs);
    let triggered = false;
    const spy = vi.spyOn(fs, 'unlink').mockImplementation((async (
      target: Parameters<typeof fs.unlink>[0],
    ) => {
      if (!triggered && String(target).includes('/proc/self/fd/')) {
        triggered = true;
        fsSync.renameSync(parentDir, backupDir);
        fsSync.symlinkSync(outsideDir, parentDir);
      }
      return originalUnlink(target);
    }) as typeof fs.unlink);

    try {
      const result = await revertWorkspaceChanges({
        workspaceId: 'ws-revert',
        root,
        snapshotId: diff.snapshot_id!,
        paths: ['dir/untracked.txt'],
      });
      expect(result.reverted).toBe(true);
      expect(triggered).toBe(true);
      expect(await fs.readFile(outsideFile, 'utf8')).toBe('outside-sentinel\n');
      await expect(fs.stat(path.join(backupDir, 'untracked.txt'))).rejects.toThrow();
    } finally {
      spy.mockRestore();
      await fs.unlink(parentDir).catch(() => undefined);
      await fs.rm(backupDir, { recursive: true, force: true }).catch(() => undefined);
      await fs.rm(outsideDir, { recursive: true, force: true }).catch(() => undefined);
    }
  });
});

describe('AUD-05 workspace slug binding for revert', () => {
  it('rejects contradictory and symlinked roots before mutating files', async () => {
    const slug = `revert-slug-${Date.now().toString(36)}`;
    const slugRoot = path.join(config.workspacesDir, slug);
    await fs.mkdir(slugRoot, { recursive: true });
    try {
      execFileSync('git', ['init', '-q', '-b', DEFAULT_BRANCH], { cwd: slugRoot });
      await fs.writeFile(path.join(slugRoot, 'README.md'), 'hello\n');
      await runGit(['add', '-A'], { cwd: slugRoot });
      await runGit(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init'], {
        cwd: slugRoot,
      });
      await fs.writeFile(path.join(slugRoot, 'README.md'), 'changed\n');
      const diff = await getDiff('ws-slug', slugRoot);
      expect(diff.snapshot_id).not.toBeNull();

      await expect(
        revertWorkspaceChanges({
          workspaceId: 'ws-slug',
          root: slugRoot,
          workspaceSlug: 'different-slug',
          snapshotId: diff.snapshot_id!,
        }),
      ).rejects.toMatchObject({ code: 'SANDBOX_VIOLATION' });

      const link = path.join(path.dirname(slugRoot), `${slug}-link`);
      await fs.symlink(slugRoot, link);
      try {
        await expect(
          revertWorkspaceChanges({
            workspaceId: 'ws-slug',
            root: link,
            workspaceSlug: slug,
            snapshotId: diff.snapshot_id!,
          }),
        ).rejects.toMatchObject({ code: 'SANDBOX_VIOLATION' });
        expect(await fs.readFile(path.join(slugRoot, 'README.md'), 'utf8')).toBe('changed\n');

        const ok = await revertWorkspaceChanges({
          workspaceId: 'ws-slug',
          root: slugRoot,
          workspaceSlug: slug,
          snapshotId: diff.snapshot_id!,
        });
        expect(ok.reverted).toBe(true);
        expect(await fs.readFile(path.join(slugRoot, 'README.md'), 'utf8')).toBe('hello\n');
      } finally {
        await fs.unlink(link).catch(() => undefined);
      }
    } finally {
      await fs.rm(slugRoot, { recursive: true, force: true }).catch(() => undefined);
    }
  });
});

describe('B2 diff review containment', () => {
  const O = fsSync.constants;

  it('rejects a symlinked workspace root and sanitizes the error', async () => {
    const rootLink = path.join(path.dirname(root), 'root-link');
    await fs.symlink(root, rootLink);
    try {
      const error = await getDiff('ws-b2', rootLink).catch((caught: unknown) => caught);
      expect(error).toMatchObject({ code: 'SANDBOX_VIOLATION' });
      const value = error as { message?: string; details?: unknown };
      const serialized = JSON.stringify({ message: value.message, details: value.details });
      expect(serialized).not.toContain(root);
      expect(serialized).not.toContain(config.workspacesDir);
    } finally {
      await fs.unlink(rootLink).catch(() => undefined);
    }
  });

  it('refuses a symlink swapped into a reviewed file between lstat and open', async () => {
    const target = path.join(root, 'README.md');
    const backup = path.join(root, 'README-original.md');
    const outside = path.join(path.dirname(root), 'outside-review-secret.txt');
    await fs.writeFile(target, 'review-original\n');
    await fs.writeFile(outside, 'outside-review-sentinel\n');

    const originalOpen = fs.open.bind(fs);
    let triggered = false;
    const spy = vi.spyOn(fs, 'open').mockImplementation((async (
      file: Parameters<typeof fs.open>[0],
      flags?: Parameters<typeof fs.open>[1],
      mode?: Parameters<typeof fs.open>[2],
    ) => {
      if (
        !triggered &&
        String(file) === target &&
        typeof flags === 'number' &&
        (flags & (O.O_NOFOLLOW ?? 0)) !== 0
      ) {
        triggered = true;
        fsSync.renameSync(target, backup);
        fsSync.symlinkSync(outside, target);
      }
      return originalOpen(file, flags, mode);
    }) as typeof fs.open);

    try {
      await expect(getDiff('ws-b2', root)).rejects.toMatchObject({ code: 'SANDBOX_VIOLATION' });
      expect(triggered).toBe(true);
      expect(await fs.readFile(outside, 'utf8')).toBe('outside-review-sentinel\n');
      expect(await fs.readFile(backup, 'utf8')).toBe('review-original\n');
    } finally {
      spy.mockRestore();
      await fs.unlink(target).catch(() => undefined);
      await fs.unlink(backup).catch(() => undefined);
      await fs.unlink(outside).catch(() => undefined);
    }
  });

  it('refuses a FIFO swapped into a reviewed file between lstat and open without blocking', async () => {
    const target = path.join(root, 'README.md');
    const backup = path.join(root, 'README-fifo-original.md');
    await fs.writeFile(target, 'review-fifo-original\n');

    const originalOpen = fs.open.bind(fs);
    let triggered = false;
    const spy = vi.spyOn(fs, 'open').mockImplementation((async (
      file: Parameters<typeof fs.open>[0],
      flags?: Parameters<typeof fs.open>[1],
      mode?: Parameters<typeof fs.open>[2],
    ) => {
      if (
        !triggered &&
        String(file) === target &&
        typeof flags === 'number' &&
        (flags & (O.O_NOFOLLOW ?? 0)) !== 0
      ) {
        triggered = true;
        fsSync.renameSync(target, backup);
        execFileSync('mkfifo', [target]);
      }
      return originalOpen(file, flags, mode);
    }) as typeof fs.open);

    try {
      const started = Date.now();
      await expect(getDiff('ws-b2', root)).rejects.toMatchObject({ code: 'CONFLICT' });
      expect(Date.now() - started).toBeLessThan(2_000);
      expect(triggered).toBe(true);
      expect(await fs.readFile(backup, 'utf8')).toBe('review-fifo-original\n');
    } finally {
      spy.mockRestore();
      await fs.unlink(target).catch(() => undefined);
      await fs.unlink(backup).catch(() => undefined);
    }
  });
});
