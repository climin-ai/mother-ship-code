import { execFileSync } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { config } from '../../../config.js';
import { runTool, type SandboxContext } from '../index.js';

/**
 * Security B2 — agent read-tool containment regression matrix.
 *
 * All fixtures are disposable temporary directories with synthetic sentinels.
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

beforeAll(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'mothership-b2-read-'));
  originalWorkspacesDir = config.workspacesDir;
  config.workspacesDir = path.join(tempRoot, 'workspaces');
  workspaceRoot = path.join(config.workspacesDir, 'alpha');
  siblingRoot = path.join(config.workspacesDir, 'beta');
  outsideRoot = path.join(tempRoot, 'outside');

  await fs.mkdir(path.join(workspaceRoot, 'src'), { recursive: true });
  await fs.mkdir(path.join(workspaceRoot, '.git'), { recursive: true });
  await fs.mkdir(path.join(workspaceRoot, 'node_modules', 'dep'), { recursive: true });
  await fs.mkdir(siblingRoot, { recursive: true });
  await fs.mkdir(outsideRoot, { recursive: true });

  await fs.writeFile(path.join(workspaceRoot, 'src', 'index.ts'), 'export const answer = 42;\n');
  await fs.writeFile(path.join(workspaceRoot, 'README.md'), '# alpha\n');
  await fs.writeFile(path.join(workspaceRoot, '.env'), 'SECRET=alpha-env\n');
  await fs.writeFile(path.join(workspaceRoot, '.env.local'), 'SECRET=alpha-local\n');
  await fs.writeFile(path.join(workspaceRoot, '.env.example'), 'EXAMPLE=1\nSECRET=\n');
  await fs.writeFile(path.join(workspaceRoot, 'src', '.env.production'), 'SECRET=nested\n');
  await fs.writeFile(path.join(workspaceRoot, '.git', 'config'), '[core]\nurl = secret-git\n');
  await fs.writeFile(path.join(workspaceRoot, 'node_modules', 'dep', 'index.js'), 'x\n');
  await fs.writeFile(path.join(siblingRoot, 'secret.txt'), 'sibling-sentinel\n');
  await fs.writeFile(path.join(outsideRoot, 'secret.txt'), 'outside-sentinel\n');

  await fs.symlink(path.join(workspaceRoot, '.env'), path.join(workspaceRoot, 'leak-env.txt'));
  await fs.symlink(
    path.join(workspaceRoot, '.env.local'),
    path.join(workspaceRoot, 'leak-local.txt'),
  );
  await fs.symlink(
    path.join(workspaceRoot, '.git', 'config'),
    path.join(workspaceRoot, 'leak-git.txt'),
  );
  await fs.symlink(path.join(workspaceRoot, '.git'), path.join(workspaceRoot, 'git-link'));
  await fs.symlink(
    path.join(workspaceRoot, 'src', 'index.ts'),
    path.join(workspaceRoot, 'normal-link.txt'),
  );
  await fs.symlink(path.join(outsideRoot, 'secret.txt'), path.join(workspaceRoot, 'escape.txt'));
  await fs.symlink(
    path.join(siblingRoot, 'secret.txt'),
    path.join(workspaceRoot, 'sibling-link.txt'),
  );
  await fs.symlink(
    path.join(workspaceRoot, 'missing-target.txt'),
    path.join(workspaceRoot, 'dangling.txt'),
  );

  await fs.symlink(siblingRoot, path.join(config.workspacesDir, 'symlink-root'));

  const gitWorkspace = path.join(config.workspacesDir, 'gitws');
  await fs.mkdir(path.join(gitWorkspace, 'src'), { recursive: true });
  await fs.writeFile(path.join(gitWorkspace, '.env'), 'GITWS_SECRET=1\n');
  await fs.writeFile(path.join(gitWorkspace, '.env.example'), 'EXAMPLE=1\n');
  await fs.writeFile(path.join(gitWorkspace, 'src', 'index.ts'), 'export const answer = 42;\n');
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: gitWorkspace });
  execFileSync('git', ['add', '-f', '.env', '.env.example', 'src/index.ts'], { cwd: gitWorkspace });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init'], {
    cwd: gitWorkspace,
  });
  await fs.writeFile(path.join(gitWorkspace, '.env'), 'GITWS_SECRET=2\n');
  await fs.writeFile(path.join(gitWorkspace, '.env.example'), 'EXAMPLE=2\n');
  await fs.writeFile(path.join(gitWorkspace, 'src', 'index.ts'), 'export const answer = 43;\n');
  execFileSync('git', ['add', '-f', '.env', '.env.example', 'src/index.ts'], { cwd: gitWorkspace });
});

afterAll(async () => {
  config.workspacesDir = originalWorkspacesDir;
  await fs.rm(tempRoot, { recursive: true, force: true });
});

describe('B2 read_file containment', () => {
  it('blocks protected direct, nested and symlink targets while allowing templates and internal links', async () => {
    for (const target of [
      '.env',
      '.env.local',
      '.git/config',
      'src/.env.production',
      'leak-env.txt',
      'leak-local.txt',
      'leak-git.txt',
    ]) {
      const result = await runTool('read_file', ctx(), { path: target });
      expect(result, target).toMatchObject({ ok: false, blocked: 'sandbox_violation' });
      expect(result.output, target).not.toContain('SECRET');
      expect(result.output, target).not.toContain('secret-git');
      expect(result.output, target).not.toContain(tempRoot);
    }

    const example = await runTool('read_file', ctx(), { path: '.env.example' });
    expect(example.ok).toBe(true);
    expect(example.output).toContain('EXAMPLE=1');

    const internal = await runTool('read_file', ctx(), { path: 'normal-link.txt' });
    expect(internal.ok).toBe(true);
    expect(internal.output).toContain('answer = 42');
  });

  it('refuses escape, sibling, dangling and FIFO reads without raw diagnostics or blocking', async () => {
    for (const target of ['escape.txt', 'sibling-link.txt', 'dangling.txt']) {
      const result = await runTool('read_file', ctx(), { path: target });
      expect(result, target).toMatchObject({ ok: false, blocked: 'sandbox_violation' });
      expect(result.output, target).not.toContain(outsideRoot);
      expect(result.output, target).not.toContain(siblingRoot);
      expect(result.output, target).not.toContain(tempRoot);
    }

    const fifo = path.join(workspaceRoot, 'src', 'read-fifo');
    execFileSync('mkfifo', [fifo]);
    try {
      const started = Date.now();
      const result = await runTool('read_file', ctx(), { path: 'src/read-fifo' });
      expect(Date.now() - started).toBeLessThan(2_000);
      expect(result.ok).toBe(false);
      expect(result.output).toContain('not a regular file');
      expect(result.output).not.toContain(tempRoot);
      expect(result.output).not.toMatch(/ENXIO|ENOENT|EACCES|EPERM|permission denied/i);
    } finally {
      await fs.unlink(fifo).catch(() => undefined);
    }

    const directory = await runTool('read_file', ctx(), { path: 'src' });
    expect(directory.ok).toBe(false);
    expect(directory.output).toContain('directory');

    const missing = await runTool('read_file', ctx(), { path: 'nope.txt' });
    expect(missing.ok).toBe(false);
    expect(missing.output).toContain('not found');
    expect(missing.output).not.toContain(tempRoot);
  });

  it('closes the read_file descriptor after bounded truncation', async () => {
    const target = path.join(workspaceRoot, 'long-b2.txt');
    await fs.writeFile(
      target,
      Array.from({ length: 600 }, (_, index) => `line ${index + 1}`).join('\n'),
    );
    const originalOpen = fs.open.bind(fs);
    let opened = false;
    let closed = false;
    const spy = vi.spyOn(fs, 'open').mockImplementation((async (
      file: Parameters<typeof fs.open>[0],
      flags?: Parameters<typeof fs.open>[1],
      mode?: Parameters<typeof fs.open>[2],
    ) => {
      const handle = await originalOpen(file, flags, mode);
      if (String(file) === target) {
        opened = true;
        const originalClose = handle.close.bind(handle);
        Object.defineProperty(handle, 'close', {
          value: async () => {
            closed = true;
            return originalClose();
          },
        });
      }
      return handle;
    }) as typeof fs.open);

    try {
      const result = await runTool('read_file', ctx(), { path: 'long-b2.txt' });
      expect(result.ok).toBe(true);
      expect(result.truncated).toBe(true);
      expect(opened).toBe(true);
      expect(closed).toBe(true);
    } finally {
      spy.mockRestore();
      await fs.unlink(target).catch(() => undefined);
    }
  });

  it('refuses a symlink swapped in between lstat and open', async () => {
    const target = path.join(workspaceRoot, 'src', 'race-read-file.txt');
    const backup = path.join(workspaceRoot, 'src', 'race-read-file-original.txt');
    const outsideTarget = path.join(outsideRoot, 'race-read-secret.txt');
    await fs.writeFile(target, 'original-sentinel\n');
    await fs.writeFile(outsideTarget, 'outside-race-sentinel\n');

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
        (flags & (fsSync.constants.O_NOFOLLOW ?? 0)) !== 0
      ) {
        triggered = true;
        fsSync.renameSync(target, backup);
        fsSync.symlinkSync(outsideTarget, target);
      }
      return originalOpen(file, flags, mode);
    }) as typeof fs.open);

    try {
      const result = await runTool('read_file', ctx(), { path: 'src/race-read-file.txt' });
      expect(triggered).toBe(true);
      expect(result).toMatchObject({ ok: false, blocked: 'sandbox_violation' });
      expect(await fs.readFile(outsideTarget, 'utf8')).toBe('outside-race-sentinel\n');
      expect(await fs.readFile(backup, 'utf8')).toBe('original-sentinel\n');
    } finally {
      spy.mockRestore();
      await fs.unlink(target).catch(() => undefined);
      await fs.unlink(backup).catch(() => undefined);
      await fs.unlink(outsideTarget).catch(() => undefined);
    }
  });

  it('refuses a FIFO swapped in between lstat and open without blocking', async () => {
    const target = path.join(workspaceRoot, 'src', 'race-read-fifo.txt');
    const backup = path.join(workspaceRoot, 'src', 'race-read-fifo-original.txt');
    await fs.writeFile(target, 'original-fifo-sentinel\n');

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
        (flags & (fsSync.constants.O_NOFOLLOW ?? 0)) !== 0
      ) {
        triggered = true;
        fsSync.renameSync(target, backup);
        execFileSync('mkfifo', [target]);
      }
      return originalOpen(file, flags, mode);
    }) as typeof fs.open);

    try {
      const started = Date.now();
      const result = await runTool('read_file', ctx(), { path: 'src/race-read-fifo.txt' });
      expect(Date.now() - started).toBeLessThan(2_000);
      expect(triggered).toBe(true);
      expect(result.ok).toBe(false);
      expect(result.output).toContain('not a regular file');
      expect(await fs.readFile(backup, 'utf8')).toBe('original-fifo-sentinel\n');
    } finally {
      spy.mockRestore();
      await fs.unlink(target).catch(() => undefined);
      await fs.unlink(backup).catch(() => undefined);
    }
  });
});

describe('B2 list_files containment', () => {
  it('blocks protected starting paths and symlink aliases', async () => {
    for (const target of [
      '.git',
      '.env',
      '.env.local',
      '.git/config',
      'git-link',
      'leak-env.txt',
      'leak-local.txt',
    ]) {
      const result = await runTool('list_files', ctx(), { path: target });
      expect(result, target).toMatchObject({ ok: false, blocked: 'sandbox_violation' });
      expect(result.output, target).not.toContain('SECRET');
      expect(result.output, target).not.toContain(tempRoot);
    }

    const escape = await runTool('list_files', ctx(), { path: 'escape.txt' });
    expect(escape).toMatchObject({ ok: false, blocked: 'sandbox_violation' });
    const sibling = await runTool('list_files', ctx(), { path: 'sibling-link.txt' });
    expect(sibling).toMatchObject({ ok: false, blocked: 'sandbox_violation' });
    const dangling = await runTool('list_files', ctx(), { path: 'dangling.txt' });
    expect(dangling).toMatchObject({ ok: false, blocked: 'sandbox_violation' });
  });

  it('hides protected children, keeps templates, and handles file/missing/FIFO targets cleanly', async () => {
    const top = await runTool('list_files', ctx(), {});
    expect(top.ok).toBe(true);
    const lines = top.output.split('\n');
    expect(lines).toContain('src/');
    expect(lines).toContain('.env.example');
    expect(lines).not.toContain('.env');
    expect(lines).not.toContain('.env.local');
    expect(lines).not.toContain('.git/');
    expect(lines).not.toContain('node_modules/');

    const example = await runTool('list_files', ctx(), { path: '.env.example' });
    expect(example).toEqual({ ok: true, output: '.env.example' });

    const file = await runTool('list_files', ctx(), { path: 'README.md' });
    expect(file).toEqual({ ok: true, output: 'README.md' });

    const missing = await runTool('list_files', ctx(), { path: 'missing-dir' });
    expect(missing.ok).toBe(false);
    expect(missing.output).not.toContain(tempRoot);

    const fifo = path.join(workspaceRoot, 'src', 'list-fifo');
    execFileSync('mkfifo', [fifo]);
    try {
      const result = await runTool('list_files', ctx(), { path: 'src/list-fifo' });
      expect(result.ok).toBe(false);
      expect(result.output).not.toContain(tempRoot);
    } finally {
      await fs.unlink(fifo).catch(() => undefined);
    }
  });
});

describe('B2 search_code containment', () => {
  it('blocks protected file, directory and symlink search roots before spawning rg', async () => {
    for (const target of [
      '.env',
      '.env.local',
      '.git/config',
      '.git',
      'leak-env.txt',
      'leak-local.txt',
      'leak-git.txt',
      'git-link',
    ]) {
      const result = await runTool('search_code', ctx(), { path: target, query: 'SECRET' });
      expect(result, target).toMatchObject({ ok: false, blocked: 'sandbox_violation' });
      expect(result.output, target).not.toContain('SECRET');
      expect(result.output, target).not.toContain('secret-git');
      expect(result.output, target).not.toContain(tempRoot);
    }

    for (const target of ['escape.txt', 'sibling-link.txt', 'dangling.txt']) {
      const result = await runTool('search_code', ctx(), { path: target, query: 'sentinel' });
      expect(result, target).toMatchObject({ ok: false, blocked: 'sandbox_violation' });
      expect(result.output, target).not.toContain('outside-sentinel');
      expect(result.output, target).not.toContain('sibling-sentinel');
      expect(result.output, target).not.toContain(tempRoot);
    }
  });

  it('filters protected lines and keeps filenames for single-file and directory searches', async () => {
    const rootSearch = await runTool('search_code', ctx(), { query: 'SECRET' });
    expect(rootSearch.ok).toBe(true);
    expect(rootSearch.output).not.toContain('alpha-env');
    expect(rootSearch.output).not.toContain('alpha-local');
    expect(rootSearch.output).not.toContain('nested');
    expect(rootSearch.output).toContain('.env.example:');

    const example = await runTool('search_code', ctx(), {
      path: '.env.example',
      query: 'EXAMPLE',
    });
    expect(example.ok).toBe(true);
    expect(example.output).toContain('.env.example:1:EXAMPLE=1');

    const single = await runTool('search_code', ctx(), { path: 'src/index.ts', query: 'answer' });
    expect(single.ok).toBe(true);
    expect(single.output).toContain('src/index.ts:1:');

    const directory = await runTool('search_code', ctx(), { path: 'src', query: 'answer' });
    expect(directory.ok).toBe(true);
    expect(directory.output).toContain('src/index.ts:1:');
  });
});

describe('B2 git_diff containment', () => {
  it('filters tracked protected paths from diffs and preserves safe template/source diffs', async () => {
    const gitCtx = ctxForSlug('gitws');
    const result = await runTool('git_diff', gitCtx, { staged: true });

    expect(result.ok).toBe(true);
    expect(result.output).toContain('src/index.ts');
    expect(result.output).toContain('+export const answer = 43;');
    expect(result.output).toContain('.env.example');
    expect(result.output).not.toContain('GITWS_SECRET');
    expect(result.output).not.toMatch(/diff --git a\/\.env b\/\.env(\s|$)/);
  });
});

describe('B2 read-tool workspace-root trust', () => {
  it('refuses symlinked, contradictory and missing workspace roots without mutation', async () => {
    const calls: Array<[Parameters<typeof runTool>[0], Record<string, unknown>]> = [
      ['read_file', { path: 'src/index.ts' }],
      ['list_files', {}],
      ['search_code', { query: 'answer' }],
      ['git_diff', {}],
    ];

    for (const [tool, args] of calls) {
      const symlinked = await runTool(tool, ctxForSlug('symlink-root'), args);
      expect(symlinked, `${tool} symlink-root`).toMatchObject({
        ok: false,
        blocked: 'sandbox_violation',
      });
      expect(symlinked.output, `${tool} symlink-root`).not.toContain(tempRoot);
      expect(symlinked.output, `${tool} symlink-root`).not.toContain(siblingRoot);

      const contradictory = await runTool(
        tool,
        ctx({ workspaceRoot: siblingRoot, workspaceSlug: 'alpha' }),
        args,
      );
      expect(contradictory, `${tool} contradictory`).toMatchObject({
        ok: false,
        blocked: 'sandbox_violation',
      });
      expect(contradictory.output, `${tool} contradictory`).not.toContain(tempRoot);

      const missing = await runTool(tool, ctxForSlug('missing-root'), args);
      expect(missing, `${tool} missing`).toMatchObject({
        ok: false,
        blocked: 'sandbox_violation',
      });
      expect(missing.output, `${tool} missing`).not.toContain(tempRoot);
    }

    expect(await fs.readFile(path.join(workspaceRoot, 'src', 'index.ts'), 'utf8')).toBe(
      'export const answer = 42;\n',
    );
    expect(await fs.readFile(path.join(siblingRoot, 'secret.txt'), 'utf8')).toBe(
      'sibling-sentinel\n',
    );
    await expect(fs.stat(path.join(config.workspacesDir, 'missing-root'))).rejects.toThrow();
  });
});
