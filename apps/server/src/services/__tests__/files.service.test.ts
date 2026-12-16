import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { config } from '../../config.js';
import { assertInsideWorkspaces } from '../git.service.js';
import {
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
