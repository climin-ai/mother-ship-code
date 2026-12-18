import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { config } from '../../config.js';
import { MIGRATION_IDS, runMigrations, seedDatabase } from '../migrations.js';

/**
 * R2: Fireworks Nexus defaults to `auto`. Existing rows that still point at the
 * old default move once; explicit catalog choices and other providers stay.
 */
describe('012_default_fireworks_nexus_auto', () => {
  it('is registered in migration order', () => {
    expect(MIGRATION_IDS).toContain('012_default_fireworks_nexus_auto');
  });

  it('updates old Fireworks defaults and sessions idempotently, leaving custom choices untouched', () => {
    const db = new Database(':memory:');
    runMigrations(db);

    const insertProvider = db.prepare(
      `INSERT INTO providers (id, name, slug, base_url, default_model, is_default)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    insertProvider.run(
      'prov_fireworks',
      'Fireworks Nexus',
      'fireworks',
      'https://api.fireworks.ai/inference/v1',
      'accounts/fireworks/models/deepseek-v3p1',
      1,
    );
    insertProvider.run(
      'prov_climin',
      'Climin AI Gateway',
      'climin',
      'https://api.climin.ai/v1',
      'climin/auto-fast',
      0,
    );
    insertProvider.run(
      'prov_custom',
      'Custom OpenAI API',
      'custom',
      'https://api.openai.com/v1',
      'accounts/fireworks/models/deepseek-v3p1',
      0,
    );

    db.prepare(
      `INSERT INTO workspaces (id, name, slug, repo_url, default_branch, local_path, default_permission_mode, has_plan_md)
       VALUES ('ws-1', 'demo', 'demo', 'https://github.com/fixture/demo', 'main', '/workspaces/demo', 'workspace_jail', 0)`,
    ).run();

    const insertSession = db.prepare(
      `INSERT INTO sessions (id, workspace_id, provider_id, title, model_id, mode, reasoning_effort, permission_mode)
       VALUES (?, 'ws-1', ?, 'test', ?, 'build', 'max', 'workspace_jail')`,
    );
    insertSession.run('sess-old', 'prov_fireworks', 'accounts/fireworks/models/deepseek-v3p1');
    insertSession.run(
      'sess-explicit',
      'prov_fireworks',
      'accounts/fireworks/models/kimi-k2-instruct',
    );
    insertSession.run(
      'sess-custom-provider',
      'prov_custom',
      'accounts/fireworks/models/deepseek-v3p1',
    );
    insertSession.run('sess-climin', 'prov_climin', 'climin/auto-fast');

    runMigrations(db);

    const providerModel = (id: string): string =>
      (
        db.prepare('SELECT default_model FROM providers WHERE id = ?').get(id) as {
          default_model: string;
        }
      ).default_model;
    const sessionModel = (id: string): string =>
      (db.prepare('SELECT model_id FROM sessions WHERE id = ?').get(id) as { model_id: string })
        .model_id;

    expect(providerModel('prov_fireworks')).toBe('auto');
    expect(providerModel('prov_custom')).toBe('accounts/fireworks/models/deepseek-v3p1');
    expect(sessionModel('sess-old')).toBe('auto');
    expect(sessionModel('sess-explicit')).toBe('accounts/fireworks/models/kimi-k2-instruct');
    expect(sessionModel('sess-custom-provider')).toBe('accounts/fireworks/models/deepseek-v3p1');
    expect(sessionModel('sess-climin')).toBe('climin/auto-fast');

    // A second boot must not touch already-updated rows.
    db.prepare(
      "UPDATE providers SET updated_at = '2020-01-01T00:00:00.000Z' WHERE id = 'prov_fireworks'",
    ).run();
    db.prepare(
      "UPDATE sessions SET updated_at = '2020-01-01T00:00:00.000Z' WHERE id = 'sess-old'",
    ).run();
    runMigrations(db);

    expect(providerModel('prov_fireworks')).toBe('auto');
    expect(sessionModel('sess-old')).toBe('auto');
    const providerUpdatedAt = (
      db.prepare("SELECT updated_at FROM providers WHERE id = 'prov_fireworks'").get() as {
        updated_at: string;
      }
    ).updated_at;
    const sessionUpdatedAt = (
      db.prepare("SELECT updated_at FROM sessions WHERE id = 'sess-old'").get() as {
        updated_at: string;
      }
    ).updated_at;
    expect(providerUpdatedAt).toBe('2020-01-01T00:00:00.000Z');
    expect(sessionUpdatedAt).toBe('2020-01-01T00:00:00.000Z');

    db.close();
  });
});

describe('013_dual_mode_chat_sessions', () => {
  it('is registered in migration order', () => {
    expect(MIGRATION_IDS).toContain('013_dual_mode_chat_sessions');
  });

  it('rebuilds sessions and attachments for chat mode and preserves existing rows idempotently', () => {
    const db = new Database(':memory:');
    runMigrations(db);

    const sessionColumns = db.prepare('PRAGMA table_info(sessions)').all() as Array<{
      name: string;
      notnull: number;
    }>;
    const attachmentColumns = db.prepare('PRAGMA table_info(attachments)').all() as Array<{
      name: string;
      notnull: number;
    }>;

    expect(sessionColumns.find((column) => column.name === 'kind')).toBeDefined();
    expect(sessionColumns.find((column) => column.name === 'workspace_id')?.notnull).toBe(0);
    expect(attachmentColumns.find((column) => column.name === 'workspace_id')?.notnull).toBe(0);

    db.prepare(
      `INSERT INTO workspaces (id, name, slug, repo_url, default_branch, local_path, default_permission_mode, has_plan_md)
       VALUES ('ws-13', 'demo', 'demo', 'https://github.com/fixture/demo', 'main', '/workspaces/demo', 'workspace_jail', 0)`,
    ).run();
    db.prepare(
      `INSERT INTO sessions (id, workspace_id, provider_id, title, model_id, kind, mode, reasoning_effort, permission_mode)
       VALUES ('sess-code-13', 'ws-13', NULL, 'Code session', 'auto', 'code', 'build', 'max', 'workspace_jail')`,
    ).run();
    db.prepare(
      `INSERT INTO attachments (id, session_id, workspace_id, original_name, media_type, size_bytes, kind, storage_key, status)
       VALUES ('att-code-13', 'sess-code-13', 'ws-13', 'notes.md', 'text/markdown', 5, 'text', 'sess-code-13/att-code-13', 'ready')`,
    ).run();

    expect(() => {
      runMigrations(db);
      runMigrations(db);
    }).not.toThrow();

    expect(
      db.prepare("SELECT kind, workspace_id FROM sessions WHERE id = 'sess-code-13'").get(),
    ).toEqual({ kind: 'code', workspace_id: 'ws-13' });
    expect(
      db.prepare("SELECT workspace_id FROM attachments WHERE id = 'att-code-13'").get(),
    ).toEqual({ workspace_id: 'ws-13' });

    db.prepare(
      `INSERT INTO sessions (id, workspace_id, provider_id, title, model_id, kind, mode, reasoning_effort, permission_mode)
       VALUES ('sess-chat-13', NULL, NULL, 'New chat', 'auto', 'chat', 'chat', 'max', 'read_only')`,
    ).run();
    db.prepare(
      `INSERT INTO attachments (id, session_id, workspace_id, original_name, media_type, size_bytes, kind, storage_key, status)
       VALUES ('att-chat-13', 'sess-chat-13', NULL, 'notes.md', 'text/markdown', 5, 'text', 'sess-chat-13/att-chat-13', 'ready')`,
    ).run();

    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    db.close();
  });
});

interface IndexListRow {
  name?: string;
  unique?: number;
  origin?: string;
  partial?: number;
}

interface IndexInfoRow {
  name?: string;
}

function workspaceIndexes(db: Database.Database): IndexListRow[] {
  return db.prepare('PRAGMA index_list(workspaces)').all() as IndexListRow[];
}

function indexColumns(db: Database.Database, name: string): string[] {
  return (db.prepare(`PRAGMA index_info("${name}")`).all() as IndexInfoRow[]).map(
    (row) => row.name ?? '',
  );
}

function downgradeWorkspacesToLegacyUnique(db: Database.Database): void {
  db.pragma('foreign_keys = OFF');
  try {
    db.exec(`
      CREATE TABLE workspaces_legacy (
        id                       TEXT PRIMARY KEY,
        name                     TEXT NOT NULL,
        slug                     TEXT NOT NULL UNIQUE,
        repo_url                 TEXT NOT NULL,
        default_branch           TEXT NOT NULL DEFAULT 'main',
        local_path               TEXT NOT NULL UNIQUE,
        github_pat_encrypted     TEXT DEFAULT NULL,
        default_permission_mode  TEXT NOT NULL DEFAULT 'workspace_jail'
                                   CHECK (default_permission_mode IN ('workspace_jail', 'read_only', 'extended_path', 'full_ssd')),
        has_plan_md              INTEGER NOT NULL DEFAULT 0 CHECK (has_plan_md IN (0, 1)),
        created_at               TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        updated_at               TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        deleted_at               TEXT DEFAULT NULL
      );

      INSERT INTO workspaces_legacy
        (id, name, slug, repo_url, default_branch, local_path, github_pat_encrypted,
         default_permission_mode, has_plan_md, created_at, updated_at, deleted_at)
      SELECT
        id, name, slug, repo_url, default_branch, local_path, github_pat_encrypted,
        default_permission_mode, has_plan_md, created_at, updated_at, deleted_at
      FROM workspaces;

      DROP TABLE workspaces;
      ALTER TABLE workspaces_legacy RENAME TO workspaces;
      CREATE INDEX idx_workspaces_active ON workspaces(deleted_at, updated_at DESC);
    `);
  } finally {
    db.pragma('foreign_keys = ON');
  }
}

describe('014_workspaces_partial_unique_active', () => {
  it('is registered in migration order', () => {
    expect(MIGRATION_IDS).toContain('014_workspaces_partial_unique_active');
  });

  it('creates partial unique indexes on a fresh database with no inline unique constraints', () => {
    const db = new Database(':memory:');
    runMigrations(db);

    const indexes = workspaceIndexes(db);
    expect(indexes.some((index) => index.origin === 'u')).toBe(false);
    expect(indexes.some((index) => index.origin === 'pk')).toBe(true);

    for (const [name, column] of [
      ['idx_workspaces_active_slug', 'slug'],
      ['idx_workspaces_active_path', 'local_path'],
    ] as const) {
      const index = indexes.find((entry) => entry.name === name);
      expect(index, name).toMatchObject({ unique: 1, partial: 1, origin: 'c' });
      expect(indexColumns(db, name)).toEqual([column]);
      const definition = db
        .prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?")
        .get(name) as { sql?: string } | undefined;
      expect(definition?.sql).toMatch(/where\s+deleted_at\s+is\s+null/i);
    }

    db.prepare(
      `INSERT INTO workspaces (id, name, slug, repo_url, local_path, deleted_at)
       VALUES ('ws-old', 'demo', 'demo', 'https://github.com/fixture/demo', '/workspaces/demo', '2026-01-01T00:00:00.000Z')`,
    ).run();
    expect(() => {
      db.prepare(
        `INSERT INTO workspaces (id, name, slug, repo_url, local_path)
         VALUES ('ws-new', 'demo', 'demo', 'https://github.com/fixture/demo', '/workspaces/demo')`,
      ).run();
    }).not.toThrow();
    expect(() => {
      db.prepare(
        `INSERT INTO workspaces (id, name, slug, repo_url, local_path)
         VALUES ('ws-duplicate', 'demo', 'demo', 'https://github.com/fixture/demo', '/workspaces/demo')`,
      ).run();
    }).toThrow(/UNIQUE constraint failed: workspaces\.(slug|local_path)/);

    db.close();
  });

  it('rebuilds a legacy inline-UNIQUE schema, preserves history/children, and is idempotent', () => {
    const db = new Database(':memory:');
    runMigrations(db);

    db.prepare(
      `INSERT INTO workspaces (id, name, slug, repo_url, local_path, has_plan_md)
       VALUES ('ws-active', 'active', 'active', 'https://github.com/fixture/active', '/workspaces/active', 1)`,
    ).run();
    db.prepare(
      `INSERT INTO workspaces (id, name, slug, repo_url, local_path, deleted_at)
       VALUES ('ws-deleted', 'reclone', 'reclone', 'https://github.com/fixture/reclone', '/workspaces/reclone', '2026-01-01T00:00:00.000Z')`,
    ).run();
    db.prepare(
      `INSERT INTO sessions (id, workspace_id, title, model_id, kind, mode, reasoning_effort)
       VALUES ('sess-active', 'ws-active', 'active session', 'auto', 'code', 'build', 'max')`,
    ).run();
    db.prepare(
      `INSERT INTO sessions (id, workspace_id, title, model_id, kind, mode, reasoning_effort, deleted_at)
       VALUES ('sess-deleted', 'ws-deleted', 'old session', 'auto', 'code', 'build', 'max', '2026-01-01T00:00:00.000Z')`,
    ).run();
    db.prepare(
      `INSERT INTO runs (id, session_id, model_id, status, output_tokens)
       VALUES ('run-old', 'sess-deleted', 'auto', 'completed', 42)`,
    ).run();
    db.prepare(
      `INSERT INTO pull_requests (id, workspace_id, session_id, branch_name, commit_sha, pr_number, pr_url, title)
       VALUES ('pr-old', 'ws-deleted', 'sess-deleted', 'feat/old', 'abc123', 7, 'https://github.com/fixture/reclone/pull/7', 'old PR')`,
    ).run();
    db.prepare(
      `INSERT INTO attachments (id, session_id, workspace_id, original_name, media_type, size_bytes, kind, storage_key, status)
       VALUES ('att-old', 'sess-deleted', 'ws-deleted', 'notes.md', 'text/markdown', 5, 'text', 'sess-deleted/att-old', 'ready')`,
    ).run();

    downgradeWorkspacesToLegacyUnique(db);
    const legacyIndexes = workspaceIndexes(db);
    expect(legacyIndexes.filter((index) => index.origin === 'u').length).toBeGreaterThanOrEqual(2);
    expect(legacyIndexes.some((index) => index.name === 'idx_workspaces_active_slug')).toBe(false);

    runMigrations(db);

    expect(db.prepare('SELECT COUNT(*) AS n FROM workspaces').get()).toEqual({ n: 2 });
    expect(
      db.prepare("SELECT id, deleted_at FROM workspaces WHERE id = 'ws-deleted'").get(),
    ).toEqual({ id: 'ws-deleted', deleted_at: '2026-01-01T00:00:00.000Z' });
    expect(db.prepare("SELECT workspace_id FROM sessions WHERE id = 'sess-deleted'").get()).toEqual(
      { workspace_id: 'ws-deleted' },
    );
    expect(db.prepare("SELECT session_id FROM runs WHERE id = 'run-old'").get()).toEqual({
      session_id: 'sess-deleted',
    });
    expect(db.prepare("SELECT workspace_id FROM pull_requests WHERE id = 'pr-old'").get()).toEqual({
      workspace_id: 'ws-deleted',
    });
    expect(db.prepare("SELECT workspace_id FROM attachments WHERE id = 'att-old'").get()).toEqual({
      workspace_id: 'ws-deleted',
    });
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);

    const migratedIndexes = workspaceIndexes(db);
    expect(migratedIndexes.some((index) => index.origin === 'u')).toBe(false);
    expect(
      migratedIndexes.find((index) => index.name === 'idx_workspaces_active_slug'),
    ).toMatchObject({ unique: 1, partial: 1, origin: 'c' });
    expect(
      migratedIndexes.find((index) => index.name === 'idx_workspaces_active_path'),
    ).toMatchObject({ unique: 1, partial: 1, origin: 'c' });

    // Re-cloning the same slug/path is allowed once the old row is soft-deleted.
    db.prepare(
      `INSERT INTO workspaces (id, name, slug, repo_url, local_path)
       VALUES ('ws-recloned', 'reclone', 'reclone', 'https://github.com/fixture/reclone', '/workspaces/reclone')`,
    ).run();
    expect(() => {
      db.prepare(
        `INSERT INTO workspaces (id, name, slug, repo_url, local_path)
         VALUES ('ws-duplicate-slug', 'reclone', 'reclone', 'https://github.com/fixture/reclone', '/workspaces/other')`,
      ).run();
    }).toThrow(/UNIQUE constraint failed: workspaces\.slug/);
    expect(() => {
      db.prepare(
        `INSERT INTO workspaces (id, name, slug, repo_url, local_path)
         VALUES ('ws-duplicate-path', 'other', 'other', 'https://github.com/fixture/other', '/workspaces/reclone')`,
      ).run();
    }).toThrow(/UNIQUE constraint failed: workspaces\.local_path/);

    const snapshot = {
      workspaces: db.prepare('SELECT * FROM workspaces ORDER BY id').all(),
      sessions: db.prepare('SELECT * FROM sessions ORDER BY id').all(),
      pullRequests: db.prepare('SELECT * FROM pull_requests ORDER BY id').all(),
      attachments: db.prepare('SELECT * FROM attachments ORDER BY id').all(),
      indexes: workspaceIndexes(db)
        .map((index) => index.name)
        .sort(),
    };
    expect(() => {
      runMigrations(db);
      runMigrations(db);
    }).not.toThrow();
    expect(db.prepare('SELECT * FROM workspaces ORDER BY id').all()).toEqual(snapshot.workspaces);
    expect(db.prepare('SELECT * FROM sessions ORDER BY id').all()).toEqual(snapshot.sessions);
    expect(db.prepare('SELECT * FROM pull_requests ORDER BY id').all()).toEqual(
      snapshot.pullRequests,
    );
    expect(db.prepare('SELECT * FROM attachments ORDER BY id').all()).toEqual(snapshot.attachments);
    expect(
      workspaceIndexes(db)
        .map((index) => index.name)
        .sort(),
    ).toEqual(snapshot.indexes);
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    db.close();
  });
});

describe('seedDatabase workspace history safety', () => {
  it('does not resurrect a soft-deleted ws_mothership demo workspace on reboot', async () => {
    const originalWorkspacesDir = config.workspacesDir;
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mothership-seed-'));
    config.workspacesDir = tempDir;
    const db = new Database(':memory:');
    try {
      await fs.mkdir(path.join(tempDir, 'mother-ship-code', '.git'), { recursive: true });
      runMigrations(db);
      seedDatabase(db);
      expect(
        db.prepare("SELECT id, deleted_at FROM workspaces WHERE id = 'ws_mothership'").get(),
      ).toEqual({ id: 'ws_mothership', deleted_at: null });
      const deletedAt = '2026-01-01T00:00:00.000Z';
      db.prepare("UPDATE workspaces SET deleted_at = ? WHERE id = 'ws_mothership'").run(deletedAt);
      db.prepare("UPDATE sessions SET deleted_at = ? WHERE workspace_id = 'ws_mothership'").run(
        deletedAt,
      );
      const sessionCount = db.prepare('SELECT COUNT(*) AS n FROM sessions').get();

      seedDatabase(db);

      expect(
        db.prepare("SELECT id, deleted_at FROM workspaces WHERE slug = 'mother-ship-code'").all(),
      ).toEqual([{ id: 'ws_mothership', deleted_at: deletedAt }]);
      expect(db.prepare('SELECT COUNT(*) AS n FROM sessions').get()).toEqual(sessionCount);
    } finally {
      db.close();
      config.workspacesDir = originalWorkspacesDir;
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });
});

function downgradeToolCallsToLegacy(db: Database.Database): void {
  db.pragma('foreign_keys = OFF');
  try {
    db.exec(`
      CREATE TABLE tool_calls_legacy (
        id              TEXT PRIMARY KEY,
        run_id          TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        tool_name       TEXT NOT NULL
                          CHECK (tool_name IN ('list_files', 'read_file', 'write_file', 'search_code', 'run_command', 'git_diff')),
        args_json       TEXT NOT NULL,
        status          TEXT NOT NULL DEFAULT 'running'
                          CHECK (status IN ('running', 'success', 'error', 'blocked')),
        exit_code       INTEGER DEFAULT NULL,
        output_preview  TEXT DEFAULT NULL,
        duration_ms     INTEGER NOT NULL DEFAULT 0 CHECK (duration_ms >= 0),
        created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );

      INSERT INTO tool_calls_legacy
        (id, run_id, tool_name, args_json, status, exit_code, output_preview,
         duration_ms, created_at, updated_at)
      SELECT
        id, run_id, tool_name, args_json, status, exit_code, output_preview,
        duration_ms, created_at, updated_at
      FROM tool_calls;

      DROP TABLE tool_calls;
      ALTER TABLE tool_calls_legacy RENAME TO tool_calls;
      CREATE INDEX idx_tool_calls_run_created ON tool_calls(run_id, created_at ASC);
    `);
  } finally {
    db.pragma('foreign_keys = ON');
  }
}

describe('014_add_web_fetch_tool', () => {
  it('is registered in migration order', () => {
    expect(MIGRATION_IDS).toContain('014_add_web_fetch_tool');
  });

  it('allows web_fetch on a fresh database and is idempotent', () => {
    const db = new Database(':memory:');
    runMigrations(db);

    const ddl = (
      db
        .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'tool_calls'")
        .get() as { sql: string }
    ).sql;
    expect(ddl).toContain("'web_fetch'");

    db.prepare(
      `INSERT INTO workspaces (id, name, slug, repo_url, default_branch, local_path)
       VALUES ('ws-g10', 'demo', 'demo-g10', 'https://github.com/fixture/demo', 'main', '/workspaces/demo-g10')`,
    ).run();
    db.prepare(
      `INSERT INTO sessions (id, workspace_id, title, model_id, kind, mode, reasoning_effort)
       VALUES ('sess-g10', 'ws-g10', 'g10', 'auto', 'chat', 'chat', 'max')`,
    ).run();
    db.prepare(
      `INSERT INTO runs (id, session_id, model_id, status)
       VALUES ('run-g10', 'sess-g10', 'auto', 'completed')`,
    ).run();
    db.prepare(
      `INSERT INTO tool_calls (id, run_id, tool_name, args_json, status)
       VALUES ('tc-web', 'run-g10', 'web_fetch', '{"url":"https://example.com"}', 'success')`,
    ).run();

    expect(() => {
      runMigrations(db);
      runMigrations(db);
    }).not.toThrow();
    expect(
      db.prepare("SELECT tool_name, status FROM tool_calls WHERE id = 'tc-web'").get(),
    ).toEqual({ tool_name: 'web_fetch', status: 'success' });
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    db.close();
  });

  it('rebuilds a legacy tool_calls table, preserves rows and accepts web_fetch', () => {
    const db = new Database(':memory:');
    runMigrations(db);

    db.prepare(
      `INSERT INTO workspaces (id, name, slug, repo_url, default_branch, local_path)
       VALUES ('ws-legacy-g10', 'demo', 'demo-legacy-g10', 'https://github.com/fixture/demo', 'main', '/workspaces/demo-legacy-g10')`,
    ).run();
    db.prepare(
      `INSERT INTO sessions (id, workspace_id, title, model_id, kind, mode, reasoning_effort)
       VALUES ('sess-legacy-g10', 'ws-legacy-g10', 'legacy', 'auto', 'code', 'build', 'max')`,
    ).run();
    db.prepare(
      `INSERT INTO runs (id, session_id, model_id, status)
       VALUES ('run-legacy-g10', 'sess-legacy-g10', 'auto', 'completed')`,
    ).run();
    db.prepare(
      `INSERT INTO tool_calls (id, run_id, tool_name, args_json, status, exit_code, output_preview, duration_ms)
       VALUES ('tc-list', 'run-legacy-g10', 'list_files', '{}', 'success', NULL, 'a.ts', 12)`,
    ).run();
    db.prepare(
      `INSERT INTO tool_calls (id, run_id, tool_name, args_json, status, exit_code, output_preview, duration_ms)
       VALUES ('tc-shell', 'run-legacy-g10', 'run_command', '{"command":"echo hi"}', 'success', 0, 'hi', 34)`,
    ).run();

    downgradeToolCallsToLegacy(db);
    const legacyDdl = (
      db
        .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'tool_calls'")
        .get() as { sql: string }
    ).sql;
    expect(legacyDdl).not.toContain("'web_fetch'");
    expect(() => {
      db.prepare(
        `INSERT INTO tool_calls (id, run_id, tool_name, args_json, status)
         VALUES ('tc-before', 'run-legacy-g10', 'web_fetch', '{"url":"https://example.com"}', 'success')`,
      ).run();
    }).toThrow(/CHECK constraint failed/);

    runMigrations(db);

    expect(db.prepare('SELECT * FROM tool_calls ORDER BY id').all()).toEqual([
      {
        id: 'tc-list',
        run_id: 'run-legacy-g10',
        tool_name: 'list_files',
        args_json: '{}',
        status: 'success',
        exit_code: null,
        output_preview: 'a.ts',
        duration_ms: 12,
        created_at: expect.any(String),
        updated_at: expect.any(String),
      },
      {
        id: 'tc-shell',
        run_id: 'run-legacy-g10',
        tool_name: 'run_command',
        args_json: '{"command":"echo hi"}',
        status: 'success',
        exit_code: 0,
        output_preview: 'hi',
        duration_ms: 34,
        created_at: expect.any(String),
        updated_at: expect.any(String),
      },
    ]);

    const migratedDdl = (
      db
        .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'tool_calls'")
        .get() as { sql: string }
    ).sql;
    expect(migratedDdl).toContain("'web_fetch'");
    expect(
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_tool_calls_run_created'",
        )
        .get(),
    ).toEqual({ name: 'idx_tool_calls_run_created' });

    db.prepare(
      `INSERT INTO tool_calls (id, run_id, tool_name, args_json, status, output_preview)
       VALUES ('tc-web', 'run-legacy-g10', 'web_fetch', '{"url":"https://example.com"}', 'success', 'fetched')`,
    ).run();
    expect(
      db.prepare("SELECT tool_name, output_preview FROM tool_calls WHERE id = 'tc-web'").get(),
    ).toEqual({ tool_name: 'web_fetch', output_preview: 'fetched' });

    const snapshot = {
      rows: db.prepare('SELECT * FROM tool_calls ORDER BY id').all(),
      ddl: migratedDdl,
    };
    expect(() => {
      runMigrations(db);
      runMigrations(db);
    }).not.toThrow();
    expect(db.prepare('SELECT * FROM tool_calls ORDER BY id').all()).toEqual(snapshot.rows);
    expect(
      (
        db
          .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'tool_calls'")
          .get() as { sql: string }
      ).sql,
    ).toBe(snapshot.ddl);
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    db.close();
  });
});
