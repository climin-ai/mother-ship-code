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

  it('maps uniqueness failures to a clean conflict and removes the owned checkout', async () => {
    const rawSentinel = 'UNIQUE constraint failed: workspaces.slug RAW-UNIQUE-SENTINEL';
    mocks.insertFailure = () => {
      throw Object.assign(new Error(rawSentinel), { code: 'SQLITE_CONSTRAINT_UNIQUE' });
    };

    const response = await createWorkspace();
    expect(response.status).toBe(409);
    const text = await response.text();
    expect(text).not.toContain('RAW-UNIQUE-SENTINEL');
    expect(text).not.toContain(rawSentinel);
    expect(text).not.toContain('ghp_synthetic_route_token');
    expect(fsSync.existsSync(path.join(config.workspacesDir, 'routes-demo'))).toBe(false);
    expect(stagingEntries()).toEqual([]);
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

  it('preserves soft-delete slug reservation', async () => {
    const created = await createWorkspace();
    expect(created.status).toBe(201);
    const localPath = path.join(config.workspacesDir, 'routes-demo');
    await fs.rm(localPath, { recursive: true, force: true });
    getDb()
      .prepare('UPDATE workspaces SET deleted_at = ? WHERE slug = ?')
      .run(new Date().toISOString(), 'routes-demo');

    const again = await createWorkspace();
    expect(again.status).toBe(409);
    expect(fsSync.existsSync(localPath)).toBe(false);
    expect(stagingEntries()).toEqual([]);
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
