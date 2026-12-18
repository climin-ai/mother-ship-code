import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runGitRaw, scratchGitContext } from '../git.service.js';

/**
 * Regression for the diff path. `git diff --no-index` exits 1 when it finds
 * differences, so the caller must receive the unified output, not a rejection.
 */
let tempRoot: string;

beforeAll(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'mothership-git-raw-'));
  await fs.writeFile(path.join(tempRoot, 'new-file.ts'), 'export const created = true;\n');
});

afterAll(async () => {
  await fs.rm(tempRoot, { recursive: true, force: true });
});

describe('runGitRaw', () => {
  it('returns unified diff output when the command exits 1', async () => {
    const result = await runGitRaw(
      ['diff', '--no-color', '--no-index', '--', '/dev/null', 'new-file.ts'],
      { context: scratchGitContext(tempRoot) },
    );

    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain('diff --git');
    expect(result.stdout).toContain('+export const created = true;');
  });

  it('returns exit code 0 for a successful command', async () => {
    const result = await runGitRaw(['--version'], { context: scratchGitContext(tempRoot) });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('git version');
  });
});
