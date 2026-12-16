import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  ApiError,
  sanitizeAttachmentName,
  attachmentKindForName,
  ATTACHMENT_LIMITS,
} from '@mothership/shared';
import { config } from '../../config.js';
import { getDb, initDatabase } from '../../db/client.js';
import { runMigrations, seedDatabase } from '../../db/migrations.js';
import { insertSession, insertWorkspace } from '../../db/queries.js';
import {
  attachmentRoot,
  createAttachment,
  deleteAttachment,
  getAttachment,
  getAttachmentInSession,
  listSessionAttachments,
  readAttachmentBytes,
  removeSessionAttachmentFiles,
  sessionAttachmentBytes,
} from '../attachments.service.js';

/**
 * F1 — session-scoped attachment storage.
 *
 * Bytes live under `${DATA_DIR}/attachments/<session_id>/<attachment_id>/`,
 * outside the Git workspaces, and every read is pinned to an active session and
 * workspace. These tests exercise the real SQLite database and the real
 * filesystem in a disposable DATA_DIR.
 */

let tempRoot: string;
let workspaceId: string;
let sessionId: string;
let otherSessionId: string;
let otherWorkspaceId: string;

beforeAll(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'mothership-attachments-'));
  config.dataDir = path.join(tempRoot, 'data');
  config.workspacesDir = path.join(tempRoot, 'workspaces');
  await fs.mkdir(config.dataDir, { recursive: true });
  await fs.mkdir(config.workspacesDir, { recursive: true });
  config.databasePath = path.join(config.dataDir, 'mothership.db');

  const db = initDatabase();
  runMigrations(db);
  seedDatabase(db);
  getDb();

  workspaceId = randomUUID();
  otherWorkspaceId = randomUUID();

  insertWorkspace({
    id: workspaceId,
    name: 'attach-demo',
    slug: 'attach-demo',
    repo_url: 'https://github.com/fixture/attach-demo',
    default_branch: 'main',
    local_path: path.join(config.workspacesDir, 'attach-demo'),
    github_pat_encrypted: null,
    default_permission_mode: 'workspace_jail',
    has_plan_md: false,
  });

  insertWorkspace({
    id: otherWorkspaceId,
    name: 'attach-other',
    slug: 'attach-other',
    repo_url: 'https://github.com/fixture/attach-other',
    default_branch: 'main',
    local_path: path.join(config.workspacesDir, 'attach-other'),
    github_pat_encrypted: null,
    default_permission_mode: 'workspace_jail',
    has_plan_md: false,
  });

  sessionId = randomUUID();
  otherSessionId = randomUUID();

  for (const [id, workspace] of [
    [sessionId, workspaceId],
    [otherSessionId, otherWorkspaceId],
  ] as const) {
    insertSession({
      id,
      workspace_id: workspace,
      provider_id: 'prov_fireworks',
      title: 'attachment test',
      model_id: 'accounts/fireworks/models/deepseek-v3p1',
      mode: 'build',
      reasoning_effort: 'max',
      permission_mode: 'workspace_jail',
    });
  }
});

afterAll(async () => {
  await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
});

beforeEach(async () => {
  // Each test starts with an empty attachment store and no rows.
  getDb().prepare('DELETE FROM attachments').run();
  await fs.rm(attachmentRoot(), { recursive: true, force: true }).catch(() => undefined);
});

describe('F1 migration 011_create_attachments', () => {
  it('creates the table and both indexes idempotently', () => {
    const db = getDb();

    // Re-running every migration must be a no-op, not an error.
    expect(() => {
      runMigrations(db);
      runMigrations(db);
    }).not.toThrow();

    const columns = (
      db.prepare('PRAGMA table_info(attachments)').all() as Array<{ name: string }>
    ).map((column) => column.name);

    expect(columns).toEqual([
      'id',
      'session_id',
      'workspace_id',
      'original_name',
      'media_type',
      'size_bytes',
      'kind',
      'storage_key',
      'derived_json',
      'status',
      'created_at',
      'updated_at',
    ]);

    const indexes = (
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'attachments'")
        .all() as Array<{
        name: string;
      }>
    ).map((index) => index.name);

    expect(indexes).toContain('idx_attachments_session_created');
    expect(indexes).toContain('idx_attachments_status_updated');
  });

  it('rejects an invalid kind, an invalid status and a negative size', () => {
    const db = getDb();

    const insert = (overrides: Record<string, unknown>) =>
      db
        .prepare(
          `INSERT INTO attachments (id, session_id, workspace_id, original_name, media_type, size_bytes, kind, storage_key, status)
           VALUES (@id, @session_id, @workspace_id, @original_name, @media_type, @size_bytes, @kind, @storage_key, @status)`,
        )
        .run({
          id: randomUUID(),
          session_id: sessionId,
          workspace_id: workspaceId,
          original_name: 'a.txt',
          media_type: 'text/plain',
          size_bytes: 10,
          kind: 'text',
          storage_key: `${sessionId}/x`,
          status: 'ready',
          ...overrides,
        });

    expect(() => insert({ kind: 'video' })).toThrow();
    expect(() => insert({ status: 'pending' })).toThrow();
    expect(() => insert({ size_bytes: -1 })).toThrow();
  });

  it('cascades when a session or a workspace is deleted', async () => {
    const db = getDb();

    const created = await createAttachment({
      session_id: sessionId,
      workspace_id: workspaceId,
      original_name: 'notes.md',
      media_type: 'text/markdown',
      kind: 'text',
      bytes: Buffer.from('# notes\n'),
    });

    expect(getAttachment(created.id).id).toBe(created.id);

    // A separate session whose workspace we delete.
    const doomedWorkspace = randomUUID();
    const doomedSession = randomUUID();

    insertWorkspace({
      id: doomedWorkspace,
      name: 'doomed',
      slug: 'doomed',
      repo_url: 'https://github.com/fixture/doomed',
      default_branch: 'main',
      local_path: path.join(config.workspacesDir, 'doomed'),
      github_pat_encrypted: null,
      default_permission_mode: 'workspace_jail',
      has_plan_md: false,
    });

    insertSession({
      id: doomedSession,
      workspace_id: doomedWorkspace,
      provider_id: 'prov_fireworks',
      title: 'doomed',
      model_id: 'accounts/fireworks/models/deepseek-v3p1',
      mode: 'build',
      reasoning_effort: 'max',
      permission_mode: 'workspace_jail',
    });

    const doomed = await createAttachment({
      session_id: doomedSession,
      workspace_id: doomedWorkspace,
      original_name: 'x.txt',
      media_type: 'text/plain',
      kind: 'text',
      bytes: Buffer.from('x'),
    });

    db.prepare('DELETE FROM workspaces WHERE id = ?').run(doomedWorkspace);

    const remaining = db
      .prepare('SELECT COUNT(*) AS n FROM attachments WHERE id = ?')
      .get(doomed.id) as {
      n: number;
    };
    expect(remaining.n).toBe(0);
  });
});

describe('F1 storage layout', () => {
  it('stores bytes under DATA_DIR/attachments, outside the workspaces root', async () => {
    const created = await createAttachment({
      session_id: sessionId,
      workspace_id: workspaceId,
      original_name: '../../etc/passwd',
      media_type: 'text/plain',
      kind: 'text',
      bytes: Buffer.from('hello attachment'),
    });

    // The display name is sanitized, not a path.
    expect(created.original_name).toBe('passwd');
    expect(created.original_name).not.toContain('/');

    const root = attachmentRoot();
    const directory = path.join(root, sessionId, created.id);
    const onDisk = await fs.readFile(path.join(directory, 'original'), 'utf8');

    expect(onDisk).toBe('hello attachment');
    expect(directory.startsWith(config.workspacesDir)).toBe(false);
    expect(directory.startsWith(path.join(config.dataDir, 'attachments'))).toBe(true);

    // The public DTO carries no storage key and no absolute path.
    expect(created).not.toHaveProperty('storage_key');
    expect(JSON.stringify(created)).not.toContain(config.dataDir);
    expect(JSON.stringify(created)).not.toContain(tempRoot);
  });

  it('keeps storage_key relative to the attachment root', async () => {
    const created = await createAttachment({
      session_id: sessionId,
      original_name: 'PLAN.md',
      media_type: 'text/markdown',
      kind: 'text',
      bytes: Buffer.from('# plan\n'),
    });

    const row = getDb()
      .prepare('SELECT storage_key FROM attachments WHERE id = ?')
      .get(created.id) as {
      storage_key: string;
    };

    expect(row.storage_key).toBe(`${sessionId}/${created.id}`);
    expect(path.isAbsolute(row.storage_key)).toBe(false);
  });

  it('lists a session oldest first and sums stored bytes', async () => {
    const first = await createAttachment({
      session_id: sessionId,
      original_name: 'one.txt',
      media_type: 'text/plain',
      kind: 'text',
      bytes: Buffer.from('12345'),
    });

    const second = await createAttachment({
      session_id: sessionId,
      original_name: 'two.txt',
      media_type: 'text/plain',
      kind: 'text',
      bytes: Buffer.from('1234567890'),
    });

    const list = listSessionAttachments(sessionId);
    expect(list.map((item) => item.id)).toEqual([first.id, second.id]);
    expect(sessionAttachmentBytes(sessionId)).toBe(15);
  });

  it('deletes one attachment directory and a whole session tree', async () => {
    const one = await createAttachment({
      session_id: sessionId,
      original_name: 'one.txt',
      media_type: 'text/plain',
      kind: 'text',
      bytes: Buffer.from('a'),
    });

    const two = await createAttachment({
      session_id: sessionId,
      original_name: 'two.txt',
      media_type: 'text/plain',
      kind: 'text',
      bytes: Buffer.from('b'),
    });

    await deleteAttachment(sessionId, one.id);

    await expect(fs.stat(path.join(attachmentRoot(), sessionId, one.id))).rejects.toThrow();
    await expect(fs.stat(path.join(attachmentRoot(), sessionId, two.id))).resolves.toBeTruthy();
    expect(() => getAttachment(one.id)).toThrow(ApiError);

    await removeSessionAttachmentFiles(sessionId);
    await expect(fs.stat(path.join(attachmentRoot(), sessionId))).rejects.toThrow();
  });
});

describe('F1 ownership checks', () => {
  it('accepts a matching session and workspace', async () => {
    const created = await createAttachment({
      session_id: sessionId,
      workspace_id: workspaceId,
      original_name: 'ok.md',
      media_type: 'text/markdown',
      kind: 'text',
      bytes: Buffer.from('ok'),
    });

    expect(getAttachmentInSession(sessionId, created.id).id).toBe(created.id);
    const read = await readAttachmentBytes(sessionId, created.id);
    expect(read.bytes.toString()).toBe('ok');
  });

  it('fails closed for a cross-session lookup', async () => {
    const created = await createAttachment({
      session_id: sessionId,
      original_name: 'private.md',
      media_type: 'text/markdown',
      kind: 'text',
      bytes: Buffer.from('secret'),
    });

    expect(() => getAttachmentInSession(otherSessionId, created.id)).toThrow(ApiError);
    try {
      getAttachmentInSession(otherSessionId, created.id);
    } catch (error) {
      expect((error as ApiError).code).toBe('NOT_FOUND');
    }
  });

  it('rejects a mismatched workspace_id', async () => {
    await expect(
      createAttachment({
        session_id: sessionId,
        workspace_id: otherWorkspaceId,
        original_name: 'x.txt',
        media_type: 'text/plain',
        kind: 'text',
        bytes: Buffer.from('x'),
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('rejects a missing, soft-deleted session and a soft-deleted workspace', async () => {
    await expect(
      createAttachment({
        session_id: randomUUID(),
        original_name: 'x.txt',
        media_type: 'text/plain',
        kind: 'text',
        bytes: Buffer.from('x'),
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    const created = await createAttachment({
      session_id: sessionId,
      original_name: 'gone.txt',
      media_type: 'text/plain',
      kind: 'text',
      bytes: Buffer.from('gone'),
    });

    const db = getDb();

    db.prepare('UPDATE sessions SET deleted_at = ? WHERE id = ?').run(
      new Date().toISOString(),
      sessionId,
    );
    expect(() => getAttachment(created.id)).toThrow(ApiError);
    expect(() => getAttachmentInSession(sessionId, created.id)).toThrow(ApiError);

    db.prepare('UPDATE sessions SET deleted_at = NULL WHERE id = ?').run(sessionId);
    db.prepare('UPDATE workspaces SET deleted_at = ? WHERE id = ?').run(
      new Date().toISOString(),
      workspaceId,
    );
    expect(() => getAttachment(created.id)).toThrow(ApiError);

    db.prepare('UPDATE workspaces SET deleted_at = NULL WHERE id = ?').run(workspaceId);
  });
});

describe('F1 path-jail and safety', () => {
  it('rejects traversal and malformed ids before touching the filesystem', async () => {
    for (const bad of ['../other', '..', 'a/b', 'a\\b', 'a\u0000b', '']) {
      await expect(
        createAttachment({
          session_id: bad,
          original_name: 'x.txt',
          media_type: 'text/plain',
          kind: 'text',
          bytes: Buffer.from('x'),
        }),
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

      await expect(readAttachmentBytes(sessionId, bad)).rejects.toMatchObject({
        code: 'VALIDATION_ERROR',
      });
    }
  });

  it('refuses to read through a symlink planted in the attachment directory', async () => {
    const created = await createAttachment({
      session_id: sessionId,
      original_name: 'ok.txt',
      media_type: 'text/plain',
      kind: 'text',
      bytes: Buffer.from('ok'),
    });

    const directory = path.join(attachmentRoot(), sessionId, created.id);
    const original = path.join(directory, 'original');

    // Replace the stored file with a symlink to somewhere outside the store.
    const outside = path.join(tempRoot, 'outside-secret.txt');
    await fs.writeFile(outside, 'outside');

    await fs.rm(original);
    await fs.symlink(outside, original);

    await expect(readAttachmentBytes(sessionId, created.id)).rejects.toMatchObject({
      code: 'SANDBOX_VIOLATION',
    });
  });

  it('refuses a symlinked attachment directory that escapes the root', async () => {
    const created = await createAttachment({
      session_id: sessionId,
      original_name: 'ok.txt',
      media_type: 'text/plain',
      kind: 'text',
      bytes: Buffer.from('ok'),
    });

    const directory = path.join(attachmentRoot(), sessionId, created.id);
    const outside = path.join(tempRoot, 'escaped-dir');
    await fs.mkdir(outside, { recursive: true });
    await fs.writeFile(path.join(outside, 'original'), 'escaped');
    await fs.rm(directory, { recursive: true, force: true });
    await fs.symlink(outside, directory);

    await expect(readAttachmentBytes(sessionId, created.id)).rejects.toMatchObject({
      code: 'SANDBOX_VIOLATION',
    });
  });

  it('sanitizes hostile original names', () => {
    expect(sanitizeAttachmentName('../../etc/passwd')).toBe('passwd');
    expect(sanitizeAttachmentName('C:\\Windows\\system32\\cmd.exe')).toBe('cmd.exe');
    expect(sanitizeAttachmentName('a\u0000b.txt')).toBe('ab.txt');
    expect(sanitizeAttachmentName('..')).toBe('attachment');
    expect(sanitizeAttachmentName('')).toBe('attachment');
    expect(sanitizeAttachmentName('   ')).toBe('attachment');
    expect(sanitizeAttachmentName('x'.repeat(400)).length).toBeLessThanOrEqual(
      ATTACHMENT_LIMITS.maxNameLength,
    );
  });

  it('never leaks an absolute path in an error message or its details', async () => {
    const created = await createAttachment({
      session_id: sessionId,
      original_name: 'ok.txt',
      media_type: 'text/plain',
      kind: 'text',
      bytes: Buffer.from('ok'),
    });

    const errors: ApiError[] = [];

    try {
      getAttachmentInSession(otherSessionId, created.id);
    } catch (error) {
      errors.push(error as ApiError);
    }

    try {
      await readAttachmentBytes(sessionId, randomUUID());
    } catch (error) {
      errors.push(error as ApiError);
    }

    try {
      await createAttachment({
        session_id: sessionId,
        workspace_id: otherWorkspaceId,
        original_name: 'x.txt',
        media_type: 'text/plain',
        kind: 'text',
        bytes: Buffer.from('x'),
      });
    } catch (error) {
      errors.push(error as ApiError);
    }

    expect(errors.length).toBeGreaterThan(0);

    for (const error of errors) {
      const serialized = JSON.stringify({ message: error.message, details: error.details });
      expect(serialized).not.toContain(config.dataDir);
      expect(serialized).not.toContain(tempRoot);
      expect(serialized).not.toContain('attachments/');
    }
  });

  it('classifies extensions and exposes the documented limits', () => {
    expect(attachmentKindForName('PLAN.md')).toBe('text');
    expect(attachmentKindForName('shot.PNG')).toBe('image');
    expect(attachmentKindForName('archive.zip')).toBeNull();

    expect(ATTACHMENT_LIMITS.maxTextBytes).toBe(2 * 1024 * 1024);
    expect(ATTACHMENT_LIMITS.maxImageBytes).toBe(10 * 1024 * 1024);
    expect(ATTACHMENT_LIMITS.maxFilesPerMessage).toBe(10);
    expect(ATTACHMENT_LIMITS.maxMessageBytes).toBe(25 * 1024 * 1024);
    expect(ATTACHMENT_LIMITS.maxSessionBytes).toBe(100 * 1024 * 1024);
    expect(ATTACHMENT_LIMITS.maxImageDimension).toBe(1568);
    expect(ATTACHMENT_LIMITS.maxImagesPerTurn).toBe(3);
  });
});
