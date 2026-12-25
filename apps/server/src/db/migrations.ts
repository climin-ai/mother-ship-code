import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import type { Db } from './client.js';

/**
 * Idempotent startup migrations, applied in foreign-key dependency order
 * (docs/DATABASE.md §7). Every statement is `IF NOT EXISTS`, so booting an
 * existing database is a no-op and no migration ledger table is needed.
 */
const MIGRATIONS: readonly { id: string; sql: string }[] = [
  {
    id: '001_create_providers',
    sql: `
      CREATE TABLE IF NOT EXISTS providers (
        id                 TEXT PRIMARY KEY,
        name               TEXT NOT NULL UNIQUE,
        slug               TEXT NOT NULL UNIQUE,
        base_url           TEXT NOT NULL,
        api_key_encrypted  TEXT DEFAULT NULL,
        default_model      TEXT NOT NULL,
        is_default         INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
        created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        updated_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        deleted_at         TEXT DEFAULT NULL
      );
    `,
  },
  {
    id: '002_create_workspaces',
    sql: `
      CREATE TABLE IF NOT EXISTS workspaces (
        id                       TEXT PRIMARY KEY,
        name                     TEXT NOT NULL,
        slug                     TEXT NOT NULL,
        repo_url                 TEXT NOT NULL,
        default_branch           TEXT NOT NULL DEFAULT 'main',
        local_path               TEXT NOT NULL,
        github_pat_encrypted     TEXT DEFAULT NULL,
        default_permission_mode  TEXT NOT NULL DEFAULT 'workspace_jail'
                                   CHECK (default_permission_mode IN ('workspace_jail', 'read_only', 'extended_path', 'full_ssd')),
        has_plan_md              INTEGER NOT NULL DEFAULT 0 CHECK (has_plan_md IN (0, 1)),
        created_at               TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        updated_at               TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        deleted_at               TEXT DEFAULT NULL
      );
    `,
  },
  {
    id: '003_create_sessions',
    sql: `
      CREATE TABLE IF NOT EXISTS sessions (
        id                TEXT PRIMARY KEY,
        workspace_id      TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        provider_id       TEXT REFERENCES providers(id) ON DELETE SET NULL,
        title             TEXT NOT NULL DEFAULT 'New session',
        model_id          TEXT NOT NULL,
        mode              TEXT NOT NULL DEFAULT 'build' CHECK (mode IN ('build', 'plan', 'next', 'ask')),
        reasoning_effort  TEXT NOT NULL DEFAULT 'max'
                            CHECK (reasoning_effort IN ('default', 'minimal', 'low', 'medium', 'high', 'max')),
        permission_mode   TEXT NOT NULL DEFAULT 'workspace_jail'
                            CHECK (permission_mode IN ('workspace_jail', 'read_only', 'extended_path', 'full_ssd')),
        total_tokens      INTEGER NOT NULL DEFAULT 0 CHECK (total_tokens >= 0),
        total_cost_usd    REAL NOT NULL DEFAULT 0.0 CHECK (total_cost_usd >= 0.0),
        last_activity_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        updated_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        deleted_at        TEXT DEFAULT NULL
      );
    `,
  },
  {
    id: '004_create_messages',
    sql: `
      CREATE TABLE IF NOT EXISTS messages (
        id          TEXT PRIMARY KEY,
        session_id  TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        role        TEXT NOT NULL CHECK (role IN ('system', 'user', 'assistant')),
        content     TEXT NOT NULL,
        parts_json  TEXT DEFAULT NULL,
        created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );
    `,
  },
  {
    id: '005_create_runs',
    sql: `
      CREATE TABLE IF NOT EXISTS runs (
        id                 TEXT PRIMARY KEY,
        session_id         TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        provider_id        TEXT REFERENCES providers(id) ON DELETE SET NULL,
        model_id           TEXT NOT NULL,
        status             TEXT NOT NULL DEFAULT 'running'
                             CHECK (status IN ('running', 'completed', 'aborted', 'failed')),
        input_tokens       INTEGER NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
        output_tokens      INTEGER NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
        cache_read_tokens  INTEGER NOT NULL DEFAULT 0 CHECK (cache_read_tokens >= 0),
        context_tokens     INTEGER DEFAULT NULL CHECK (context_tokens >= 0),
        context_limit      INTEGER DEFAULT NULL CHECK (context_limit > 0),
        tokens_per_sec     REAL NOT NULL DEFAULT 0.0 CHECK (tokens_per_sec >= 0.0),
        cost_usd           REAL NOT NULL DEFAULT 0.0 CHECK (cost_usd >= 0.0),
        duration_ms        INTEGER NOT NULL DEFAULT 0 CHECK (duration_ms >= 0),
        error_code         TEXT DEFAULT NULL,
        created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        updated_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );
    `,
  },
  {
    id: '006_create_tool_calls',
    sql: `
      CREATE TABLE IF NOT EXISTS tool_calls (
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
    `,
  },
  {
    id: '007_create_pull_requests',
    sql: `
      CREATE TABLE IF NOT EXISTS pull_requests (
        id            TEXT PRIMARY KEY,
        workspace_id  TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        session_id    TEXT REFERENCES sessions(id) ON DELETE SET NULL,
        branch_name   TEXT NOT NULL,
        commit_sha    TEXT NOT NULL,
        pr_number     INTEGER DEFAULT NULL,
        pr_url        TEXT DEFAULT NULL,
        title         TEXT NOT NULL,
        status        TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'merged', 'closed')),
        created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );
    `,
  },
  {
    id: '008_create_indexes',
    sql: `
      CREATE UNIQUE INDEX IF NOT EXISTS idx_providers_single_default
        ON providers(is_default) WHERE is_default = 1 AND deleted_at IS NULL;

      CREATE INDEX IF NOT EXISTS idx_workspaces_active
        ON workspaces(deleted_at, updated_at DESC);

      CREATE UNIQUE INDEX IF NOT EXISTS idx_workspaces_active_slug
        ON workspaces(slug) WHERE deleted_at IS NULL;

      CREATE UNIQUE INDEX IF NOT EXISTS idx_workspaces_active_path
        ON workspaces(local_path) WHERE deleted_at IS NULL;

      CREATE INDEX IF NOT EXISTS idx_sessions_workspace_active
        ON sessions(workspace_id, deleted_at, last_activity_at DESC);

      CREATE INDEX IF NOT EXISTS idx_sessions_title
        ON sessions(title) WHERE deleted_at IS NULL;

      CREATE INDEX IF NOT EXISTS idx_messages_session_created
        ON messages(session_id, created_at ASC);

      CREATE INDEX IF NOT EXISTS idx_runs_session_created
        ON runs(session_id, created_at DESC);

      CREATE INDEX IF NOT EXISTS idx_tool_calls_run_created
        ON tool_calls(run_id, created_at ASC);

      CREATE INDEX IF NOT EXISTS idx_pull_requests_workspace
        ON pull_requests(workspace_id, created_at DESC);
    `,
  },
  {
    // F1: session-scoped attachment metadata (docs/DATABASE.md §2.8). The bytes
    // live under ${DATA_DIR}/attachments, never in the Git workspace.
    id: '011_create_attachments',
    sql: `
      CREATE TABLE IF NOT EXISTS attachments (
        id            TEXT PRIMARY KEY,
        session_id    TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        workspace_id  TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        original_name TEXT NOT NULL,
        media_type    TEXT NOT NULL,
        size_bytes    INTEGER NOT NULL CHECK (size_bytes >= 0),
        kind          TEXT NOT NULL CHECK (kind IN ('text', 'image')),
        storage_key   TEXT NOT NULL,
        derived_json  TEXT DEFAULT NULL,
        status        TEXT NOT NULL DEFAULT 'processing'
                      CHECK (status IN ('processing', 'ready', 'failed')),
        created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );

      CREATE INDEX IF NOT EXISTS idx_attachments_session_created
        ON attachments(session_id, created_at);

      CREATE INDEX IF NOT EXISTS idx_attachments_status_updated
        ON attachments(status, updated_at);
    `,
  },
  {
    // R2: Fireworks Nexus defaults to the auto-routing model. Existing rows that
    // still point at the old default move to `auto`; explicit catalog choices
    // (and other providers) are left untouched. The WHERE clauses make this
    // migration idempotent on every boot.
    id: '012_default_fireworks_nexus_auto',
    sql: `
      UPDATE providers
         SET default_model = 'auto',
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE id = 'prov_fireworks'
         AND default_model = 'accounts/fireworks/models/deepseek-v3p1';

      UPDATE sessions
         SET model_id = 'auto',
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE provider_id = 'prov_fireworks'
         AND model_id = 'accounts/fireworks/models/deepseek-v3p1';
    `,
  },
  {
    // G9: dual-mode sessions. Implemented below with a guarded table rebuild
    // because SQLite cannot drop NOT NULL or widen a CHECK in place.
    id: '013_dual_mode_chat_sessions',
    sql: '',
  },
  {
    // Option B: active-row uniqueness for workspaces. Implemented below with a
    // guarded rebuild because SQLite cannot drop inline UNIQUE constraints in
    // place. Historical soft-deleted rows keep their old IDs and child records.
    id: '014_workspaces_partial_unique_active',
    sql: '',
  },
  {
    // G10: add web_fetch to the tool_calls CHECK. Implemented below with a
    // guarded rebuild because SQLite cannot widen a CHECK constraint in place.
    // Historical `014_` prefix is preserved intentionally to match PRD.md,
    // ARCHITECTURE.md, docs/API.md and docs/DATABASE.md (distinct from
    // `014_workspaces_partial_unique_active`).
    id: '014_add_web_fetch_tool',
    sql: '',
  },
];

export const MIGRATION_IDS = MIGRATIONS.map((migration) => migration.id);

/**
 * Apply every migration inside one transaction so a partial schema can never be
 * committed. SQLite DDL is transactional, so this is safe to re-run on boot.
 */
/**
 * D5: `ALTER TABLE ... ADD COLUMN` is not idempotent, and this runner re-executes
 * every statement on each startup. The column is therefore added behind a
 * `PRAGMA table_info` guard rather than as a plain migration statement.
 */
function addColumnIfMissing(db: Db, table: string, column: string, definition: string): void {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name?: string }>;

  if (columns.some((entry) => entry.name === column)) return;

  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}

interface TableInfoRow {
  name?: string;
  notnull?: number;
}

/**
 * G9 — dual-mode workspace migration.
 *
 * SQLite cannot drop `NOT NULL` or widen a `CHECK` constraint in place, so
 * `sessions` and `attachments` are rebuilt atomically with foreign keys paused
 * outside the transaction. The guard makes re-running on an already-migrated
 * database a clean no-op.
 */
function migrateDualModeChatSessions(db: Db): void {
  const sessionColumns = db.prepare('PRAGMA table_info(sessions)').all() as TableInfoRow[];
  const attachmentColumns = db.prepare('PRAGMA table_info(attachments)').all() as TableInfoRow[];

  const sessionKind = sessionColumns.find((column) => column.name === 'kind');
  const sessionWorkspace = sessionColumns.find((column) => column.name === 'workspace_id');
  const attachmentWorkspace = attachmentColumns.find((column) => column.name === 'workspace_id');

  if (
    sessionKind &&
    sessionWorkspace &&
    sessionWorkspace.notnull === 0 &&
    attachmentWorkspace &&
    attachmentWorkspace.notnull === 0
  ) {
    return;
  }

  db.pragma('foreign_keys = OFF');
  try {
    const rebuild = db.transaction(() => {
      db.exec(`
        CREATE TABLE sessions_new (
          id                TEXT PRIMARY KEY,
          workspace_id      TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
          provider_id       TEXT REFERENCES providers(id) ON DELETE SET NULL,
          title             TEXT NOT NULL DEFAULT 'New session',
          model_id          TEXT NOT NULL,
          kind              TEXT NOT NULL DEFAULT 'code' CHECK (kind IN ('code', 'chat')),
          mode              TEXT NOT NULL DEFAULT 'build'
                              CHECK (mode IN ('build', 'plan', 'next', 'ask', 'chat')),
          reasoning_effort  TEXT NOT NULL DEFAULT 'max'
                              CHECK (reasoning_effort IN ('default', 'minimal', 'low', 'medium', 'high', 'max')),
          permission_mode   TEXT NOT NULL DEFAULT 'workspace_jail'
                              CHECK (permission_mode IN ('workspace_jail', 'read_only', 'extended_path', 'full_ssd')),
          total_tokens      INTEGER NOT NULL DEFAULT 0 CHECK (total_tokens >= 0),
          total_cost_usd    REAL NOT NULL DEFAULT 0.0 CHECK (total_cost_usd >= 0.0),
          last_activity_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
          created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
          updated_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
          deleted_at        TEXT DEFAULT NULL
        );

        INSERT INTO sessions_new
          (id, workspace_id, provider_id, title, model_id, kind, mode, reasoning_effort,
           permission_mode, total_tokens, total_cost_usd, last_activity_at, created_at,
           updated_at, deleted_at)
        SELECT
          id, workspace_id, provider_id, title, model_id, 'code', mode, reasoning_effort,
          permission_mode, total_tokens, total_cost_usd, last_activity_at, created_at,
          updated_at, deleted_at
        FROM sessions;

        DROP TABLE sessions;
        ALTER TABLE sessions_new RENAME TO sessions;

        CREATE INDEX IF NOT EXISTS idx_sessions_workspace_active
          ON sessions(workspace_id, deleted_at, last_activity_at DESC);
        CREATE INDEX IF NOT EXISTS idx_sessions_title
          ON sessions(title) WHERE deleted_at IS NULL;
        CREATE INDEX IF NOT EXISTS idx_sessions_kind_activity
          ON sessions(kind, last_activity_at DESC);

        CREATE TABLE attachments_new (
          id            TEXT PRIMARY KEY,
          session_id    TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
          workspace_id  TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
          original_name TEXT NOT NULL,
          media_type    TEXT NOT NULL,
          size_bytes    INTEGER NOT NULL CHECK (size_bytes >= 0),
          kind          TEXT NOT NULL CHECK (kind IN ('text', 'image')),
          storage_key   TEXT NOT NULL,
          derived_json  TEXT DEFAULT NULL,
          status        TEXT NOT NULL DEFAULT 'processing'
                        CHECK (status IN ('processing', 'ready', 'failed')),
          created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
          updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
        );

        INSERT INTO attachments_new
          (id, session_id, workspace_id, original_name, media_type, size_bytes, kind,
           storage_key, derived_json, status, created_at, updated_at)
        SELECT
          id, session_id, workspace_id, original_name, media_type, size_bytes, kind,
          storage_key, derived_json, status, created_at, updated_at
        FROM attachments;

        DROP TABLE attachments;
        ALTER TABLE attachments_new RENAME TO attachments;

        CREATE INDEX IF NOT EXISTS idx_attachments_session_created
          ON attachments(session_id, created_at);
        CREATE INDEX IF NOT EXISTS idx_attachments_status_updated
          ON attachments(status, updated_at);
      `);

      const violations = db.prepare('PRAGMA foreign_key_check').all() as Array<
        Record<string, unknown>
      >;
      if (violations.length > 0) {
        throw new Error('Migration 013 failed foreign_key_check');
      }
    });

    rebuild();
  } finally {
    db.pragma('foreign_keys = ON');
  }
}

interface WorkspaceIndexListRow {
  name?: string;
  unique?: number;
  origin?: string;
  partial?: number;
}

interface WorkspaceIndexInfoRow {
  name?: string;
}

const WORKSPACE_PARTIAL_UNIQUE_INDEXES = [
  { name: 'idx_workspaces_active_slug', column: 'slug' },
  { name: 'idx_workspaces_active_path', column: 'local_path' },
] as const;

function workspaceIndexMatches(db: Db, index: WorkspaceIndexListRow, column: string): boolean {
  if (index.unique !== 1 || index.partial !== 1 || index.origin !== 'c' || !index.name) {
    return false;
  }

  const info = db
    .prepare(`PRAGMA index_info("${index.name.replaceAll('"', '""')}")`)
    .all() as WorkspaceIndexInfoRow[];
  const definition = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?")
    .get(index.name) as { sql?: string | null } | undefined;
  const sql = definition?.sql ?? '';

  return (
    info.length === 1 && info[0]?.name === column && /where\s+deleted_at\s+is\s+null/i.test(sql)
  );
}

/**
 * Option B — active-row uniqueness for workspaces.
 *
 * Legacy databases carry inline UNIQUE constraints on workspaces.slug and
 * workspaces.local_path, which reserve those values forever even after a soft
 * delete. Rebuild the table with foreign keys paused so historical rows and
 * their child records stay intact under the old workspace_id, while partial
 * unique indexes enforce uniqueness only for active rows (`deleted_at IS NULL`).
 */
function migrateWorkspacesActiveUniqueness(db: Db): void {
  const indexes = db.prepare('PRAGMA index_list(workspaces)').all() as WorkspaceIndexListRow[];
  const legacyUniqueConstraint = indexes.some(
    (index) => index.origin === 'u' && index.partial === 0,
  );
  const partialIndexesReady = WORKSPACE_PARTIAL_UNIQUE_INDEXES.every((definition) => {
    const index = indexes.find((entry) => entry.name === definition.name);
    return index !== undefined && workspaceIndexMatches(db, index, definition.column);
  });

  if (partialIndexesReady && !legacyUniqueConstraint) return;

  if (!legacyUniqueConstraint) {
    const repair = db.transaction(() => {
      for (const definition of WORKSPACE_PARTIAL_UNIQUE_INDEXES) {
        db.exec(`DROP INDEX IF EXISTS ${definition.name}`);
        db.exec(
          `CREATE UNIQUE INDEX IF NOT EXISTS ${definition.name}
             ON workspaces(${definition.column}) WHERE deleted_at IS NULL`,
        );
      }
    });
    repair();
    return;
  }

  db.pragma('foreign_keys = OFF');
  try {
    const rebuild = db.transaction(() => {
      db.exec(`
        DROP TABLE IF EXISTS workspaces_new;

        CREATE TABLE workspaces_new (
          id                       TEXT PRIMARY KEY,
          name                     TEXT NOT NULL,
          slug                     TEXT NOT NULL,
          repo_url                 TEXT NOT NULL,
          default_branch           TEXT NOT NULL DEFAULT 'main',
          local_path               TEXT NOT NULL,
          github_pat_encrypted     TEXT DEFAULT NULL,
          default_permission_mode  TEXT NOT NULL DEFAULT 'workspace_jail'
                                     CHECK (default_permission_mode IN ('workspace_jail', 'read_only', 'extended_path', 'full_ssd')),
          has_plan_md              INTEGER NOT NULL DEFAULT 0 CHECK (has_plan_md IN (0, 1)),
          created_at               TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
          updated_at               TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
          deleted_at               TEXT DEFAULT NULL
        );

        INSERT INTO workspaces_new
          (id, name, slug, repo_url, default_branch, local_path, github_pat_encrypted,
           default_permission_mode, has_plan_md, created_at, updated_at, deleted_at)
        SELECT
          id, name, slug, repo_url, default_branch, local_path, github_pat_encrypted,
          default_permission_mode, has_plan_md, created_at, updated_at, deleted_at
        FROM workspaces;

        DROP TABLE workspaces;
        ALTER TABLE workspaces_new RENAME TO workspaces;

        CREATE INDEX IF NOT EXISTS idx_workspaces_active
          ON workspaces(deleted_at, updated_at DESC);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_workspaces_active_slug
          ON workspaces(slug) WHERE deleted_at IS NULL;
        CREATE UNIQUE INDEX IF NOT EXISTS idx_workspaces_active_path
          ON workspaces(local_path) WHERE deleted_at IS NULL;
      `);

      const violations = db.prepare('PRAGMA foreign_key_check').all() as Array<
        Record<string, unknown>
      >;
      if (violations.length > 0) {
        throw new Error('Migration 014 failed foreign_key_check');
      }
    });

    rebuild();
  } finally {
    db.pragma('foreign_keys = ON');
  }
}

/**
 * G10 — add `web_fetch` to the `tool_calls.tool_name` CHECK constraint.
 *
 * SQLite cannot widen a CHECK in place, so the table is rebuilt atomically with
 * foreign keys paused outside the transaction. The guard makes re-running on an
 * already-migrated database a clean no-op.
 */
function migrateToolCallsWebFetch(db: Db): void {
  const row = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'tool_calls'")
    .get() as { sql?: string | null } | undefined;

  if (!row?.sql || row.sql.includes("'web_fetch'")) return;

  db.pragma('foreign_keys = OFF');
  try {
    const rebuild = db.transaction(() => {
      db.exec(`
        DROP TABLE IF EXISTS tool_calls_new;

        CREATE TABLE tool_calls_new (
          id              TEXT PRIMARY KEY,
          run_id          TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
          tool_name       TEXT NOT NULL
                            CHECK (tool_name IN ('list_files', 'read_file', 'write_file', 'search_code', 'run_command', 'git_diff', 'web_fetch')),
          args_json       TEXT NOT NULL,
          status          TEXT NOT NULL DEFAULT 'running'
                            CHECK (status IN ('running', 'success', 'error', 'blocked')),
          exit_code       INTEGER DEFAULT NULL,
          output_preview  TEXT DEFAULT NULL,
          duration_ms     INTEGER NOT NULL DEFAULT 0 CHECK (duration_ms >= 0),
          created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
          updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
        );

        INSERT INTO tool_calls_new
          (id, run_id, tool_name, args_json, status, exit_code, output_preview,
           duration_ms, created_at, updated_at)
        SELECT
          id, run_id, tool_name, args_json, status, exit_code, output_preview,
          duration_ms, created_at, updated_at
        FROM tool_calls;

        DROP TABLE tool_calls;
        ALTER TABLE tool_calls_new RENAME TO tool_calls;

        CREATE INDEX IF NOT EXISTS idx_tool_calls_run_created
          ON tool_calls(run_id, created_at ASC);
      `);

      const violations = db.prepare('PRAGMA foreign_key_check').all() as Array<
        Record<string, unknown>
      >;
      if (violations.length > 0) {
        throw new Error('Migration 014_add_web_fetch_tool failed foreign_key_check');
      }
    });

    rebuild();
  } finally {
    db.pragma('foreign_keys = ON');
  }
}

export function runMigrations(db: Db): void {
  const apply = db.transaction(() => {
    for (const migration of MIGRATIONS) {
      db.exec(migration.sql);
    }

    // 010_add_pr_snapshot_id — the reviewed snapshot bound to a shipped commit.
    // Legacy rows keep NULL, which can never authorise a recovery.
    addColumnIfMissing(db, 'pull_requests', 'snapshot_id', 'TEXT DEFAULT NULL');
  });

  apply.immediate();
  migrateDualModeChatSessions(db);
  migrateWorkspacesActiveUniqueness(db);
  migrateToolCallsWebFetch(db);
}

/**
 * First-boot seed data (docs/DATABASE.md §7). Providers are inserted
 * idempotently so Fireworks Nexus and Climin AI Gateway are available on the
 * very first login. The demo workspace is only seeded when its checkout already
 * exists on disk.
 */
export function seedDatabase(db: Db): void {
  const now = new Date().toISOString();

  const insertProvider = db.prepare(`
    INSERT OR IGNORE INTO providers
      (id, name, slug, base_url, default_model, is_default, created_at, updated_at)
    VALUES
      (@id, @name, @slug, @base_url, @default_model, @is_default, @created_at, @updated_at)
  `);

  const seed = db.transaction(() => {
    insertProvider.run({
      id: 'prov_fireworks',
      name: 'Fireworks Nexus',
      slug: 'fireworks',
      base_url: config.defaultProviderUrl,
      default_model: config.defaultModel,
      is_default: 1,
      created_at: now,
      updated_at: now,
    });

    insertProvider.run({
      id: 'prov_climin',
      name: 'Climin AI Gateway',
      slug: 'climin',
      base_url: 'https://api.climin.ai/v1',
      default_model: 'climin/auto-fast',
      is_default: 0,
      created_at: now,
      updated_at: now,
    });

    insertProvider.run({
      id: 'prov_custom',
      name: 'Custom OpenAI API',
      slug: 'custom',
      base_url: 'https://api.openai.com/v1',
      default_model: 'gpt-4o',
      is_default: 0,
      created_at: now,
      updated_at: now,
    });

    // Optional development seed: only when the demo checkout is already on disk
    // and no workspace already represents that slug (for example one the user
    // cloned through the UI).
    const demoSlug = 'mother-ship-code';
    const demoPath = path.resolve(config.workspacesDir, demoSlug);

    // Include soft-deleted history and the reserved fixture ID so a deleted
    // ws_mothership row is never silently resurrected on reboot.
    const demoAlreadyTracked = db
      .prepare<[string], { id: string }>(
        `SELECT id FROM workspaces WHERE slug = ? OR id = 'ws_mothership' LIMIT 1`,
      )
      .get(demoSlug);

    if (!demoAlreadyTracked && fs.existsSync(path.join(demoPath, '.git'))) {
      db.prepare(
        `
        INSERT OR IGNORE INTO workspaces
          (id, name, slug, repo_url, default_branch, local_path, default_permission_mode, has_plan_md, created_at, updated_at)
        VALUES
          (@id, @name, @slug, @repo_url, @default_branch, @local_path, 'workspace_jail', 1, @created_at, @updated_at)
      `,
      ).run({
        id: 'ws_mothership',
        name: demoSlug,
        slug: demoSlug,
        repo_url: 'https://github.com/climin-ai/mother-ship-code',
        default_branch: 'main',
        local_path: demoPath,
        created_at: now,
        updated_at: now,
      });

      // Only seed the demo session if the workspace row actually landed. A
      // skipped insert would leave a dangling FK and SQLite's OR IGNORE does not
      // apply to foreign keys.
      const seededWorkspace = db
        .prepare<[], { id: string }>(
          `SELECT id FROM workspaces WHERE id = 'ws_mothership' AND deleted_at IS NULL LIMIT 1`,
        )
        .get();

      if (seededWorkspace) {
        db.prepare(
          `
          INSERT OR IGNORE INTO sessions
            (id, workspace_id, provider_id, title, model_id, mode, reasoning_effort, permission_mode, created_at, updated_at)
          VALUES
            (@id, 'ws_mothership', 'prov_fireworks', 'vps-sandbox-audit', @model_id, 'build', 'max', 'workspace_jail', @created_at, @updated_at)
        `,
        ).run({
          id: 'sess_init_01',
          model_id: config.defaultModel,
          created_at: now,
          updated_at: now,
        });
      }
    }
  });

  seed();
}
