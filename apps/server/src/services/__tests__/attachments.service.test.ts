import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import sharp, { type Sharp } from 'sharp';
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
  normalizeImage,
  readAttachmentBytes,
  readNormalizedText,
  removeSessionAttachmentFiles,
  recoverInterruptedAttachments,
  runAttachmentLifecycleSweep,
  sessionAttachmentBytes,
  sweepAbandonedAttachments,
  sweepOrphanAttachmentDirectories,
  updateAttachmentStatus,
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
      kind: 'code',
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
      kind: 'code',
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

describe('F3 text normalization', () => {
  it('records exact counts when the text fits the bound', async () => {
    const text = 'hello world';
    const created = await createAttachment({
      session_id: sessionId,
      original_name: 'small.txt',
      media_type: 'text/plain',
      kind: 'text',
      bytes: Buffer.from(text),
    });

    expect(created.derived).toEqual({
      truncated: false,
      characters: text.length,
      originalCharacters: text.length,
    });

    const normalized = await readNormalizedText(sessionId, created.id);
    expect(normalized.text).toBe(text);
  });

  it('truncates on a code-point boundary and records both counts', async () => {
    // Emoji are surrogate pairs: a naive slice could split one and corrupt UTF-8.
    const limit = ATTACHMENT_LIMITS.maxExtractedTextChars;
    const original = `${'a'.repeat(limit - 1)}😀tail`;
    const created = await createAttachment({
      session_id: sessionId,
      original_name: 'big.txt',
      media_type: 'text/plain',
      kind: 'text',
      bytes: Buffer.from(original),
    });

    const derived = created.derived!;
    expect(derived.truncated).toBe(true);
    expect(derived.characters).toBe(limit);
    expect(derived.originalCharacters).toBe(Array.from(original).length);
    expect(derived.characters).toBeLessThan(derived.originalCharacters!);

    const normalized = await readNormalizedText(sessionId, created.id);
    expect(Array.from(normalized.text).length).toBe(limit);
    // Valid UTF-8 and no lone surrogate.
    expect(() =>
      new TextEncoder().encodeInto(normalized.text, new Uint8Array(1024 * 1024)),
    ).not.toThrow();
    expect(
      /[\uD800-\uDFFF]/.test(normalized.text.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, '')),
    ).toBe(false);

    // The bounded artifact exists next to the original.
    const dir = path.join(attachmentRoot(), sessionId, created.id);
    await expect(fs.stat(path.join(dir, 'extracted'))).resolves.toBeTruthy();
    await expect(fs.stat(path.join(dir, 'original'))).resolves.toBeTruthy();
  });

  it('rejects NUL bytes, invalid UTF-8 and binary disguised as text', async () => {
    for (const bytes of [
      Buffer.from('a\u0000b'),
      Buffer.from([0xff, 0xfe, 0xfd]),
      Buffer.from('89504e470d0a1a0a', 'hex'),
    ]) {
      await expect(
        createAttachment({
          session_id: sessionId,
          original_name: 'bad.txt',
          media_type: 'text/plain',
          kind: 'text',
          bytes,
        }),
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    }
  });

  it('allows XML under .xml only', async () => {
    const xml = Buffer.from('<?xml version="1.0" encoding="UTF-8"?><root><ok/></root>');

    const ok = await createAttachment({
      session_id: sessionId,
      original_name: 'ok.xml',
      media_type: 'text/plain',
      kind: 'text',
      bytes: xml,
    });
    expect(ok.derived?.truncated).toBe(false);

    await expect(
      createAttachment({
        session_id: sessionId,
        original_name: 'bad.txt',
        media_type: 'text/plain',
        kind: 'text',
        bytes: xml,
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });
});

describe('F3 image normalization', () => {
  /** A solid-colour PNG of the requested size, optionally carrying metadata. */
  async function png(width: number, height: number, withMetadata = false): Promise<Buffer> {
    let pipeline = sharp({
      create: { width, height, channels: 3, background: { r: 10, g: 40, b: 80 } },
    });
    if (withMetadata) {
      pipeline = pipeline.withExifMerge({
        IFD0: { ImageDescription: 'SECRET-EXIF-DESCRIPTION' },
        IFD2: { ImageDescription: 'SECRET-IPTC' },
      });
    }
    return pipeline.png().toBuffer();
  }

  it('downscales a large image to the 1568 px bound, preserving aspect ratio', async () => {
    const bytes = await png(2400, 1800);
    const normalized = await normalizeImage(bytes);

    expect(normalized.derived.width).toBeLessThanOrEqual(ATTACHMENT_LIMITS.maxImageDimension);
    expect(normalized.derived.height).toBeLessThanOrEqual(ATTACHMENT_LIMITS.maxImageDimension);
    expect(normalized.derived.preview).toBe('preview');
    // 2400x1800 is 4:3 → 1568x1176.
    expect(normalized.derived.width).toBe(1568);
    expect(normalized.derived.height).toBe(1176);
    expect(normalized.mediaType).toBe('image/png');

    const meta = await sharp(normalized.preview).metadata();
    expect(meta.width).toBe(1568);
    expect(meta.height).toBe(1176);
  });

  it('never enlarges a small image', async () => {
    const normalized = await normalizeImage(await png(40, 30));
    expect(normalized.derived.width).toBe(40);
    expect(normalized.derived.height).toBe(30);
  });

  it('normalizes PNG, JPEG and WebP', async () => {
    for (const [format, encode] of [
      ['png', (s: Sharp) => s.png()],
      ['jpeg', (s: Sharp) => s.jpeg()],
      ['webp', (s: Sharp) => s.webp()],
    ] as const) {
      const source = await encode(
        sharp({ create: { width: 20, height: 20, channels: 3, background: { r: 1, g: 2, b: 3 } } }),
      ).toBuffer();

      const normalized = await normalizeImage(source);
      expect(normalized.mediaType, format).toBe('image/png');
      const meta = await sharp(normalized.preview).metadata();
      expect(meta.format).toBe('png');
    }
  });

  it('strips EXIF and every other metadata from the preview', async () => {
    const withExif = await png(32, 32, true);

    // Prove the fixture really carries metadata before normalization.
    const before = await sharp(withExif).metadata();
    expect(before.exif).toBeDefined();

    const normalized = await normalizeImage(withExif);
    const after = await sharp(normalized.preview).metadata();

    expect(after.exif).toBeUndefined();
    expect(after.xmp).toBeUndefined();
    expect(after.iptc).toBeUndefined();
    expect(after.icc).toBeUndefined();

    // Raw byte inspection: the marker strings cannot survive the re-encode.
    expect(normalized.preview.includes(Buffer.from('SECRET-EXIF-DESCRIPTION'))).toBe(false);
    expect(normalized.preview.includes(Buffer.from('SECRET-IPTC'))).toBe(false);
  });

  it('rejects an oversized pixel count without decoding it', async () => {
    // 6000x6000 = 36 MP, above the 24 MP ceiling.
    const huge = await sharp({
      create: { width: 6000, height: 6000, channels: 3, background: { r: 0, g: 0, b: 0 } },
    })
      .png()
      .toBuffer();

    await expect(normalizeImage(huge)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    // With a tiny ceiling the same file is refused before decode too.
    await expect(normalizeImage(await png(100, 100), { maxPixels: 50 })).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
  });

  it('rejects a corrupt or truncated image cleanly', async () => {
    // Valid PNG magic, then garbage.
    const corrupt = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(64, 7),
    ]);
    await expect(normalizeImage(corrupt)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    const truncated = (await png(64, 64)).subarray(0, 30);
    await expect(normalizeImage(truncated)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('rejects when processing exceeds the timeout', async () => {
    const bytes = await png(200, 200);
    await expect(normalizeImage(bytes, { timeoutMs: 0 })).rejects.toMatchObject({
      code: 'CONFLICT',
    });
  });

  it('clears derived_json on explicit null and preserves it on undefined', async () => {
    const created = await createAttachment({
      session_id: sessionId,
      original_name: 'ok.txt',
      media_type: 'text/plain',
      kind: 'text',
      bytes: Buffer.from('ok'),
    });
    expect(created.derived).not.toBeNull();

    const preserved = updateAttachmentStatus(sessionId, created.id, { status: 'ready' });
    expect(preserved.derived).not.toBeNull();

    const cleared = updateAttachmentStatus(sessionId, created.id, {
      status: 'failed',
      derived: null,
    });
    expect(cleared.derived).toBeNull();
  });
});

describe('F7 lifecycle', () => {
  it('recovers interrupted processing rows on boot and removes their partial files', async () => {
    const created = await createAttachment({
      session_id: sessionId,
      original_name: 'interrupted.txt',
      media_type: 'text/plain',
      kind: 'text',
      bytes: Buffer.from('partial'),
      status: 'processing',
      derived: { truncated: false, characters: 7, originalCharacters: 7 },
    });

    const dir = path.join(attachmentRoot(), sessionId, created.id);
    await expect(fs.stat(dir)).resolves.toBeTruthy();

    const recovered = await recoverInterruptedAttachments();
    expect(recovered).toBeGreaterThanOrEqual(1);

    const row = getDb()
      .prepare('SELECT status, derived_json FROM attachments WHERE id = ?')
      .get(created.id) as {
      status: string;
      derived_json: string | null;
    };
    expect(row.status).toBe('failed');
    expect(row.derived_json).toBeNull();
    await expect(fs.stat(dir)).rejects.toThrow();
  });

  it('marks only timed-out processing rows failed in the sweep', async () => {
    const stale = await createAttachment({
      session_id: sessionId,
      original_name: 'stale.txt',
      media_type: 'text/plain',
      kind: 'text',
      bytes: Buffer.from('stale'),
      status: 'processing',
    });
    const fresh = await createAttachment({
      session_id: sessionId,
      original_name: 'fresh.txt',
      media_type: 'text/plain',
      kind: 'text',
      bytes: Buffer.from('fresh'),
      status: 'processing',
    });

    // Age the stale row past the processing timeout.
    getDb()
      .prepare('UPDATE attachments SET updated_at = ? WHERE id = ?')
      .run(new Date(Date.now() - 60 * 60 * 1000).toISOString(), stale.id);

    const result = await runAttachmentLifecycleSweep();

    expect(result.failedProcessing).toBe(1);
    const staleRow = getDb()
      .prepare('SELECT status FROM attachments WHERE id = ?')
      .get(stale.id) as { status: string };
    const freshRow = getDb()
      .prepare('SELECT status FROM attachments WHERE id = ?')
      .get(fresh.id) as { status: string };
    expect(staleRow.status).toBe('failed');
    expect(freshRow.status).toBe('processing');
  });

  it('sweeps unreferenced ready uploads older than 24h but keeps referenced and fresh ones', async () => {
    const abandoned = await createAttachment({
      session_id: sessionId,
      original_name: 'abandoned.txt',
      media_type: 'text/plain',
      kind: 'text',
      bytes: Buffer.from('abandoned'),
    });
    const referenced = await createAttachment({
      session_id: sessionId,
      original_name: 'referenced.txt',
      media_type: 'text/plain',
      kind: 'text',
      bytes: Buffer.from('referenced'),
    });
    const fresh = await createAttachment({
      session_id: sessionId,
      original_name: 'fresh.txt',
      media_type: 'text/plain',
      kind: 'text',
      bytes: Buffer.from('fresh'),
    });

    // A message that references one of them.
    getDb()
      .prepare(
        `INSERT INTO messages (id, session_id, role, content, parts_json)
         VALUES (?, ?, 'user', 'see attached', ?)`,
      )
      .run(
        randomUUID(),
        sessionId,
        JSON.stringify([
          { type: 'text', text: 'see attached' },
          { type: 'data-attachment', data: { id: referenced.id, kind: 'text' } },
        ]),
      );

    const old = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();
    getDb()
      .prepare('UPDATE attachments SET updated_at = ? WHERE id IN (?, ?)')
      .run(old, abandoned.id, referenced.id);

    const removed = await sweepAbandonedAttachments();

    expect(removed).toBeGreaterThanOrEqual(1);
    expect(() => getAttachment(abandoned.id)).toThrow(ApiError);
    expect(getAttachment(referenced.id).id).toBe(referenced.id);
    expect(getAttachment(fresh.id).id).toBe(fresh.id);
    await expect(fs.stat(path.join(attachmentRoot(), sessionId, abandoned.id))).rejects.toThrow();
  });

  it('sweeps orphan directories without touching active ones', async () => {
    const live = await createAttachment({
      session_id: sessionId,
      original_name: 'live.txt',
      media_type: 'text/plain',
      kind: 'text',
      bytes: Buffer.from('live'),
    });

    // An orphan folder with a safe id and no row.
    const orphanSession = 'orphan-session-id';
    const orphanDir = path.join(attachmentRoot(), orphanSession, 'orphan-attachment');
    await fs.mkdir(orphanDir, { recursive: true });
    await fs.writeFile(path.join(orphanDir, 'original'), 'orphan');

    const removed = await sweepOrphanAttachmentDirectories();

    expect(removed).toBeGreaterThanOrEqual(1);
    await expect(fs.stat(path.join(attachmentRoot(), orphanSession))).rejects.toThrow();
    await expect(fs.stat(path.join(attachmentRoot(), sessionId, live.id))).resolves.toBeTruthy();
  });

  it('frees the session quota when rows are removed', async () => {
    const created = await createAttachment({
      session_id: sessionId,
      original_name: 'quota.txt',
      media_type: 'text/plain',
      kind: 'text',
      bytes: Buffer.from('12345'),
    });
    expect(sessionAttachmentBytes(sessionId)).toBe(5);

    await deleteAttachment(sessionId, created.id);
    expect(sessionAttachmentBytes(sessionId)).toBe(0);
  });
});

describe('F7 log hygiene', () => {
  it('redacts attachment content, image payloads and absolute paths', async () => {
    const { redactForLog } = await import('../../lib/redact.js');

    const secret = 'TOP-SECRET-ATTACHMENT-CONTENT';
    const image = `data:image/png;base64,${'A'.repeat(300)}`;

    const redacted = redactForLog(
      new Error(
        `failed to process ${image} at ${path.join(config.dataDir, 'attachments', sessionId)}`,
      ),
    );

    // Image payloads and absolute paths are the two things an upstream error can
    // echo that would leak attachment bytes or server layout.
    expect(redacted).not.toContain('data:image/png;base64,AAAA');
    expect(redacted).toContain('[redacted]');
    expect(redacted).not.toContain(config.dataDir);
    expect(redacted).toContain('[data]');

    // An arbitrary long body is capped so a log line stays bounded.
    expect(redactForLog(secret.repeat(100)).length).toBeLessThanOrEqual(501);
  });

  it('logs nothing from attachment content during upload, raw read and errors', async () => {
    const logs: string[] = [];
    const spies = (['log', 'warn', 'error'] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        logs.push(args.map(String).join(' '));
      }),
    );

    try {
      const marker = 'UNIQUE-LOG-MARKER-12345';
      const created = await createAttachment({
        session_id: sessionId,
        original_name: 'marker.txt',
        media_type: 'text/plain',
        kind: 'text',
        bytes: Buffer.from(marker),
      });

      await readAttachmentBytes(sessionId, created.id);
      await readNormalizedText(sessionId, created.id);

      // A failing operation must not echo content or paths either.
      await createAttachment({
        session_id: sessionId,
        original_name: 'bad.txt',
        media_type: 'text/plain',
        kind: 'text',
        bytes: Buffer.from('x\u0000y'),
      }).catch(() => undefined);

      const joined = logs.join('\n');
      expect(joined).not.toContain(marker);
      expect(joined).not.toContain('data:image/png;base64,');
      expect(joined).not.toContain(config.dataDir);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});
