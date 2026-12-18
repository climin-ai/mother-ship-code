import { execFileSync } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { config } from '../../config.js';
import { assertInsideWorkspaces } from '../git.service.js';
import {
  listWorkspaceFiles,
  readRepoInstructions,
  readWorkspaceFile,
  REPO_INSTRUCTIONS_MAX_BYTES,
  REPO_INSTRUCTIONS_MAX_LINES,
} from '../files.service.js';

/**
 * F3: the path-jail compared strings only, so a symlink created inside a
 * workspace pointed the files drawer (and any other caller) at anything on the
 * box — reproduced against the app's own data directory, which listed
 * `mothership.db`.
 */
let workspace: string;
let outside: string;

beforeAll(async () => {
  workspace = path.join(config.workspacesDir, 'f3-workspace');
  outside = await fs.mkdtemp(path.join(os.tmpdir(), 'f3-outside-'));

  await fs.mkdir(workspace, { recursive: true });
  await fs.writeFile(path.join(workspace, 'ok.txt'), 'x');
  await fs.writeFile(path.join(outside, 'secret.txt'), 'not yours');
  await fs.symlink(outside, path.join(workspace, 'link'));
});

afterAll(async () => {
  await fs.rm(workspace, { recursive: true, force: true });
  await fs.rm(outside, { recursive: true, force: true });
});

describe('assertInsideWorkspaces', () => {
  it('accepts a real path inside the workspace', () => {
    expect(() => assertInsideWorkspaces(path.join(workspace, 'ok.txt'))).not.toThrow();
  });

  it('accepts a path that does not exist yet (a clone target)', () => {
    expect(() => assertInsideWorkspaces(path.join(workspace, 'new-dir'))).not.toThrow();
  });

  it('refuses a symlink that resolves outside the workspace', () => {
    expect(() => assertInsideWorkspaces(path.join(workspace, 'link'))).toThrow();
  });

  it('refuses a new path created through an escaping symlink', () => {
    expect(() => assertInsideWorkspaces(path.join(workspace, 'link', 'new-file.txt'))).toThrow();
  });

  it('still refuses a plain traversal', () => {
    expect(() => assertInsideWorkspaces(path.join(workspace, '..', '..', 'etc'))).toThrow();
  });
});

describe('G5 readWorkspaceFile', () => {
  let previewRoot: string;
  let previewOutside: string;

  beforeAll(async () => {
    previewRoot = path.join(config.workspacesDir, 'g5-preview-workspace');
    previewOutside = await fs.mkdtemp(path.join(os.tmpdir(), 'g5-preview-outside-'));
    await fs.mkdir(path.join(previewRoot, 'src'), { recursive: true });
    await fs.mkdir(path.join(previewRoot, 'folder'), { recursive: true });
    await fs.mkdir(path.join(previewRoot, '.git'), { recursive: true });
    await fs.writeFile(path.join(previewRoot, 'hello.txt'), 'line one\nline two\n');
    await fs.writeFile(path.join(previewRoot, 'src', 'app.ts'), 'export const x = 1;\n');
    await fs.writeFile(
      path.join(previewRoot, 'many.txt'),
      Array.from({ length: 501 }, (_, i) => `line ${i + 1}`).join('\n'),
    );
    await fs.writeFile(path.join(previewRoot, 'big.txt'), 'a'.repeat(60 * 1024));
    await fs.writeFile(path.join(previewRoot, 'bin.dat'), Buffer.from([0x41, 0x00, 0x42]));
    await fs.writeFile(path.join(previewRoot, '.env'), 'SECRET=1\n');
    await fs.writeFile(path.join(previewRoot, '.env.example'), 'EXAMPLE=1\n');
    await fs.writeFile(path.join(previewRoot, '.git', 'config'), '[core]\n');
    await fs.writeFile(path.join(previewOutside, 'secret.txt'), 'not yours');
    await fs.symlink(path.join(previewOutside, 'secret.txt'), path.join(previewRoot, 'escape.txt'));
    await fs.symlink(
      path.join(previewRoot, 'hello.txt'),
      path.join(previewRoot, 'inside-link.txt'),
    );
  });

  afterAll(async () => {
    await fs.rm(previewRoot, { recursive: true, force: true });
    await fs.rm(previewOutside, { recursive: true, force: true });
  });

  it('reads a regular file with normalized relative path and line count', async () => {
    const result = await readWorkspaceFile('ws_preview', previewRoot, './hello.txt');
    expect(result).toEqual({
      workspace_id: 'ws_preview',
      path: 'hello.txt',
      content: 'line one\nline two',
      total_lines: 2,
      truncated: false,
    });
  });

  it('reads nested files and allows .env.example', async () => {
    const nested = await readWorkspaceFile('ws_preview', previewRoot, 'src/app.ts');
    expect(nested.content).toBe('export const x = 1;');
    expect(nested.path).toBe('src/app.ts');

    const example = await readWorkspaceFile('ws_preview', previewRoot, '.env.example');
    expect(example.content).toBe('EXAMPLE=1');
  });

  it('truncates at 500 lines and 50 KB', async () => {
    const many = await readWorkspaceFile('ws_preview', previewRoot, 'many.txt');
    expect(many.truncated).toBe(true);
    expect(many.total_lines).toBe(500);
    expect(many.content.split('\n')).toHaveLength(500);
    expect(many.content).not.toContain('line 501');

    const big = await readWorkspaceFile('ws_preview', previewRoot, 'big.txt');
    expect(big.truncated).toBe(true);
    expect(Buffer.byteLength(big.content, 'utf8')).toBeLessThanOrEqual(50 * 1024);
  });

  it('refuses traversal, absolute paths, protected paths and symlinks', async () => {
    await expect(
      readWorkspaceFile('ws_preview', previewRoot, '../outside.txt'),
    ).rejects.toMatchObject({
      code: 'SANDBOX_VIOLATION',
    });
    await expect(readWorkspaceFile('ws_preview', previewRoot, '/etc/passwd')).rejects.toMatchObject(
      {
        code: 'SANDBOX_VIOLATION',
      },
    );
    await expect(readWorkspaceFile('ws_preview', previewRoot, '.env')).rejects.toMatchObject({
      code: 'SANDBOX_VIOLATION',
    });
    await expect(readWorkspaceFile('ws_preview', previewRoot, '.git/config')).rejects.toMatchObject(
      {
        code: 'SANDBOX_VIOLATION',
      },
    );
    await expect(readWorkspaceFile('ws_preview', previewRoot, 'escape.txt')).rejects.toMatchObject({
      code: 'SANDBOX_VIOLATION',
    });
    await expect(
      readWorkspaceFile('ws_preview', previewRoot, 'inside-link.txt'),
    ).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
  });

  it('rejects blank paths, directories, binary files and missing files', async () => {
    await expect(readWorkspaceFile('ws_preview', previewRoot, '   ')).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    await expect(readWorkspaceFile('ws_preview', previewRoot, 'folder')).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    await expect(readWorkspaceFile('ws_preview', previewRoot, 'bin.dat')).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    await expect(readWorkspaceFile('ws_preview', previewRoot, 'nope.txt')).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});

describe('G7.4 readRepoInstructions', () => {
  let instructionsRoot: string;
  let outsideRoot: string;

  beforeAll(async () => {
    instructionsRoot = path.join(config.workspacesDir, 'g7-instructions-workspace');
    outsideRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'g7-instructions-outside-'));
    await fs.mkdir(instructionsRoot, { recursive: true });
    await fs.writeFile(path.join(outsideRoot, 'AGENTS.md'), 'outside secret');
  });

  afterAll(async () => {
    await fs.rm(instructionsRoot, { recursive: true, force: true });
    await fs.rm(outsideRoot, { recursive: true, force: true });
  });

  async function resetAgents(): Promise<void> {
    await fs.rm(path.join(instructionsRoot, 'AGENTS.md'), { recursive: true, force: true });
  }

  it('reads root AGENTS.md with normalized line content', async () => {
    await fs.writeFile(path.join(instructionsRoot, 'AGENTS.md'), '# Rules\nUse tabs.\n');
    const result = await readRepoInstructions(instructionsRoot);

    expect(result).toEqual({
      path: 'AGENTS.md',
      content: '# Rules\nUse tabs.',
      truncated: false,
    });
  });

  it('returns null safely when AGENTS.md is missing, a directory, a symlink or binary', async () => {
    await resetAgents();
    expect(await readRepoInstructions(instructionsRoot)).toBeNull();

    await fs.mkdir(path.join(instructionsRoot, 'AGENTS.md'));
    expect(await readRepoInstructions(instructionsRoot)).toBeNull();
    await resetAgents();

    await fs.symlink(path.join(outsideRoot, 'AGENTS.md'), path.join(instructionsRoot, 'AGENTS.md'));
    expect(await readRepoInstructions(instructionsRoot)).toBeNull();
    await resetAgents();

    await fs.writeFile(path.join(instructionsRoot, 'AGENTS.md'), Buffer.from([0x41, 0x00, 0x42]));
    expect(await readRepoInstructions(instructionsRoot)).toBeNull();
    await resetAgents();
  });

  it('caps at 200 lines', async () => {
    await fs.writeFile(
      path.join(instructionsRoot, 'AGENTS.md'),
      Array.from({ length: REPO_INSTRUCTIONS_MAX_LINES + 1 }, (_, i) => `line ${i + 1}`).join('\n'),
    );

    const result = await readRepoInstructions(instructionsRoot);
    expect(result?.truncated).toBe(true);
    expect(result?.content.split('\n')).toHaveLength(REPO_INSTRUCTIONS_MAX_LINES);
    expect(result?.content).not.toContain(`line ${REPO_INSTRUCTIONS_MAX_LINES + 1}`);
  });

  it('caps at 16 KB with clean UTF-8 truncation', async () => {
    // Euro signs are 3 UTF-8 bytes; the byte cap lands mid-code-point.
    await fs.writeFile(path.join(instructionsRoot, 'AGENTS.md'), '€'.repeat(7000));

    const result = await readRepoInstructions(instructionsRoot);
    expect(result?.truncated).toBe(true);
    expect(Buffer.byteLength(result?.content ?? '', 'utf8')).toBeLessThanOrEqual(
      REPO_INSTRUCTIONS_MAX_BYTES,
    );
    expect(result?.content ?? '').not.toContain('\uFFFD');
  });
});

describe('B2 workspace read containment', () => {
  const O = fsSync.constants;
  let root: string;
  let sibling: string;
  let outside: string;
  let symlinkRoot: string;

  beforeAll(async () => {
    root = path.join(config.workspacesDir, 'b2-files-workspace');
    sibling = path.join(config.workspacesDir, 'b2-files-sibling');
    outside = await fs.mkdtemp(path.join(os.tmpdir(), 'b2-files-outside-'));
    symlinkRoot = path.join(config.workspacesDir, 'b2-files-symlink-root');

    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(sibling, { recursive: true, force: true });
    await fs.rm(symlinkRoot, { recursive: true, force: true });
    await fs.mkdir(path.join(root, 'src'), { recursive: true });
    await fs.mkdir(path.join(root, 'folder'), { recursive: true });
    await fs.mkdir(path.join(root, '.git'), { recursive: true });
    await fs.mkdir(sibling, { recursive: true });

    await fs.writeFile(path.join(root, 'README.md'), 'readme\n');
    await fs.writeFile(path.join(root, 'src', 'app.ts'), 'export const x = 1;\n');
    await fs.writeFile(path.join(root, '.env'), 'SECRET=1\n');
    await fs.writeFile(path.join(root, '.env.local'), 'SECRET=2\n');
    await fs.writeFile(path.join(root, '.env.example'), 'EXAMPLE=1\n');
    await fs.writeFile(path.join(root, '.git', 'config'), '[core]\n');
    await fs.writeFile(path.join(sibling, 'secret.txt'), 'sibling-secret\n');
    await fs.writeFile(path.join(outside, 'secret.txt'), 'outside-secret\n');
    await fs.writeFile(path.join(outside, 'AGENTS.md'), 'outside-instructions\n');

    await fs.symlink(path.join(outside, 'secret.txt'), path.join(root, 'escape.txt'));
    await fs.symlink(path.join(sibling, 'secret.txt'), path.join(root, 'sibling-link.txt'));
    await fs.symlink(path.join(root, 'README.md'), path.join(root, 'inside-link.txt'));
    await fs.symlink(path.join(root, '.env'), path.join(root, 'leak-env.txt'));
    await fs.symlink(path.join(root, '.git', 'config'), path.join(root, 'leak-git.txt'));
    execFileSync('mkfifo', [path.join(root, 'fifo')]);
    await fs.symlink(sibling, symlinkRoot);
  });

  afterAll(async () => {
    await fs.unlink(symlinkRoot).catch(() => undefined);
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(sibling, { recursive: true, force: true });
    await fs.rm(outside, { recursive: true, force: true });
  });

  function errorText(error: unknown): string {
    const value = error as { message?: string; details?: unknown };
    return JSON.stringify({ message: value.message, details: value.details });
  }

  it('enforces per-repository containment and protected paths in listWorkspaceFiles', async () => {
    for (const target of [
      `../${path.basename(sibling)}`,
      'escape.txt',
      'sibling-link.txt',
      '.git',
      '.env',
      '.env.local',
      'leak-env.txt',
      'leak-git.txt',
    ]) {
      const error = await listWorkspaceFiles('ws', root, { path: target }).catch(
        (caught: unknown) => caught,
      );
      expect(error, target).toMatchObject({ code: 'SANDBOX_VIOLATION' });
      const serialized = errorText(error);
      expect(serialized, target).not.toContain(root);
      expect(serialized, target).not.toContain(outside);
      expect(serialized, target).not.toContain(config.workspacesDir);
      expect(serialized, target).not.toMatch(/ENOENT|EACCES|ENOTDIR/);
    }

    await expect(listWorkspaceFiles('ws', root, { path: 'missing-dir' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(listWorkspaceFiles('ws', root, { path: 'README.md' })).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    await expect(listWorkspaceFiles('ws', root, { path: 'fifo' })).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    await expect(listWorkspaceFiles('ws', symlinkRoot)).rejects.toMatchObject({
      code: 'SANDBOX_VIOLATION',
    });

    const tree = await listWorkspaceFiles('ws', root);
    const paths = tree.files.map((file) => file.path);
    expect(paths).toContain('README.md');
    expect(paths).toContain('.env.example');
    expect(paths).toContain('src/app.ts');
    expect(paths).not.toContain('.env');
    expect(paths).not.toContain('.env.local');
    expect(paths).not.toContain('.git');
  });

  it('refuses protected, symlinked, FIFO and symlink-root reads in readWorkspaceFile', async () => {
    for (const target of [
      '.env',
      '.env.local',
      '.git/config',
      'leak-env.txt',
      'leak-git.txt',
      'escape.txt',
      'sibling-link.txt',
    ]) {
      const error = await readWorkspaceFile('ws', root, target).catch((caught: unknown) => caught);
      expect(error, target).toMatchObject({ code: 'SANDBOX_VIOLATION' });
      const serialized = errorText(error);
      expect(serialized, target).not.toContain(root);
      expect(serialized, target).not.toContain(outside);
      expect(serialized, target).not.toContain(config.workspacesDir);
      expect(serialized, target).not.toMatch(/ENOENT|EACCES|ENOTDIR/);
    }

    await expect(readWorkspaceFile('ws', root, '.env.example')).resolves.toMatchObject({
      content: 'EXAMPLE=1',
      path: '.env.example',
    });
    await expect(readWorkspaceFile('ws', root, 'inside-link.txt')).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    await expect(readWorkspaceFile('ws', root, 'folder')).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    await expect(readWorkspaceFile('ws', root, 'fifo')).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    await expect(readWorkspaceFile('ws', root, 'missing.txt')).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(readWorkspaceFile('ws', symlinkRoot, 'secret.txt')).rejects.toMatchObject({
      code: 'SANDBOX_VIOLATION',
    });
  });

  it('refuses a symlink swapped into readWorkspaceFile between lstat and open', async () => {
    const target = path.join(root, 'src', 'race-file.txt');
    const backup = path.join(root, 'src', 'race-file-original.txt');
    const outsideTarget = path.join(outside, 'race-workspace-file.txt');
    await fs.writeFile(target, 'original-workspace-file\n');
    await fs.writeFile(outsideTarget, 'outside-workspace-file\n');

    const originalOpen = fs.open.bind(fs);
    let triggered = false;
    const spy = vi.spyOn(fs, 'open').mockImplementation((async (
      file: Parameters<typeof fs.open>[0],
      flags?: Parameters<typeof fs.open>[1],
      mode?: Parameters<typeof fs.open>[2],
    ) => {
      if (
        !triggered &&
        String(file).endsWith('/race-file.txt') &&
        typeof flags === 'number' &&
        (flags & (O.O_NOFOLLOW ?? 0)) !== 0
      ) {
        triggered = true;
        fsSync.renameSync(target, backup);
        fsSync.symlinkSync(outsideTarget, target);
      }
      return originalOpen(file, flags, mode);
    }) as typeof fs.open);

    try {
      await expect(readWorkspaceFile('ws', root, 'src/race-file.txt')).rejects.toMatchObject({
        code: 'SANDBOX_VIOLATION',
      });
      expect(triggered).toBe(true);
      expect(await fs.readFile(outsideTarget, 'utf8')).toBe('outside-workspace-file\n');
      expect(await fs.readFile(backup, 'utf8')).toBe('original-workspace-file\n');
    } finally {
      spy.mockRestore();
      await fs.unlink(target).catch(() => undefined);
      await fs.unlink(backup).catch(() => undefined);
      await fs.unlink(outsideTarget).catch(() => undefined);
    }
  });

  it('refuses a FIFO swapped into readWorkspaceFile between lstat and open without blocking', async () => {
    const target = path.join(root, 'src', 'race-fifo.txt');
    const backup = path.join(root, 'src', 'race-fifo-original.txt');
    await fs.writeFile(target, 'original-fifo-file\n');

    const originalOpen = fs.open.bind(fs);
    let triggered = false;
    const spy = vi.spyOn(fs, 'open').mockImplementation((async (
      file: Parameters<typeof fs.open>[0],
      flags?: Parameters<typeof fs.open>[1],
      mode?: Parameters<typeof fs.open>[2],
    ) => {
      if (
        !triggered &&
        String(file).endsWith('/race-fifo.txt') &&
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
      await expect(readWorkspaceFile('ws', root, 'src/race-fifo.txt')).rejects.toMatchObject({
        code: 'VALIDATION_ERROR',
      });
      expect(Date.now() - started).toBeLessThan(2_000);
      expect(triggered).toBe(true);
      expect(await fs.readFile(backup, 'utf8')).toBe('original-fifo-file\n');
    } finally {
      spy.mockRestore();
      await fs.unlink(target).catch(() => undefined);
      await fs.unlink(backup).catch(() => undefined);
    }
  });

  it('keeps readRepoInstructions null-safe for symlinks, FIFOs, symlink roots and swaps', async () => {
    const instructions = path.join(root, 'AGENTS.md');
    const realInstructions = path.join(root, 'instructions-real.md');
    const backup = path.join(root, 'AGENTS-original.md');

    await fs.writeFile(realInstructions, '# Rules\nUse tabs.\n');
    await fs.symlink(realInstructions, instructions);
    expect(await readRepoInstructions(root)).toBeNull();
    await fs.unlink(instructions);

    await fs.writeFile(instructions, '# Rules\n');
    expect(await readRepoInstructions(root)).toMatchObject({ content: '# Rules' });
    await fs.unlink(instructions);

    await fs.symlink(path.join(outside, 'AGENTS.md'), instructions);
    expect(await readRepoInstructions(root)).toBeNull();
    await fs.unlink(instructions);

    execFileSync('mkfifo', [instructions]);
    expect(await readRepoInstructions(root)).toBeNull();
    await fs.unlink(instructions);

    await fs.writeFile(instructions, 'original-instructions\n');
    const originalOpen = fs.open.bind(fs);
    let triggered = false;
    const spy = vi.spyOn(fs, 'open').mockImplementation((async (
      file: Parameters<typeof fs.open>[0],
      flags?: Parameters<typeof fs.open>[1],
      mode?: Parameters<typeof fs.open>[2],
    ) => {
      if (
        !triggered &&
        String(file).endsWith('/AGENTS.md') &&
        typeof flags === 'number' &&
        (flags & (O.O_NOFOLLOW ?? 0)) !== 0
      ) {
        triggered = true;
        fsSync.renameSync(instructions, backup);
        fsSync.symlinkSync(path.join(outside, 'AGENTS.md'), instructions);
      }
      return originalOpen(file, flags, mode);
    }) as typeof fs.open);

    try {
      expect(await readRepoInstructions(root)).toBeNull();
      expect(triggered).toBe(true);
      expect(await fs.readFile(backup, 'utf8')).toBe('original-instructions\n');
    } finally {
      spy.mockRestore();
      await fs.unlink(instructions).catch(() => undefined);
      await fs.unlink(backup).catch(() => undefined);
      await fs.unlink(realInstructions).catch(() => undefined);
    }

    expect(await readRepoInstructions(symlinkRoot)).toBeNull();
  });
});
