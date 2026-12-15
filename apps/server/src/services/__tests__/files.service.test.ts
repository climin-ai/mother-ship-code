import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { config } from '../../config.js';
import { assertInsideWorkspaces } from '../git.service.js';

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
