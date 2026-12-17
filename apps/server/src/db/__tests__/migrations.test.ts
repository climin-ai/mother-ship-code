import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { MIGRATION_IDS, runMigrations } from '../migrations.js';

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
