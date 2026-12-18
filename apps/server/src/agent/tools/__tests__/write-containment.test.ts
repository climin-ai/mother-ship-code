import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '../../../config.js';
import { executeWriteFile } from '../write-file.js';
import { runTool, type SandboxContext } from '../index.js';

/**
 * Security B1 — write_file containment regression matrix.
 *
 * All fixtures are disposable directories under a temporary root. No real
 * workspace, environment file or credential is used.
 */
let tempRoot: string;
let workspaceRoot: string;
let siblingRoot: string;
let outsideRoot: string;
let originalWorkspacesDir: string;

function ctx(overrides: Partial<SandboxContext> = {}): SandboxContext {
  return { workspaceRoot, workspaceSlug: 'alpha', mode: 'workspace_jail', ...overrides };
}

function ctxForSlug(slug: string): SandboxContext {
  return {
    workspaceRoot: path.join(config.workspacesDir, slug),
    workspaceSlug: slug,
    mode: 'workspace_jail',
  };
}

async function write(
  relativePath: string,
  content: string,
  overrides: Partial<SandboxContext> = {},
) {
  return runTool('write_file', ctx(overrides), { path: relativePath, content });
}

type OpenFn = typeof fs.open;

/** Intercept a specific final open so a race can be reproduced deterministically. */
function interceptOpen(
  suffix: string,
  matchesFlags: (flags: number) => boolean,
  action: (file: string) => void,
) {
  const originalOpen = fs.open.bind(fs);
  let triggered = false;
  const spy = vi.spyOn(fs, 'open').mockImplementation((async (
    file: Parameters<OpenFn>[0],
    flags?: Parameters<OpenFn>[1],
    mode?: Parameters<OpenFn>[2],
  ) => {
    const pathname = String(file);
    if (
      !triggered &&
      pathname.endsWith(suffix) &&
      typeof flags === 'number' &&
      matchesFlags(flags)
    ) {
      triggered = true;
      action(pathname);
    }
    return originalOpen(file, flags, mode);
  }) as OpenFn);

  return { spy, triggered: () => triggered };
}

const O = fsSync.constants;
// Identify the target write open by path and write intent, independent of
// O_CREAT/O_EXCL/O_NOFOLLOW so protection mutations still reach the fixture.
const isWriteAttempt = (flags: number): boolean => (flags & O.O_WRONLY) === O.O_WRONLY;
const isDirectoryOpen = (flags: number): boolean => (flags & O.O_DIRECTORY) === O.O_DIRECTORY;

beforeAll(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'mothership-b1-write-'));
  originalWorkspacesDir = config.workspacesDir;
  config.workspacesDir = path.join(tempRoot, 'workspaces');
  workspaceRoot = path.join(config.workspacesDir, 'alpha');
  siblingRoot = path.join(config.workspacesDir, 'beta');
  outsideRoot = path.join(tempRoot, 'outside');

  await fs.mkdir(path.join(workspaceRoot, 'src'), { recursive: true });
  await fs.mkdir(path.join(workspaceRoot, '.git'), { recursive: true });
  await fs.mkdir(siblingRoot, { recursive: true });
  await fs.mkdir(outsideRoot, { recursive: true });

  await fs.writeFile(path.join(workspaceRoot, '.env'), 'SECRET=b1-sentinel\n');
  await fs.writeFile(path.join(workspaceRoot, '.git', 'config'), '[core]\nsentinel\n');
  await fs.writeFile(path.join(siblingRoot, 'secret.txt'), 'sibling-sentinel\n');
  await fs.writeFile(path.join(outsideRoot, 'sentinel.txt'), 'outside-sentinel\n');
});

afterAll(async () => {
  config.workspacesDir = originalWorkspacesDir;
  await fs.rm(tempRoot, { recursive: true, force: true });
});

beforeEach(async () => {
  await fs.mkdir(path.join(workspaceRoot, 'src'), { recursive: true });
});

describe('B1 valid writes', () => {
  it('creates and updates UTF-8 files with accurate byte counts and messages', async () => {
    const created = await executeWriteFile(ctx(), {
      path: 'src/hello.txt',
      content: 'hello\n',
    });
    expect(created).toEqual({ ok: true, output: 'Created src/hello.txt (6 bytes)' });
    expect(await fs.readFile(path.join(workspaceRoot, 'src', 'hello.txt'), 'utf8')).toBe('hello\n');

    const updated = await executeWriteFile(ctx(), {
      path: 'src/hello.txt',
      content: 'héllo 🌍',
    });
    expect(updated).toEqual({ ok: true, output: 'Updated src/hello.txt (11 bytes)' });
    expect(await fs.readFile(path.join(workspaceRoot, 'src', 'hello.txt'), 'utf8')).toBe(
      'héllo 🌍',
    );
  });

  it('replaces longer content with shorter content and writes empty content', async () => {
    await write('src/short.txt', 'this is much longer content\n');
    const shorter = await write('src/short.txt', 'x');
    expect(shorter).toEqual({ ok: true, output: 'Updated src/short.txt (1 bytes)' });
    expect(await fs.readFile(path.join(workspaceRoot, 'src', 'short.txt'), 'utf8')).toBe('x');

    const empty = await write('src/empty.txt', '');
    expect(empty).toEqual({ ok: true, output: 'Created src/empty.txt (0 bytes)' });
    expect(await fs.readFile(path.join(workspaceRoot, 'src', 'empty.txt'), 'utf8')).toBe('');

    const emptyUpdate = await write('src/short.txt', '');
    expect(emptyUpdate).toEqual({ ok: true, output: 'Updated src/short.txt (0 bytes)' });
    expect(await fs.readFile(path.join(workspaceRoot, 'src', 'short.txt'), 'utf8')).toBe('');
  });

  it('preserves executable permissions on existing files', async () => {
    const script = path.join(workspaceRoot, 'src', 'run.sh');
    await fs.writeFile(script, '#!/bin/sh\necho old\n', { mode: 0o755 });
    await fs.chmod(script, 0o755);

    const result = await write('src/run.sh', '#!/bin/sh\necho new\n');
    expect(result.ok).toBe(true);
    expect((fsSync.statSync(script).mode & 0o777).toString(8)).toBe('755');
    expect(await fs.readFile(script, 'utf8')).toBe('#!/bin/sh\necho new\n');
  });

  it('supports Unicode filenames and contents', async () => {
    const result = await write('src/日本語-😀.txt', 'こんにちは 🌍\n');
    expect(result.ok).toBe(true);
    expect(result.output).toContain('Created src/日本語-😀.txt');
    expect(await fs.readFile(path.join(workspaceRoot, 'src', '日本語-😀.txt'), 'utf8')).toBe(
      'こんにちは 🌍\n',
    );
  });

  it('continues to refuse read_only writes and permits documented env templates', async () => {
    const readonly = await write('src/blocked.ts', 'x', { mode: 'read_only' });
    expect(readonly).toMatchObject({ ok: false, blocked: 'sandbox_violation' });
    await expect(fs.stat(path.join(workspaceRoot, 'src', 'blocked.ts'))).rejects.toThrow();

    const example = await write('.env.example', 'SECRET=\n');
    expect(example.ok).toBe(true);
    expect(await fs.readFile(path.join(workspaceRoot, '.env.example'), 'utf8')).toBe('SECRET=\n');

    await fs.mkdir(path.join(workspaceRoot, 'apps', 'web'), { recursive: true });
    const sample = await write('apps/web/.env.sample', 'SECRET=\n');
    expect(sample.ok).toBe(true);
  });
});

describe('B1 protected destinations', () => {
  it('keeps .git and protected environment files immutable, including nested paths', async () => {
    for (const [target, content] of [
      ['.env', 'changed\n'],
      ['.env.local', 'changed\n'],
      ['src/.env.production', 'changed\n'],
      ['.git/config', 'changed\n'],
      ['.git/objects/evil', 'changed\n'],
    ] as const) {
      const result = await write(target, content);
      expect(result, target).toMatchObject({ ok: false, blocked: 'sandbox_violation' });
    }

    expect(await fs.readFile(path.join(workspaceRoot, '.env'), 'utf8')).toBe(
      'SECRET=b1-sentinel\n',
    );
    expect(await fs.readFile(path.join(workspaceRoot, '.git', 'config'), 'utf8')).toBe(
      '[core]\nsentinel\n',
    );
    await expect(fs.stat(path.join(workspaceRoot, '.env.local'))).rejects.toThrow();
    await expect(fs.stat(path.join(workspaceRoot, 'src', '.env.production'))).rejects.toThrow();
    await expect(fs.stat(path.join(workspaceRoot, '.git', 'objects', 'evil'))).rejects.toThrow();
  });

  it('refuses indirect links toward protected destinations without modifying them', async () => {
    await fs.symlink(path.join(workspaceRoot, '.env'), path.join(workspaceRoot, 'env-link'));
    const linkResult = await write('env-link', 'changed\n');
    expect(linkResult).toMatchObject({ ok: false, blocked: 'sandbox_violation' });
    expect(await fs.readFile(path.join(workspaceRoot, '.env'), 'utf8')).toBe(
      'SECRET=b1-sentinel\n',
    );

    await fs.link(path.join(workspaceRoot, '.env'), path.join(workspaceRoot, 'env-hard-link'));
    const hardResult = await write('env-hard-link', 'changed\n');
    expect(hardResult).toMatchObject({ ok: false, blocked: 'sandbox_violation' });
    expect(await fs.readFile(path.join(workspaceRoot, '.env'), 'utf8')).toBe(
      'SECRET=b1-sentinel\n',
    );
  });
});

describe('B1 symbolic links', () => {
  it('refuses dangling final-component symlinks inside and outside the workspace', async () => {
    const outsideTarget = path.join(outsideRoot, 'created-by-symlink.txt');
    await fs.symlink(outsideTarget, path.join(workspaceRoot, 'dangling-out'));
    const outside = await executeWriteFile(ctx(), {
      path: 'dangling-out',
      content: 'pwned\n',
    }).catch((error: unknown) => error);
    expect(outside).toMatchObject({ code: 'SANDBOX_VIOLATION' });
    await expect(fs.stat(outsideTarget)).rejects.toThrow();

    const insideTarget = path.join(workspaceRoot, 'inside-target.txt');
    await fs.symlink(insideTarget, path.join(workspaceRoot, 'dangling-in'));
    const inside = await executeWriteFile(ctx(), {
      path: 'dangling-in',
      content: 'pwned\n',
    }).catch((error: unknown) => error);
    expect(inside).toMatchObject({ code: 'SANDBOX_VIOLATION' });
    await expect(fs.stat(insideTarget)).rejects.toThrow();
  });

  it('refuses existing symlinks and unsafe parent-directory links', async () => {
    await fs.symlink(
      path.join(workspaceRoot, 'src', 'existing-target.txt'),
      path.join(workspaceRoot, 'existing-link'),
    );
    const existing = await write('existing-link', 'changed\n');
    expect(existing).toMatchObject({ ok: false, blocked: 'sandbox_violation' });
    await expect(fs.stat(path.join(workspaceRoot, 'src', 'existing-target.txt'))).rejects.toThrow();

    await fs.symlink(path.join(workspaceRoot, 'src'), path.join(workspaceRoot, 'parent-link'));
    const parentLink = await write('parent-link/new-via-link.txt', 'changed\n');
    expect(parentLink).toMatchObject({ ok: false, blocked: 'sandbox_violation' });
    await expect(fs.stat(path.join(workspaceRoot, 'src', 'new-via-link.txt'))).rejects.toThrow();

    await fs.symlink(outsideRoot, path.join(workspaceRoot, 'escape-parent'));
    const escapeParent = await write('escape-parent/new-outside.txt', 'changed\n');
    expect(escapeParent).toMatchObject({ ok: false, blocked: 'sandbox_violation' });
    await expect(fs.stat(path.join(outsideRoot, 'new-outside.txt'))).rejects.toThrow();
  });
});

describe('B1-R1 trusted workspace root validation', () => {
  it('accepts the authorized workspace root for new and existing writes', async () => {
    const created = await write('src/r1-valid-new.txt', 'new\n');
    expect(created).toEqual({ ok: true, output: 'Created src/r1-valid-new.txt (4 bytes)' });
    const updated = await write('src/r1-valid-new.txt', 'updated\n');
    expect(updated).toEqual({ ok: true, output: 'Updated src/r1-valid-new.txt (8 bytes)' });
    expect(await fs.readFile(path.join(workspaceRoot, 'src', 'r1-valid-new.txt'), 'utf8')).toBe(
      'updated\n',
    );
  });

  it('rejects contradictory workspace root identities and invalid slugs before mutation', async () => {
    const sentinel = path.join(workspaceRoot, 'src', 'r1-root-sentinel.txt');
    await fs.writeFile(sentinel, 'root-sentinel\n');
    const unrelated = path.join(siblingRoot, 'secret.txt');
    const attempts: Array<[string, Partial<SandboxContext>]> = [
      ['wrong-path', { workspaceRoot: siblingRoot }],
      ['wrong-slug', { workspaceSlug: 'beta' }],
      ['missing-slug', { workspaceSlug: undefined }],
      ['traversal-slug', { workspaceSlug: '../alpha' }],
    ];

    for (const [label, overrides] of attempts) {
      const update = await write('src/r1-root-sentinel.txt', 'changed\n', overrides);
      expect(update, label).toMatchObject({ ok: false, blocked: 'sandbox_violation' });
      expect(update.output, label).not.toContain(tempRoot);
      const create = await write('src/r1-root-new.txt', 'changed\n', overrides);
      expect(create, label).toMatchObject({ ok: false, blocked: 'sandbox_violation' });
      expect(create.output, label).not.toContain(tempRoot);
    }

    expect(await fs.readFile(sentinel, 'utf8')).toBe('root-sentinel\n');
    expect(await fs.readFile(unrelated, 'utf8')).toBe('sibling-sentinel\n');
    await expect(fs.stat(path.join(workspaceRoot, 'src', 'r1-root-new.txt'))).rejects.toThrow();
    await expect(fs.stat(path.join(siblingRoot, 'src', 'r1-root-new.txt'))).rejects.toThrow();
  });

  it('rejects a missing workspace root without creating entries', async () => {
    const slug = 'r1-missing-workspace';
    const rootPath = path.join(config.workspacesDir, slug);
    await expect(fs.stat(rootPath)).rejects.toThrow();

    for (const target of ['src/missing-update.txt', 'missing-new.txt']) {
      const result = await write(target, 'changed\n', ctxForSlug(slug));
      expect(result, target).toMatchObject({ ok: false, blocked: 'sandbox_violation' });
      expect(result.output, target).not.toContain(tempRoot);
    }

    await expect(fs.stat(rootPath)).rejects.toThrow();
    await expect(fs.stat(path.join(workspaceRoot, 'missing-new.txt'))).rejects.toThrow();
  });

  it('rejects a workspace root that is not a directory', async () => {
    const slug = 'r1-file-workspace';
    const rootPath = path.join(config.workspacesDir, slug);
    await fs.writeFile(rootPath, 'not-a-directory\n');
    try {
      for (const target of ['existing.txt', 'new.txt']) {
        const result = await write(target, 'changed\n', ctxForSlug(slug));
        expect(result, target).toMatchObject({ ok: false, blocked: 'sandbox_violation' });
        expect(result.output, target).not.toContain(tempRoot);
      }
      expect(await fs.readFile(rootPath, 'utf8')).toBe('not-a-directory\n');
    } finally {
      await fs.unlink(rootPath).catch(() => undefined);
    }
  });

  it.skipIf(typeof process.getuid === 'function' && process.getuid() === 0)(
    'rejects an inaccessible workspace root without mutation',
    async () => {
      const slug = 'r1-unreadable-workspace';
      const rootPath = path.join(config.workspacesDir, slug);
      const sentinel = path.join(rootPath, 'sentinel.txt');
      await fs.mkdir(path.join(rootPath, 'src'), { recursive: true });
      await fs.writeFile(sentinel, 'unreadable-sentinel\n');
      await fs.chmod(rootPath, 0o000);
      try {
        const update = await write('sentinel.txt', 'changed\n', ctxForSlug(slug));
        expect(update).toMatchObject({ ok: false, blocked: 'sandbox_violation' });
        expect(update.output).not.toContain(tempRoot);
        const create = await write('new.txt', 'changed\n', ctxForSlug(slug));
        expect(create).toMatchObject({ ok: false, blocked: 'sandbox_violation' });
        expect(create.output).not.toContain(tempRoot);
      } finally {
        await fs.chmod(rootPath, 0o755);
      }
      expect(await fs.readFile(sentinel, 'utf8')).toBe('unreadable-sentinel\n');
      await expect(fs.stat(path.join(rootPath, 'new.txt'))).rejects.toThrow();
      await fs.rm(rootPath, { recursive: true, force: true });
    },
  );

  it('rejects a symbolic-link workspace root and leaves outside entries untouched', async () => {
    const slug = 'r1-symlink-workspace';
    const rootPath = path.join(config.workspacesDir, slug);
    const outsideSentinel = path.join(outsideRoot, 'sentinel.txt');
    await fs.symlink(outsideRoot, rootPath);
    try {
      const update = await write('sentinel.txt', 'changed\n', ctxForSlug(slug));
      expect(update).toMatchObject({ ok: false, blocked: 'sandbox_violation' });
      expect(update.output).not.toContain(tempRoot);
      const create = await write('r1-symlink-new.txt', 'changed\n', ctxForSlug(slug));
      expect(create).toMatchObject({ ok: false, blocked: 'sandbox_violation' });
      expect(create.output).not.toContain(tempRoot);

      expect(await fs.readFile(outsideSentinel, 'utf8')).toBe('outside-sentinel\n');
      await expect(fs.stat(path.join(outsideRoot, 'r1-symlink-new.txt'))).rejects.toThrow();
      expect((await fs.lstat(rootPath)).isSymbolicLink()).toBe(true);
    } finally {
      await fs.unlink(rootPath).catch(() => undefined);
    }
  });

  it('rejects a workspace root whose identity changes before handle acquisition for an update', async () => {
    const slug = 'r1-race-existing';
    const rootPath = path.join(config.workspacesDir, slug);
    const backupPath = path.join(tempRoot, 'r1-race-existing-original');
    const originalSentinel = path.join(rootPath, 'src', 'sentinel.txt');
    const replacementSentinel = path.join(rootPath, 'src', 'sentinel.txt');
    await fs.mkdir(path.join(rootPath, 'src'), { recursive: true });
    await fs.writeFile(originalSentinel, 'original-sentinel\n');

    const { spy, triggered } = interceptOpen(`/${slug}`, isDirectoryOpen, () => {
      fsSync.renameSync(rootPath, backupPath);
      fsSync.mkdirSync(path.join(rootPath, 'src'), { recursive: true });
      fsSync.writeFileSync(replacementSentinel, 'replacement-sentinel\n');
    });

    try {
      const result = await write('src/sentinel.txt', 'changed\n', ctxForSlug(slug));
      expect(triggered()).toBe(true);
      expect(result).toMatchObject({ ok: false, blocked: 'sandbox_violation' });
      expect(result.output).not.toContain(tempRoot);
      expect(await fs.readFile(path.join(backupPath, 'src', 'sentinel.txt'), 'utf8')).toBe(
        'original-sentinel\n',
      );
      expect(await fs.readFile(replacementSentinel, 'utf8')).toBe('replacement-sentinel\n');
      await expect(fs.stat(path.join(rootPath, 'src', 'r1-race-new.txt'))).rejects.toThrow();
      await expect(fs.stat(path.join(backupPath, 'src', 'r1-race-new.txt'))).rejects.toThrow();
    } finally {
      spy.mockRestore();
      await fs.rm(rootPath, { recursive: true, force: true });
      await fs.rm(backupPath, { recursive: true, force: true });
    }
  });

  it('rejects a workspace root whose identity changes before handle acquisition for a create', async () => {
    const slug = 'r1-race-create';
    const rootPath = path.join(config.workspacesDir, slug);
    const backupPath = path.join(tempRoot, 'r1-race-create-original');
    const originalSentinel = path.join(rootPath, 'sentinel.txt');
    const replacementSentinel = path.join(rootPath, 'sentinel.txt');
    await fs.mkdir(rootPath, { recursive: true });
    await fs.writeFile(originalSentinel, 'original-create-sentinel\n');

    const { spy, triggered } = interceptOpen(`/${slug}`, isDirectoryOpen, () => {
      fsSync.renameSync(rootPath, backupPath);
      fsSync.mkdirSync(rootPath, { recursive: true });
      fsSync.writeFileSync(replacementSentinel, 'replacement-create-sentinel\n');
    });

    try {
      const result = await write('r1-race-new.txt', 'changed\n', ctxForSlug(slug));
      expect(triggered()).toBe(true);
      expect(result).toMatchObject({ ok: false, blocked: 'sandbox_violation' });
      expect(result.output).not.toContain(tempRoot);
      expect(await fs.readFile(path.join(backupPath, 'sentinel.txt'), 'utf8')).toBe(
        'original-create-sentinel\n',
      );
      expect(await fs.readFile(replacementSentinel, 'utf8')).toBe('replacement-create-sentinel\n');
      await expect(fs.stat(path.join(rootPath, 'r1-race-new.txt'))).rejects.toThrow();
      await expect(fs.stat(path.join(backupPath, 'r1-race-new.txt'))).rejects.toThrow();
    } finally {
      spy.mockRestore();
      await fs.rm(rootPath, { recursive: true, force: true });
      await fs.rm(backupPath, { recursive: true, force: true });
    }
  });
});

describe('B1 non-regular entries and hard links', () => {
  it('refuses multi-link files without modifying either link', async () => {
    const original = path.join(workspaceRoot, 'hard-sentinel.txt');
    const alias = path.join(workspaceRoot, 'hard-link.txt');
    await fs.writeFile(original, 'hard-sentinel\n');
    await fs.link(original, alias);

    const result = await write('hard-link.txt', 'changed\n');
    expect(result).toMatchObject({ ok: false, blocked: 'sandbox_violation' });
    expect(await fs.readFile(original, 'utf8')).toBe('hard-sentinel\n');
    expect(await fs.readFile(alias, 'utf8')).toBe('hard-sentinel\n');
  });

  it('refuses directories without modifying them', async () => {
    await fs.mkdir(path.join(workspaceRoot, 'src', 'dir-target'));
    const result = await write('src/dir-target', 'changed\n');
    expect(result.ok).toBe(false);
    expect((await fs.stat(path.join(workspaceRoot, 'src', 'dir-target'))).isDirectory()).toBe(true);
  });

  it('refuses FIFO special entries without blocking or altering them', async () => {
    const fifo = path.join(workspaceRoot, 'src', 'fifo-target');
    execFileSync('mkfifo', [fifo]);
    try {
      const result = await write('src/fifo-target', 'changed\n');
      expect(result).toMatchObject({ ok: false, blocked: 'sandbox_violation' });
      expect((await fs.lstat(fifo)).isFIFO()).toBe(true);
    } finally {
      await fs.unlink(fifo).catch(() => undefined);
    }
  });
});

describe('B1 concurrent destination and parent identity races', () => {
  it('fails closed when a symlink is planted after ENOENT classification', async () => {
    const raceDir = path.join(workspaceRoot, 'race-dest-symlink');
    const actualTarget = path.join(raceDir, 'race-target.txt');
    const outsideSentinel = path.join(outsideRoot, 'race-symlink-sentinel.txt');
    await fs.mkdir(raceDir, { recursive: true });
    await fs.writeFile(outsideSentinel, 'outside-race-sentinel\n');

    const { spy, triggered } = interceptOpen('/race-target.txt', isWriteAttempt, () => {
      fsSync.symlinkSync(outsideSentinel, actualTarget);
    });

    try {
      const result = await write('race-dest-symlink/race-target.txt', 'race-write\n');
      expect(triggered()).toBe(true);
      expect(await fs.readFile(outsideSentinel, 'utf8')).toBe('outside-race-sentinel\n');
      expect((await fs.lstat(actualTarget)).isSymbolicLink()).toBe(true);
      expect(result).toMatchObject({ ok: false, blocked: 'sandbox_violation' });
    } finally {
      spy.mockRestore();
      await fs.unlink(actualTarget).catch(() => undefined);
      await fs.rm(raceDir, { recursive: true, force: true });
    }
  });

  it('fails closed when a regular file is planted after ENOENT classification', async () => {
    const raceDir = path.join(workspaceRoot, 'race-dest-file');
    const actualTarget = path.join(raceDir, 'race-file.txt');
    await fs.mkdir(raceDir, { recursive: true });

    const { spy, triggered } = interceptOpen('/race-file.txt', isWriteAttempt, () => {
      fsSync.writeFileSync(actualTarget, 'planted-sentinel\n');
    });

    try {
      const result = await write('race-dest-file/race-file.txt', 'race-write\n');
      expect(triggered()).toBe(true);
      expect(await fs.readFile(actualTarget, 'utf8')).toBe('planted-sentinel\n');
      expect(result).toMatchObject({ ok: false });
      expect(result.output).toContain('Destination changed');
    } finally {
      spy.mockRestore();
      await fs.rm(raceDir, { recursive: true, force: true });
    }
  });

  it('rejects a destination swapped to a different inode after lstat validation', async () => {
    const raceDir = path.join(workspaceRoot, 'race-dest-inode');
    const actualTarget = path.join(raceDir, 'race-existing.txt');
    const backup = path.join(raceDir, 'race-existing-backup.txt');
    await fs.mkdir(raceDir, { recursive: true });
    await fs.writeFile(actualTarget, 'original-sentinel\n');

    const { spy, triggered } = interceptOpen('/race-existing.txt', isWriteAttempt, () => {
      fsSync.renameSync(actualTarget, backup);
      fsSync.writeFileSync(actualTarget, 'replacement-sentinel\n');
    });

    try {
      const result = await write('race-dest-inode/race-existing.txt', 'race-write\n');
      expect(triggered()).toBe(true);
      expect(result.ok).toBe(false);
      expect(result.output).toContain('Destination changed');
      expect(await fs.readFile(backup, 'utf8')).toBe('original-sentinel\n');
      expect(await fs.readFile(actualTarget, 'utf8')).toBe('replacement-sentinel\n');
    } finally {
      spy.mockRestore();
      await fs.rm(raceDir, { recursive: true, force: true });
    }
  });

  it('anchors creation to the validated parent directory when its pathname is swapped', async () => {
    const raceParent = path.join(workspaceRoot, 'race-parent');
    const movedParent = path.join(workspaceRoot, 'race-parent-original');
    const outsideTarget = path.join(outsideRoot, 'race-parent-new.txt');
    await fs.mkdir(raceParent, { recursive: true });

    const { spy, triggered } = interceptOpen('/race-parent-new.txt', isWriteAttempt, () => {
      fsSync.renameSync(raceParent, movedParent);
      fsSync.symlinkSync(outsideRoot, raceParent);
    });

    try {
      const result = await write('race-parent/race-parent-new.txt', 'anchored\n');
      expect(triggered()).toBe(true);
      expect(result).toEqual({
        ok: true,
        output: 'Created race-parent/race-parent-new.txt (9 bytes)',
      });
      expect(await fs.readFile(path.join(movedParent, 'race-parent-new.txt'), 'utf8')).toBe(
        'anchored\n',
      );
      await expect(fs.stat(outsideTarget)).rejects.toThrow();
    } finally {
      spy.mockRestore();
      await fs.unlink(raceParent).catch(() => undefined);
      await fs.rm(movedParent, { recursive: true, force: true });
      await fs.rm(raceParent, { recursive: true, force: true }).catch(() => undefined);
      await fs.unlink(outsideTarget).catch(() => undefined);
    }
  });

  it('leaves a failed newly created file in place instead of deleting by pathname', async () => {
    const actualTarget = path.join(workspaceRoot, 'src', 'write-failure-target.txt');
    const originalOpen = fs.open.bind(fs);
    let triggered = false;
    let closeAttempted = false;
    const spy = vi.spyOn(fs, 'open').mockImplementation((async (
      file: Parameters<OpenFn>[0],
      flags?: Parameters<OpenFn>[1],
      mode?: Parameters<OpenFn>[2],
    ) => {
      const isTarget =
        !triggered &&
        String(file).endsWith('/write-failure-target.txt') &&
        typeof flags === 'number' &&
        isWriteAttempt(flags);
      if (isTarget) triggered = true;
      const handle = await originalOpen(file, flags, mode);
      if (isTarget) {
        const originalClose = handle.close.bind(handle);
        Object.defineProperty(handle, 'close', {
          value: async () => {
            closeAttempted = true;
            return originalClose();
          },
        });
        Object.defineProperty(handle, 'write', {
          value: async () => {
            throw new Error('simulated write failure');
          },
        });
      }
      return handle;
    }) as OpenFn);

    try {
      const result = await write('src/write-failure-target.txt', 'content\n');
      expect(triggered).toBe(true);
      expect(result.ok).toBe(false);
      expect(result.output).not.toContain(tempRoot);
      expect(result.output).toContain('may remain');
      expect(await fs.readFile(actualTarget, 'utf8')).toBe('');
      expect(closeAttempted).toBe(true);
    } finally {
      spy.mockRestore();
      await fs.unlink(actualTarget).catch(() => undefined);
    }
  });

  it('preserves an unrelated replacement entry when failed-create cleanup cannot own it', async () => {
    const actualTarget = path.join(workspaceRoot, 'src', 'ownership-race-target.txt');
    const createdBackup = path.join(workspaceRoot, 'src', 'ownership-race-created.txt');
    const originalOpen = fs.open.bind(fs);
    let replacementIdentity: { dev: number; ino: number } | null = null;
    let triggered = false;
    let closeAttempted = false;
    let unlinkCalls = 0;
    const originalUnlink = fs.unlink.bind(fs);
    const unlinkSpy = vi.spyOn(fs, 'unlink').mockImplementation(async (target) => {
      unlinkCalls += 1;
      return originalUnlink(target);
    });

    const openSpy = vi.spyOn(fs, 'open').mockImplementation((async (
      file: Parameters<OpenFn>[0],
      flags?: Parameters<OpenFn>[1],
      mode?: Parameters<OpenFn>[2],
    ) => {
      const isTarget =
        !triggered &&
        String(file).endsWith('/ownership-race-target.txt') &&
        typeof flags === 'number' &&
        isWriteAttempt(flags);
      if (isTarget) triggered = true;
      const handle = await originalOpen(file, flags, mode);
      if (isTarget) {
        const originalClose = handle.close.bind(handle);
        Object.defineProperty(handle, 'close', {
          value: async () => {
            closeAttempted = true;
            return originalClose();
          },
        });
        Object.defineProperty(handle, 'write', {
          value: async () => {
            throw new Error('simulated write failure');
          },
        });
        fsSync.renameSync(actualTarget, createdBackup);
        fsSync.writeFileSync(actualTarget, 'replacement-sentinel\n');
        const replacement = fsSync.lstatSync(actualTarget);
        replacementIdentity = { dev: replacement.dev, ino: replacement.ino };
      }
      return handle;
    }) as OpenFn);

    try {
      const result = await write('src/ownership-race-target.txt', 'content\n');
      expect(triggered).toBe(true);
      expect(result.ok).toBe(false);
      expect(result.output).toContain('may remain');
      expect(unlinkCalls).toBe(0);
      expect(await fs.readFile(actualTarget, 'utf8')).toBe('replacement-sentinel\n');
      const current = await fs.lstat(actualTarget);
      expect({ dev: current.dev, ino: current.ino }).toEqual(replacementIdentity);
      expect(await fs.readFile(createdBackup, 'utf8')).toBe('');
      expect(closeAttempted).toBe(true);
    } finally {
      openSpy.mockRestore();
      unlinkSpy.mockRestore();
      await fs.rm(actualTarget, { force: true }).catch(() => undefined);
      await fs.rm(createdBackup, { force: true }).catch(() => undefined);
    }
  });
});

describe('B1-R2 failed-create ownership and cleanup', () => {
  it('fails safely when creation open fails before any file exists', async () => {
    const actualTarget = path.join(workspaceRoot, 'src', 'create-open-failure.txt');
    const originalOpen = fs.open.bind(fs);
    let triggered = false;
    const spy = vi.spyOn(fs, 'open').mockImplementation((async (
      file: Parameters<OpenFn>[0],
      flags?: Parameters<OpenFn>[1],
      mode?: Parameters<OpenFn>[2],
    ) => {
      if (
        !triggered &&
        String(file).endsWith('/create-open-failure.txt') &&
        typeof flags === 'number' &&
        isWriteAttempt(flags)
      ) {
        triggered = true;
        throw Object.assign(new Error('simulated create failure'), { code: 'EACCES' });
      }
      return originalOpen(file, flags, mode);
    }) as OpenFn);

    try {
      const result = await write('src/create-open-failure.txt', 'content\n');
      expect(triggered).toBe(true);
      expect(result.ok).toBe(false);
      expect(result.output).not.toContain(tempRoot);
      expect(result.output).not.toMatch(/EACCES|EPERM|permission denied/i);
      await expect(fs.stat(actualTarget)).rejects.toThrow();
    } finally {
      spy.mockRestore();
      await fs.unlink(actualTarget).catch(() => undefined);
    }
  });

  it('preserves an empty artifact when handle validation fails and closes the handle', async () => {
    const actualTarget = path.join(workspaceRoot, 'src', 'validation-failure-target.txt');
    const originalOpen = fs.open.bind(fs);
    let triggered = false;
    let closeAttempted = false;
    const spy = vi.spyOn(fs, 'open').mockImplementation((async (
      file: Parameters<OpenFn>[0],
      flags?: Parameters<OpenFn>[1],
      mode?: Parameters<OpenFn>[2],
    ) => {
      const isTarget =
        !triggered &&
        String(file).endsWith('/validation-failure-target.txt') &&
        typeof flags === 'number' &&
        isWriteAttempt(flags);
      if (isTarget) triggered = true;
      const handle = await originalOpen(file, flags, mode);
      if (isTarget) {
        const originalClose = handle.close.bind(handle);
        Object.defineProperty(handle, 'close', {
          value: async () => {
            closeAttempted = true;
            return originalClose();
          },
        });
        Object.defineProperty(handle, 'stat', {
          value: async () => {
            throw new Error('simulated handle validation failure');
          },
        });
      }
      return handle;
    }) as OpenFn);

    try {
      const result = await write('src/validation-failure-target.txt', 'content\n');
      expect(triggered).toBe(true);
      expect(result.ok).toBe(false);
      expect(result.output).not.toContain(tempRoot);
      expect(result.output).toContain('may remain');
      expect(await fs.readFile(actualTarget, 'utf8')).toBe('');
      expect(closeAttempted).toBe(true);
    } finally {
      spy.mockRestore();
      await fs.unlink(actualTarget).catch(() => undefined);
    }
  });

  it('leaves a partial newly created file when writing fails and closes the handle', async () => {
    const actualTarget = path.join(workspaceRoot, 'src', 'partial-write-failure-target.txt');
    const originalOpen = fs.open.bind(fs);
    let triggered = false;
    let closeAttempted = false;
    const spy = vi.spyOn(fs, 'open').mockImplementation((async (
      file: Parameters<OpenFn>[0],
      flags?: Parameters<OpenFn>[1],
      mode?: Parameters<OpenFn>[2],
    ) => {
      const isTarget =
        !triggered &&
        String(file).endsWith('/partial-write-failure-target.txt') &&
        typeof flags === 'number' &&
        isWriteAttempt(flags);
      if (isTarget) triggered = true;
      const handle = await originalOpen(file, flags, mode);
      if (isTarget) {
        const originalClose = handle.close.bind(handle);
        const originalWrite = handle.write.bind(handle);
        let calls = 0;
        Object.defineProperty(handle, 'close', {
          value: async () => {
            closeAttempted = true;
            return originalClose();
          },
        });
        Object.defineProperty(handle, 'write', {
          value: async (buffer: Buffer, offset: number, length: number, position: number) => {
            calls += 1;
            if (calls === 1) {
              return originalWrite(buffer, offset, Math.min(3, length), position);
            }
            throw new Error('simulated partial write failure');
          },
        });
      }
      return handle;
    }) as OpenFn);

    try {
      const result = await write('src/partial-write-failure-target.txt', 'content\n');
      expect(triggered).toBe(true);
      expect(result.ok).toBe(false);
      expect(result.output).not.toContain(tempRoot);
      expect(result.output).toContain('may remain');
      expect(await fs.readFile(actualTarget, 'utf8')).toBe('con');
      expect(closeAttempted).toBe(true);
    } finally {
      spy.mockRestore();
      await fs.unlink(actualTarget).catch(() => undefined);
    }
  });

  it('attempts descriptor cleanup even when close fails during a write failure', async () => {
    const actualTarget = path.join(workspaceRoot, 'src', 'close-failure-target.txt');
    const originalOpen = fs.open.bind(fs);
    let triggered = false;
    let closeAttempted = false;
    const spy = vi.spyOn(fs, 'open').mockImplementation((async (
      file: Parameters<OpenFn>[0],
      flags?: Parameters<OpenFn>[1],
      mode?: Parameters<OpenFn>[2],
    ) => {
      const isTarget =
        !triggered &&
        String(file).endsWith('/close-failure-target.txt') &&
        typeof flags === 'number' &&
        isWriteAttempt(flags);
      if (isTarget) triggered = true;
      const handle = await originalOpen(file, flags, mode);
      if (isTarget) {
        const originalClose = handle.close.bind(handle);
        Object.defineProperty(handle, 'close', {
          value: async () => {
            closeAttempted = true;
            await originalClose();
            throw new Error('simulated close failure');
          },
        });
        Object.defineProperty(handle, 'write', {
          value: async () => {
            throw new Error('simulated write failure');
          },
        });
      }
      return handle;
    }) as OpenFn);

    try {
      const result = await write('src/close-failure-target.txt', 'content\n');
      expect(triggered).toBe(true);
      expect(result.ok).toBe(false);
      expect(result.output).not.toContain(tempRoot);
      expect(result.output).toContain('may remain');
      expect(await fs.readFile(actualTarget, 'utf8')).toBe('');
      expect(closeAttempted).toBe(true);
    } finally {
      spy.mockRestore();
      await fs.unlink(actualTarget).catch(() => undefined);
    }
  });
});

describe('B1 filesystem failures', () => {
  it('fails safely for missing parents, invalid parent types and unavailable roots', async () => {
    const missing = await write('missing-dir/new.txt', 'x');
    expect(missing.ok).toBe(false);
    await expect(fs.stat(path.join(workspaceRoot, 'missing-dir'))).rejects.toThrow();

    await fs.writeFile(path.join(workspaceRoot, 'not-a-dir'), 'file\n');
    const invalidParent = await write('not-a-dir/child.txt', 'x');
    expect(invalidParent.ok).toBe(false);
    expect(invalidParent.output).not.toContain(tempRoot);
    expect(invalidParent.output).not.toMatch(/ENOTDIR|ENOENT/);
    expect(await fs.readFile(path.join(workspaceRoot, 'not-a-dir'), 'utf8')).toBe('file\n');

    const unavailable = await write('new.txt', 'x', {
      workspaceSlug: 'missing-workspace',
      workspaceRoot: path.join(config.workspacesDir, 'missing-workspace'),
    });
    expect(unavailable).toMatchObject({ ok: false, blocked: 'sandbox_violation' });
    expect(unavailable.output).not.toContain(tempRoot);
    await expect(fs.stat(path.join(config.workspacesDir, 'missing-workspace'))).rejects.toThrow();
  });

  it.skipIf(typeof process.getuid === 'function' && process.getuid() === 0)(
    'fails safely on permission errors without leaking raw diagnostics',
    async () => {
      const readonlyDir = path.join(workspaceRoot, 'readonly-dir');
      await fs.mkdir(readonlyDir);
      await fs.chmod(readonlyDir, 0o555);
      try {
        const result = await write('readonly-dir/new.txt', 'x');
        expect(result.ok).toBe(false);
        expect(result.output).not.toContain(tempRoot);
        expect(result.output).not.toMatch(/EACCES|EPERM|permission denied/i);
        await expect(fs.stat(path.join(readonlyDir, 'new.txt'))).rejects.toThrow();
      } finally {
        await fs.chmod(readonlyDir, 0o755);
      }
    },
  );

  it.skipIf(typeof process.getuid === 'function' && process.getuid() === 0)(
    'preserves an existing file and its mode when opening it for write is denied',
    async () => {
      const locked = path.join(workspaceRoot, 'src', 'locked-target.txt');
      await fs.writeFile(locked, 'locked-sentinel\n');
      await fs.chmod(locked, 0o444);
      try {
        const result = await write('src/locked-target.txt', 'changed\n');
        expect(result.ok).toBe(false);
        expect(result.output).not.toContain(tempRoot);
        expect(result.output).not.toMatch(/EACCES|EPERM|permission denied/i);
        expect(await fs.readFile(locked, 'utf8')).toBe('locked-sentinel\n');
        expect((fsSync.statSync(locked).mode & 0o777).toString(8)).toBe('444');
      } finally {
        await fs.chmod(locked, 0o644);
        await fs.unlink(locked).catch(() => undefined);
      }
    },
  );
});
