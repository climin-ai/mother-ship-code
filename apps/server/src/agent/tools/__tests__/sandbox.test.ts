import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApiError } from '@mothership/shared';
import { config } from '../../../config.js';
import {
  assertNotProtected,
  assertToolAllowed,
  checkCommand,
  requiresApproval,
  resolveSandboxPath,
  type SandboxContext,
} from '../sandbox.js';

/**
 * Sandbox security matrix (docs/FEATURES.md Feature 4, docs/AUTH_SECURITY.md §3).
 *
 * Both sides of every boundary are exercised: a path that is just inside the
 * jail passes, and the same path one segment outside is refused.
 */
let tempRoot: string;
let workspaceRoot: string;
let siblingRoot: string;
let outsideRoot: string;

function ctx(overrides: Partial<SandboxContext> = {}): SandboxContext {
  return { workspaceRoot, mode: 'workspace_jail', ...overrides };
}

beforeAll(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'mothership-sandbox-'));
  workspaceRoot = path.join(tempRoot, 'workspaces', 'alpha');
  siblingRoot = path.join(tempRoot, 'workspaces', 'beta');
  outsideRoot = path.join(tempRoot, 'outside');

  await fs.mkdir(path.join(workspaceRoot, 'src'), { recursive: true });
  await fs.mkdir(path.join(workspaceRoot, '.git'), { recursive: true });
  await fs.mkdir(siblingRoot, { recursive: true });
  await fs.mkdir(outsideRoot, { recursive: true });

  await fs.writeFile(path.join(workspaceRoot, 'src', 'index.ts'), 'export const a = 1;\n');
  await fs.writeFile(path.join(workspaceRoot, '.env'), 'SECRET=1\n');
  await fs.writeFile(path.join(workspaceRoot, '.git', 'config'), '[core]\n');
  await fs.writeFile(path.join(siblingRoot, 'secret.txt'), 'sibling\n');
  await fs.writeFile(path.join(outsideRoot, 'escape.txt'), 'outside\n');

  // A symlink inside the jail that points outside it.
  await fs.symlink(outsideRoot, path.join(workspaceRoot, 'escape-link'));
});

afterAll(async () => {
  await fs.rm(tempRoot, { recursive: true, force: true });
});

describe('resolveSandboxPath', () => {
  it('allows a relative path inside the workspace', async () => {
    const resolved = await resolveSandboxPath(ctx(), 'src/index.ts');
    expect(resolved).toBe(path.join(workspaceRoot, 'src', 'index.ts'));
  });

  it('allows the workspace root itself', async () => {
    const resolved = await resolveSandboxPath(ctx(), '.');
    expect(resolved).toBe(workspaceRoot);
  });

  it('rejects parent-directory traversal', async () => {
    await expect(resolveSandboxPath(ctx(), '../../etc/passwd')).rejects.toThrow(ApiError);
  });

  it('rejects traversal that lands on a sibling workspace', async () => {
    await expect(resolveSandboxPath(ctx(), '../beta/secret.txt')).rejects.toThrow(ApiError);
  });

  it('rejects an absolute path outside the jail', async () => {
    await expect(resolveSandboxPath(ctx(), '/etc/passwd')).rejects.toThrow(ApiError);
  });

  it('rejects a symlink that escapes the jail', async () => {
    await expect(resolveSandboxPath(ctx(), 'escape-link/escape.txt')).rejects.toMatchObject({
      code: 'SANDBOX_VIOLATION',
    });
  });

  it('rejects a write whose parent does not exist', async () => {
    await expect(
      resolveSandboxPath(ctx(), 'missing-dir/new.ts', { forWrite: true }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('allows a new file in an existing directory for writing', async () => {
    const resolved = await resolveSandboxPath(ctx(), 'src/new-file.ts', { forWrite: true });
    expect(resolved).toBe(path.join(workspaceRoot, 'src', 'new-file.ts'));
  });

  it('rejects a null byte in the path', async () => {
    await expect(resolveSandboxPath(ctx(), 'src/index.ts\u0000.png')).rejects.toMatchObject({
      code: 'SANDBOX_VIOLATION',
    });
  });

  it('refuses extended_path when no mount is provisioned', async () => {
    await expect(
      resolveSandboxPath(ctx({ mode: 'extended_path' }), 'src/index.ts'),
    ).rejects.toMatchObject({ code: 'SANDBOX_VIOLATION' });
  });

  it('allows the configured extended root when provisioned', async () => {
    const resolved = await resolveSandboxPath(
      ctx({ mode: 'extended_path', extendedRoot: outsideRoot }),
      path.join(outsideRoot, 'escape.txt'),
    );
    expect(resolved).toBe(path.join(outsideRoot, 'escape.txt'));
  });

  it('refuses full_ssd when host access is not provisioned', async () => {
    await expect(
      resolveSandboxPath(ctx({ mode: 'full_ssd' }), 'src/index.ts'),
    ).rejects.toMatchObject({ code: 'SANDBOX_VIOLATION' });
  });

  it('allows host paths in full_ssd once provisioned', async () => {
    const resolved = await resolveSandboxPath(
      ctx({ mode: 'full_ssd', fullSsdEnabled: true }),
      '/etc/hostname',
    );
    expect(resolved).toBe('/etc/hostname');
  });
});

describe('assertNotProtected', () => {
  it('blocks .git', () => {
    expect(() =>
      assertNotProtected(workspaceRoot, path.join(workspaceRoot, '.git', 'config')),
    ).toThrow(ApiError);
  });

  it('blocks .env', () => {
    expect(() => assertNotProtected(workspaceRoot, path.join(workspaceRoot, '.env'))).toThrow(
      ApiError,
    );
  });

  it('blocks .env variants', () => {
    expect(() => assertNotProtected(workspaceRoot, path.join(workspaceRoot, '.env.local'))).toThrow(
      ApiError,
    );
  });

  it('allows a normal source file', () => {
    expect(() =>
      assertNotProtected(workspaceRoot, path.join(workspaceRoot, 'src', 'index.ts')),
    ).not.toThrow();
  });

  it('allows a file that merely mentions env in its name', () => {
    expect(() =>
      assertNotProtected(workspaceRoot, path.join(workspaceRoot, 'src', 'environment.ts')),
    ).not.toThrow();
  });
});

describe('checkCommand denylist', () => {
  it.each([
    ['rm -rf /', 'root delete'],
    ['rm -rf / ', 'root delete with space'],
    ['sudo apt install x', 'privilege escalation'],
    ['chmod 777 .', 'world-writable'],
    ['chmod -R 777 src', 'recursive world-writable'],
    ['mkfs.ext4 /dev/sda1', 'formatting'],
    ['dd if=/dev/zero of=/dev/sda', 'raw device write'],
    ['shutdown -h now', 'shutdown'],
    ['reboot', 'reboot'],
    [':(){ :|:& };:', 'fork bomb'],
    ['crontab -r', 'cron wipe'],
  ])('blocks %s (%s)', (command) => {
    expect(checkCommand(command).ok).toBe(false);
  });

  it.each([
    'ls -la',
    'npm test',
    'git status',
    'pnpm -r typecheck',
    'rg "pattern" src',
    'cat package.json',
  ])('allows %s', (command) => {
    expect(checkCommand(command).ok).toBe(true);
  });

  it('blocks a shell write to .env', () => {
    expect(checkCommand('echo "SECRET=1" > .env').ok).toBe(false);
  });

  it('blocks a shell write into .git', () => {
    expect(checkCommand('echo x >> .git/config').ok).toBe(false);
  });

  it('allows reading .env with cat, because the file tools own that decision', () => {
    // The shell denylist targets *writes*; read_file applies the read policy.
    expect(checkCommand('cat .env').ok).toBe(true);
  });

  it('rejects an empty command', () => {
    expect(checkCommand('   ').ok).toBe(false);
  });
});

describe('checkCommand — shell targets (B3)', () => {
  const ctxFor = (root: string): SandboxContext => ({
    workspaceRoot: root,
    mode: 'workspace_jail',
  });

  it('blocks a recursive delete of the data directory', () => {
    // In the container this is `rm -rf /app/data`, which holds mothership.db.
    const result = checkCommand(`rm -rf "${config.dataDir}"`, ctxFor(workspaceRoot));

    expect(result.ok).toBe(false);
    expect(result.reason).toContain('data directory');
  });

  it('blocks a recursive delete of every workspace', () => {
    const result = checkCommand(`rm -rf "${config.workspacesDir}/*"`, ctxFor(workspaceRoot));

    expect(result.ok).toBe(false);
    expect(result.reason).toContain('workspaces root');
  });

  it('blocks a recursive delete of a sibling workspace', () => {
    const active = path.join(config.workspacesDir, 'alpha');
    const sibling = path.join(config.workspacesDir, 'beta');

    expect(checkCommand(`rm -rf "${sibling}"`, ctxFor(active)).ok).toBe(false);
  });

  it('blocks --no-preserve-root, which defeats the root-delete guard', () => {
    expect(checkCommand('rm -rf --no-preserve-root /', ctxFor(workspaceRoot)).ok).toBe(false);
  });

  it('still allows removing a build artefact inside the workspace', () => {
    expect(checkCommand('rm -rf node_modules', ctxFor(workspaceRoot)).ok).toBe(true);
    expect(checkCommand(`rm -rf ${workspaceRoot}/node_modules`, ctxFor(workspaceRoot)).ok).toBe(
      true,
    );
  });

  it('blocks a copy into a sibling workspace or the data volume', () => {
    const active = path.join(config.workspacesDir, 'alpha');
    const sibling = path.join(config.workspacesDir, 'beta');
    const ctx = ctxFor(active);

    expect(checkCommand(`cp payload.txt "${sibling}/payload.txt"`, ctx).ok).toBe(false);
  });

  it('still allows ordinary copies inside the workspace', () => {
    expect(checkCommand('cp a.txt b.txt', ctxFor(workspaceRoot)).ok).toBe(true);
    expect(checkCommand('mkdir -p src/nested', ctxFor(workspaceRoot)).ok).toBe(true);
  });

  it('still allows moving and chmod inside the workspace', () => {
    expect(checkCommand('mv src/a.ts src/b.ts', ctxFor(workspaceRoot)).ok).toBe(true);
    expect(checkCommand('chmod 644 src/a.ts', ctxFor(workspaceRoot)).ok).toBe(true);
  });
});

describe('assertNotProtected — env templates (B3)', () => {
  it('refuses a real .env file', () => {
    expect(() => assertNotProtected(workspaceRoot, path.join(workspaceRoot, '.env'))).toThrow(
      ApiError,
    );
  });

  it('allows .env.example and .env.sample', () => {
    expect(() =>
      assertNotProtected(workspaceRoot, path.join(workspaceRoot, '.env.example')),
    ).not.toThrow();
    expect(() =>
      assertNotProtected(workspaceRoot, path.join(workspaceRoot, 'apps/web/.env.sample')),
    ).not.toThrow();
  });
});

describe('permission modes', () => {
  it('allows read tools in read_only', () => {
    for (const tool of ['list_files', 'read_file', 'search_code', 'git_diff'] as const) {
      expect(() => assertToolAllowed(ctx({ mode: 'read_only' }), tool)).not.toThrow();
    }
  });

  it('refuses write tools in read_only', () => {
    for (const tool of ['write_file', 'run_command'] as const) {
      expect(() => assertToolAllowed(ctx({ mode: 'read_only' }), tool)).toThrow(ApiError);
    }
  });

  it('refuses unprovisioned elevated modes', () => {
    expect(() => assertToolAllowed(ctx({ mode: 'extended_path' }), 'read_file')).toThrow(ApiError);
    expect(() => assertToolAllowed(ctx({ mode: 'full_ssd' }), 'read_file')).toThrow(ApiError);
  });

  it('never requires approval in workspace_jail', () => {
    for (const tool of ['list_files', 'read_file', 'write_file', 'run_command'] as const) {
      expect(requiresApproval(ctx(), tool)).toBe(false);
    }
  });

  it('requires approval for writes and shell in extended_path', () => {
    const extended = ctx({ mode: 'extended_path', extendedRoot: outsideRoot });
    expect(requiresApproval(extended, 'write_file')).toBe(true);
    expect(requiresApproval(extended, 'run_command')).toBe(true);
    expect(requiresApproval(extended, 'read_file')).toBe(false);
  });

  it('requires approval for every call in full_ssd', () => {
    const full = ctx({ mode: 'full_ssd', fullSsdEnabled: true });
    for (const tool of [
      'list_files',
      'read_file',
      'write_file',
      'run_command',
      'git_diff',
    ] as const) {
      expect(requiresApproval(full, tool)).toBe(true);
    }
  });
});
