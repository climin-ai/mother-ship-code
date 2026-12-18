import { execFileSync } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { issueSessionToken } from '../../auth/middleware.js';
import { config, SESSION_COOKIE_NAME } from '../../config.js';
import { getDb, initDatabase } from '../../db/client.js';
import { runMigrations, seedDatabase } from '../../db/migrations.js';
import type * as Queries from '../../db/queries.js';
import type * as GitService from '../../services/git.service.js';

/**
 * A-R11 route-level clone ownership and registration tests.
 * Real Hono route + auth/CSRF + SQLite; clone transport is injected with an
 * isolated local bare fixture so no external GitHub operation is performed.
 */
const mocks = vi.hoisted(() => ({
  cloneRemoteUrl: '',
  insertFailure: null as null | (() => void),
}));

vi.mock('../../services/git.service.js', async (importOriginal) => {
  const actual = await importOriginal<typeof GitService>();
  return {
    ...actual,
    cloneRepository: (
      input: Parameters<typeof actual.cloneRepository>[0],
      dependencies: Parameters<typeof actual.cloneRepository>[1] = {},
    ) => actual.cloneRepository(input, { ...dependencies, remoteUrl: mocks.cloneRemoteUrl }),
  };
});

vi.mock('../../db/queries.js', async (importOriginal) => {
  const actual = await importOriginal<typeof Queries>();
  return {
    ...actual,
    insertWorkspace: (input: Parameters<typeof actual.insertWorkspace>[0]) => {
      if (mocks.insertFailure) mocks.insertFailure();
      return actual.insertWorkspace(input);
    },
  };
});

let app: { request: (input: string | Request, init?: RequestInit) => Promise<Response> };
let cookie = '';
let tempRoot = '';
let bare = '';
let clientCounter = 0;

function api(pathname: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set('cookie', cookie);
  headers.set('host', 'mothership.test');
  if (!headers.has('x-forwarded-for')) {
    clientCounter += 1;
    headers.set(
      'x-forwarded-for',
      `10.70.${Math.floor(clientCounter / 250)}.${clientCounter % 250}`,
    );
  }
  if (!headers.has('origin')) headers.set('origin', 'http://mothership.test');
  return app.request(`http://mothership.test${pathname}`, { ...init, headers });
}

function createWorkspace(repoName = 'routes-demo', pat = 'ghp_synthetic_route_token') {
  return api('/api/v1/workspaces', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      repo_url: `https://github.com/fixture/${repoName}`,
      github_pat: pat,
      default_permission_mode: 'workspace_jail',
    }),
  });
}

function stagingEntries(): string[] {
  return fsSync.readdirSync(config.workspacesDir).filter((name) => name.startsWith('.clone-'));
}

beforeAll(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'mothership-ws-routes-'));
  config.dataDir = path.join(tempRoot, 'data');
  config.workspacesDir = path.join(tempRoot, 'workspaces');
  config.databasePath = path.join(config.dataDir, 'mothership.db');
  await fs.mkdir(config.dataDir, { recursive: true });
  await fs.mkdir(config.workspacesDir, { recursive: true });

  const originSrc = path.join(tempRoot, 'origin-src');
  bare = path.join(tempRoot, 'origin.git');
  await fs.mkdir(originSrc, { recursive: true });
  await fs.writeFile(path.join(originSrc, 'README.md'), '# routes fixture\n');
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: originSrc });
  execFileSync('git', ['add', '-A'], { cwd: originSrc });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init'], {
    cwd: originSrc,
  });
  execFileSync('git', ['clone', '-q', '--bare', originSrc, bare], { cwd: tempRoot });
  mocks.cloneRemoteUrl = bare;

  const db = initDatabase();
  runMigrations(db);
  seedDatabase(db);
  cookie = `${SESSION_COOKIE_NAME}=${await issueSessionToken()}`;
  const { createApp } = await import('../../app.js');
  app = createApp() as unknown as typeof app;
});

afterAll(async () => {
  await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
});

beforeEach(async () => {
  mocks.insertFailure = null;
  getDb().prepare('DELETE FROM workspaces').run();
  await fs.rm(config.workspacesDir, { recursive: true, force: true }).catch(() => undefined);
  await fs.mkdir(config.workspacesDir, { recursive: true });
});

describe('A-R11 clone ownership through database registration', () => {
  it('rejects pre-existing empty and populated destinations without replacing them', async () => {
    const localPath = path.join(config.workspacesDir, 'routes-demo');
    await fs.mkdir(localPath);
    const empty = await createWorkspace();
    expect(empty.status).toBe(409);
    expect(fsSync.readdirSync(localPath)).toEqual([]);
    expect(stagingEntries()).toEqual([]);

    await fs.rm(localPath, { recursive: true, force: true });
    await fs.mkdir(localPath);
    await fs.writeFile(path.join(localPath, 'keep.txt'), 'keep\n');
    const populated = await createWorkspace();
    expect(populated.status).toBe(409);
    expect(await fs.readFile(path.join(localPath, 'keep.txt'), 'utf8')).toBe('keep\n');
    expect(stagingEntries()).toEqual([]);
    expect((getDb().prepare('SELECT COUNT(*) AS n FROM workspaces').get() as { n: number }).n).toBe(
      0,
    );
  });

  it('registers one winner under concurrent same-slug requests and preserves it', async () => {
    const [first, second] = await Promise.all([createWorkspace(), createWorkspace()]);
    const statuses = [first.status, second.status].sort();
    expect(statuses).toEqual([201, 409]);

    const rows = getDb().prepare('SELECT id, local_path FROM workspaces').all() as Array<{
      id: string;
      local_path: string;
    }>;
    expect(rows).toHaveLength(1);
    const localPath = path.join(config.workspacesDir, 'routes-demo');
    expect(rows[0]?.local_path).toBe(localPath);
    expect(await fs.readFile(path.join(localPath, 'README.md'), 'utf8')).toContain(
      'routes fixture',
    );
    expect(stagingEntries()).toEqual([]);
    expect(
      fsSync.readdirSync(config.dataDir).filter((name) => name.startsWith('.git-auth-')),
    ).toEqual([]);
    for (const response of [first, second]) {
      expect(await response.text()).not.toContain('ghp_synthetic_route_token');
    }
  });

  it('preserves a successfully registered workspace after a competing failure', async () => {
    const created = await createWorkspace();
    expect(created.status).toBe(201);
    const localPath = path.join(config.workspacesDir, 'routes-demo');

    const competing = await createWorkspace();
    expect(competing.status).toBe(409);
    expect(await fs.readFile(path.join(localPath, 'README.md'), 'utf8')).toContain(
      'routes fixture',
    );
    expect((getDb().prepare('SELECT COUNT(*) AS n FROM workspaces').get() as { n: number }).n).toBe(
      1,
    );
    expect(stagingEntries()).toEqual([]);
  });

  it('cleans the owned checkout on non-unique registration failure and sanitizes the error', async () => {
    const rawSentinel = 'RAW-SQLITE-SENTINEL /app/data/mothership.db';
    mocks.insertFailure = () => {
      throw Object.assign(new Error(rawSentinel), { code: 'SQLITE_BUSY' });
    };

    const response = await createWorkspace();
    expect(response.status).toBe(500);
    const text = await response.text();
    expect(text).not.toContain(rawSentinel);
    expect(text).not.toContain('RAW-SQLITE-SENTINEL');
    expect(text).not.toContain('ghp_synthetic_route_token');
    expect(text).not.toContain(config.dataDir);
    expect(text).not.toContain(config.workspacesDir);
    expect(text).not.toContain('SQLITE_BUSY');
    expect(fsSync.existsSync(path.join(config.workspacesDir, 'routes-demo'))).toBe(false);
    expect(stagingEntries()).toEqual([]);
    expect((getDb().prepare('SELECT COUNT(*) AS n FROM workspaces').get() as { n: number }).n).toBe(
      0,
    );
  });

  it('maps partial unique index conflicts for slug and local_path to a clean conflict and removes the owned checkout', async () => {
    for (const column of ['slug', 'local_path'] as const) {
      const rawSentinel = `UNIQUE constraint failed: workspaces.${column} RAW-UNIQUE-SENTINEL`;
      const sqliteMessage = `UNIQUE constraint failed: workspaces.${column} RAW-UNIQUE-SENTINEL`;
      mocks.insertFailure = () => {
        throw Object.assign(new Error(sqliteMessage), { code: 'SQLITE_CONSTRAINT_UNIQUE' });
      };

      const response = await createWorkspace();
      expect(response.status, column).toBe(409);
      const text = await response.text();
      expect(text).not.toContain('RAW-UNIQUE-SENTINEL');
      expect(text).not.toContain(rawSentinel);
      expect(text).not.toContain(sqliteMessage);
      expect(text).not.toContain('ghp_synthetic_route_token');
      expect(fsSync.existsSync(path.join(config.workspacesDir, 'routes-demo'))).toBe(false);
      expect(stagingEntries()).toEqual([]);
      expect(
        (getDb().prepare('SELECT COUNT(*) AS n FROM workspaces').get() as { n: number }).n,
      ).toBe(0);
      mocks.insertFailure = null;
    }
  });

  it('preserves a replacement destination when ownership changes before cleanup', async () => {
    const rawSentinel = 'SQLITE_IOERR RAW-OWNERSHIP-SENTINEL';
    mocksOwnershipChange(rawSentinel);

    const response = await createWorkspace();
    expect(response.status).toBe(500);
    const text = await response.text();
    expect(text).not.toContain('RAW-OWNERSHIP-SENTINEL');
    expect(text).not.toContain(rawSentinel);
    expect(text).not.toContain('ghp_synthetic_route_token');
    expect(text).not.toContain(config.workspacesDir);

    const localPath = path.join(config.workspacesDir, 'routes-demo');
    expect(await fs.readFile(path.join(localPath, 'keep.txt'), 'utf8')).toBe('replacement\n');
    expect(stagingEntries()).toEqual([]);
  });

  it('re-clones the same repo after a purged soft delete while preserving old history', async () => {
    const first = await createWorkspace();
    expect(first.status).toBe(201);
    const firstWorkspace = (await first.json()) as { id: string; slug: string; local_path: string };
    const localPath = path.join(config.workspacesDir, 'routes-demo');
    expect(firstWorkspace.local_path).toBe(localPath);

    getDb()
      .prepare(
        `INSERT INTO pull_requests
           (id, workspace_id, session_id, branch_name, commit_sha, pr_number, pr_url, title, status)
         VALUES ('pr-history', ?, NULL, 'feat/old', 'abc123', 7,
                 'https://github.com/fixture/routes-demo/pull/7', 'Historical PR', 'open')`,
      )
      .run(firstWorkspace.id);

    const deleted = await api(`/api/v1/workspaces/${firstWorkspace.id}?purge_files=true`, {
      method: 'DELETE',
    });
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toMatchObject({
      deleted: true,
      id: firstWorkspace.id,
      files_purged: true,
    });
    expect(fsSync.existsSync(localPath)).toBe(false);

    const oldRow = getDb()
      .prepare('SELECT id, deleted_at FROM workspaces WHERE id = ?')
      .get(firstWorkspace.id) as { id: string; deleted_at: string | null } | undefined;
    expect(oldRow?.id).toBe(firstWorkspace.id);
    expect(oldRow?.deleted_at).toEqual(expect.any(String));
    expect(
      getDb().prepare('SELECT workspace_id FROM pull_requests WHERE id = ?').get('pr-history'),
    ).toEqual({ workspace_id: firstWorkspace.id });

    const second = await createWorkspace();
    expect(second.status).toBe(201);
    const secondWorkspace = (await second.json()) as { id: string };
    expect(secondWorkspace.id).not.toBe(firstWorkspace.id);
    expect(await fs.readFile(path.join(localPath, 'README.md'), 'utf8')).toContain(
      'routes fixture',
    );
    expect(
      (
        getDb().prepare('SELECT COUNT(*) AS n FROM workspaces WHERE deleted_at IS NULL').get() as {
          n: number;
        }
      ).n,
    ).toBe(1);
    expect(
      getDb().prepare('SELECT workspace_id FROM pull_requests WHERE id = ?').get('pr-history'),
    ).toEqual({ workspace_id: firstWorkspace.id });
    expect((getDb().prepare('SELECT COUNT(*) AS n FROM workspaces').get() as { n: number }).n).toBe(
      2,
    );

    const duplicate = await createWorkspace();
    expect(duplicate.status).toBe(409);
    expect(stagingEntries()).toEqual([]);
  });

  it('rejects re-cloning while the unpurged workspace directory still exists and leaves it untouched', async () => {
    const first = await createWorkspace();
    expect(first.status).toBe(201);
    const firstWorkspace = (await first.json()) as { id: string };
    const localPath = path.join(config.workspacesDir, 'routes-demo');

    const deleted = await api(`/api/v1/workspaces/${firstWorkspace.id}`, { method: 'DELETE' });
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toMatchObject({
      deleted: true,
      id: firstWorkspace.id,
      files_purged: false,
    });
    expect(fsSync.existsSync(localPath)).toBe(true);
    expect(await fs.readFile(path.join(localPath, 'README.md'), 'utf8')).toContain(
      'routes fixture',
    );

    const again = await createWorkspace();
    expect(again.status).toBe(409);
    expect(await fs.readFile(path.join(localPath, 'README.md'), 'utf8')).toContain(
      'routes fixture',
    );
    expect(stagingEntries()).toEqual([]);
    expect((getDb().prepare('SELECT COUNT(*) AS n FROM workspaces').get() as { n: number }).n).toBe(
      1,
    );
    expect(
      (
        getDb().prepare('SELECT COUNT(*) AS n FROM workspaces WHERE deleted_at IS NULL').get() as {
          n: number;
        }
      ).n,
    ).toBe(0);
  });
});

function mocksOwnershipChange(rawSentinel: string): void {
  mocks.insertFailure = () => {
    const localPath = path.join(config.workspacesDir, 'routes-demo');
    const displaced = path.join(tempRoot, `displaced-${Date.now()}-${Math.random()}`);
    fsSync.renameSync(localPath, displaced);
    fsSync.mkdirSync(localPath);
    fsSync.writeFileSync(path.join(localPath, 'keep.txt'), 'replacement\n');
    throw Object.assign(new Error(rawSentinel), { code: 'SQLITE_IOERR' });
  };
}

describe('B2 workspace read endpoint containment', () => {
  async function createDemoWorkspace(): Promise<{ id: string; localPath: string }> {
    const response = await createWorkspace();
    expect(response.status).toBe(201);
    const payload = (await response.json()) as { id: string };
    return { id: payload.id, localPath: path.join(config.workspacesDir, 'routes-demo') };
  }

  function expectSanitized(text: string, extra: string[] = []): void {
    expect(text).not.toContain(config.workspacesDir);
    expect(text).not.toContain(tempRoot);
    for (const value of extra) expect(text).not.toContain(value);
    expect(text).not.toMatch(/ENOENT|EACCES|ENOTDIR/);
  }

  it('enforces /files per-repository containment, protected paths and clean errors', async () => {
    const { id, localPath } = await createDemoWorkspace();
    const sibling = path.join(config.workspacesDir, 'sibling-route');
    await fs.mkdir(sibling, { recursive: true });
    await fs.writeFile(path.join(sibling, 'secret.txt'), 'sibling-route-secret\n');
    await fs.writeFile(path.join(localPath, '.env'), 'ROUTE_ENV_SECRET=1\n');
    await fs.writeFile(path.join(localPath, '.env.example'), 'EXAMPLE=1\n');
    await fs.writeFile(path.join(localPath, 'README.md'), '# routes\n');
    await fs.symlink(path.join(localPath, '.env'), path.join(localPath, 'leak.txt'));
    await fs.symlink(sibling, path.join(localPath, 'sibling-link'));
    execFileSync('mkfifo', [path.join(localPath, 'fifo')]);

    try {
      for (const target of [
        `../${path.basename(sibling)}`,
        '.git',
        '.env',
        'leak.txt',
        'sibling-link',
      ]) {
        const response = await api(
          `/api/v1/workspaces/${id}/files?path=${encodeURIComponent(target)}`,
        );
        expect(response.status, target).toBe(403);
        const text = await response.text();
        expect(JSON.parse(text)).toMatchObject({ error: { code: 'SANDBOX_VIOLATION' } });
        expectSanitized(text, [sibling]);
      }

      const missing = await api(`/api/v1/workspaces/${id}/files?path=missing-dir`);
      expect(missing.status).toBe(404);
      expectSanitized(await missing.text());

      const file = await api(`/api/v1/workspaces/${id}/files?path=README.md`);
      expect(file.status).toBe(400);
      expect(await file.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });

      const started = Date.now();
      const fifo = await api(`/api/v1/workspaces/${id}/files?path=fifo`);
      expect(Date.now() - started).toBeLessThan(2_000);
      expect(fifo.status).toBe(400);
      expectSanitized(await fifo.text());

      const tree = await api(`/api/v1/workspaces/${id}/files`);
      expect(tree.status).toBe(200);
      const body = (await tree.json()) as { files: Array<{ path: string }> };
      const paths = body.files.map((entry) => entry.path);
      expect(paths).toContain('README.md');
      expect(paths).toContain('.env.example');
      expect(paths).not.toContain('.env');
      expect(paths).not.toContain('.git');
    } finally {
      await fs.rm(sibling, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  it('enforces /file and /plan containment, symlink-root rejection and sanitized errors', async () => {
    const { id, localPath } = await createDemoWorkspace();
    const outsidePlan = path.join(tempRoot, 'outside-route-plan.md');
    await fs.writeFile(outsidePlan, '# PLAN\n\n- [ ] **T-ONE Outside**\n');
    await fs.writeFile(path.join(localPath, '.env'), 'ROUTE_FILE_SECRET=1\n');
    await fs.writeFile(path.join(localPath, 'README.md'), '# routes\n');
    await fs.symlink(path.join(localPath, '.env'), path.join(localPath, 'leak.txt'));
    await fs.symlink(outsidePlan, path.join(localPath, 'PLAN.md'));
    execFileSync('mkfifo', [path.join(localPath, 'fifo')]);

    const protectedFile = await api(`/api/v1/workspaces/${id}/file?path=.env`);
    expect(protectedFile.status).toBe(403);
    expectSanitized(await protectedFile.text());

    const symlinkFile = await api(`/api/v1/workspaces/${id}/file?path=leak.txt`);
    expect(symlinkFile.status).toBe(403);
    expectSanitized(await symlinkFile.text());

    const traversal = await api(`/api/v1/workspaces/${id}/file?path=../sibling`);
    expect(traversal.status).toBe(403);
    expectSanitized(await traversal.text());

    const missingFile = await api(`/api/v1/workspaces/${id}/file?path=missing.txt`);
    expect(missingFile.status).toBe(404);
    expectSanitized(await missingFile.text());

    const started = Date.now();
    const fifoFile = await api(`/api/v1/workspaces/${id}/file?path=fifo`);
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(fifoFile.status).toBe(400);
    expectSanitized(await fifoFile.text());

    const okFile = await api(`/api/v1/workspaces/${id}/file?path=README.md`);
    expect(okFile.status).toBe(200);

    const outsidePlanResponse = await api(`/api/v1/workspaces/${id}/plan`);
    expect(outsidePlanResponse.status).toBe(403);
    const outsideText = await outsidePlanResponse.text();
    expect(JSON.parse(outsideText)).toMatchObject({ error: { code: 'SANDBOX_VIOLATION' } });
    expectSanitized(outsideText, [outsidePlan]);

    await fs.unlink(path.join(localPath, 'PLAN.md'));
    await fs.writeFile(path.join(localPath, 'PLAN.md'), '# PLAN\n\n- [ ] **T-ONE Inside**\n');
    const okPlan = await api(`/api/v1/workspaces/${id}/plan`);
    expect(okPlan.status).toBe(200);
    expect(await okPlan.json()).toMatchObject({ has_plan_md: true });

    const displaced = path.join(tempRoot, 'routes-demo-displaced');
    await fs.rename(localPath, displaced);
    const missingCheckoutPlan = await api(`/api/v1/workspaces/${id}/plan`);
    expect(missingCheckoutPlan.status).toBe(200);
    expect(await missingCheckoutPlan.json()).toMatchObject({ has_plan_md: false });

    const sibling = path.join(config.workspacesDir, 'sibling-route-root');
    await fs.mkdir(path.join(sibling, '.git'), { recursive: true });
    await fs.writeFile(path.join(sibling, 'README.md'), '# sibling\n');
    await fs.symlink(sibling, localPath);
    try {
      for (const endpoint of [
        `/api/v1/workspaces/${id}/files`,
        `/api/v1/workspaces/${id}/file?path=README.md`,
        `/api/v1/workspaces/${id}/plan`,
        `/api/v1/workspaces/${id}/diff`,
      ]) {
        const response = await api(endpoint);
        expect(response.status, endpoint).toBe(403);
        const text = await response.text();
        expect(JSON.parse(text), endpoint).toMatchObject({
          error: { code: 'SANDBOX_VIOLATION' },
        });
        expectSanitized(text, [sibling]);
      }
    } finally {
      await fs.unlink(localPath).catch(() => undefined);
      await fs.rm(sibling, { recursive: true, force: true }).catch(() => undefined);
      await fs.rm(displaced, { recursive: true, force: true }).catch(() => undefined);
      await fs.rm(outsidePlan, { force: true }).catch(() => undefined);
    }
  });
});

describe('AUD-05 workspace root binding for revert and purge', () => {
  async function createDemo(): Promise<{ id: string; localPath: string }> {
    const response = await createWorkspace('aud05-demo', 'ghp_synthetic_aud05_token');
    expect(response.status).toBe(201);
    const payload = (await response.json()) as { id: string };
    return { id: payload.id, localPath: path.join(config.workspacesDir, 'aud05-demo') };
  }

  function expectSanitized(text: string, extra: string[] = []): void {
    expect(text).not.toContain(config.workspacesDir);
    expect(text).not.toContain(tempRoot);
    for (const value of extra) expect(text).not.toContain(value);
    expect(text).not.toMatch(/ENOENT|EACCES|ENOTDIR/);
  }

  it('refuses revert and purge when the workspace root is a symlink', async () => {
    const { id, localPath } = await createDemo();
    const sibling = path.join(config.workspacesDir, 'aud05-sibling');
    await fs.mkdir(path.join(sibling, '.git'), { recursive: true });
    await fs.writeFile(path.join(sibling, 'keep.txt'), 'sibling-secret\n');
    await fs.rm(localPath, { recursive: true, force: true });
    await fs.symlink(sibling, localPath);

    try {
      const revert = await api(`/api/v1/workspaces/${id}/revert`, {
        method: 'POST',
        body: JSON.stringify({ snapshot_id: 'any-snapshot' }),
      });
      expect(revert.status).toBe(403);
      const revertText = await revert.text();
      expect(JSON.parse(revertText)).toMatchObject({ error: { code: 'SANDBOX_VIOLATION' } });
      expectSanitized(revertText, [sibling]);

      const purge = await api(`/api/v1/workspaces/${id}?purge_files=true`, { method: 'DELETE' });
      expect(purge.status).toBe(403);
      const purgeText = await purge.text();
      expect(JSON.parse(purgeText)).toMatchObject({ error: { code: 'SANDBOX_VIOLATION' } });
      expectSanitized(purgeText, [sibling]);
      expect(await fs.readFile(path.join(sibling, 'keep.txt'), 'utf8')).toBe('sibling-secret\n');

      const row = getDb().prepare('SELECT deleted_at FROM workspaces WHERE id = ?').get(id) as
        { deleted_at: string | null } | undefined;
      expect(row?.deleted_at).toBeNull();
    } finally {
      await fs.unlink(localPath).catch(() => undefined);
      await fs.rm(sibling, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  it('refuses revert and purge when local_path contradicts the stored slug', async () => {
    const { id, localPath } = await createDemo();
    const sibling = path.join(config.workspacesDir, 'aud05-contradictory');
    await fs.mkdir(path.join(sibling, '.git'), { recursive: true });
    await fs.writeFile(path.join(sibling, 'keep.txt'), 'contradictory-secret\n');
    try {
      getDb().prepare('UPDATE workspaces SET local_path = ? WHERE id = ?').run(sibling, id);

      const revert = await api(`/api/v1/workspaces/${id}/revert`, {
        method: 'POST',
        body: JSON.stringify({ snapshot_id: 'any-snapshot' }),
      });
      expect(revert.status).toBe(403);
      expect(JSON.parse(await revert.text())).toMatchObject({
        error: { code: 'SANDBOX_VIOLATION' },
      });

      const purge = await api(`/api/v1/workspaces/${id}?purge_files=true`, { method: 'DELETE' });
      expect(purge.status).toBe(403);
      expect(JSON.parse(await purge.text())).toMatchObject({
        error: { code: 'SANDBOX_VIOLATION' },
      });
      expect(await fs.readFile(path.join(sibling, 'keep.txt'), 'utf8')).toBe(
        'contradictory-secret\n',
      );
    } finally {
      getDb().prepare('UPDATE workspaces SET local_path = ? WHERE id = ?').run(localPath, id);
      await fs.rm(sibling, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  it('keeps purge idempotent when the workspace directory is genuinely missing', async () => {
    const { id, localPath } = await createDemo();
    await fs.rm(localPath, { recursive: true, force: true });

    const purge = await api(`/api/v1/workspaces/${id}?purge_files=true`, { method: 'DELETE' });
    expect(purge.status).toBe(200);
    await expect(purge.json()).resolves.toMatchObject({
      deleted: true,
      id,
      files_purged: false,
    });
  });

  it('returns 404 for revert when the workspace checkout is missing', async () => {
    const { id, localPath } = await createDemo();
    await fs.rm(localPath, { recursive: true, force: true });

    const revert = await api(`/api/v1/workspaces/${id}/revert`, {
      method: 'POST',
      body: JSON.stringify({ snapshot_id: 'any-snapshot' }),
    });
    expect(revert.status).toBe(404);
    expectSanitized(await revert.text());
  });
});
