import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { issueSessionToken } from '../../auth/middleware.js';
import { config, SESSION_COOKIE_NAME } from '../../config.js';
import { getDb, initDatabase } from '../../db/client.js';
import { runMigrations, seedDatabase } from '../../db/migrations.js';
import { insertSession, insertWorkspace } from '../../db/queries.js';
import { attachmentRoot, createAttachment } from '../../services/attachments.service.js';
import { MAX_UPLOAD_REQUEST_BYTES } from '../attachments.routes.js';
import { ATTACHMENT_LIMITS } from '@mothership/shared';

/**
 * F2 — the authenticated attachment endpoints (docs/API.md §3.5.1).
 *
 * Drives the real Hono app: real auth cookie, real same-origin guard, real rate
 * limiter, real SQLite and a disposable DATA_DIR.
 */

let app: { request: (input: string | Request, init?: RequestInit) => Promise<Response> };
let cookie = '';
let workspaceId: string;
let sessionId: string;
let otherSessionId: string;
let tempRoot: string;

/** A tiny valid 1x1 PNG. */
const PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

/** A minimal WebP container: RIFF/WEBP with a VP8 chunk header. */
/** A real 4x4 WebP, produced by sharp — F3 decodes it, so the header alone is not enough. */
const WEBP_BYTES = Buffer.from(
  'UklGRjgAAABXRUJQVlA4ICwAAACQAQCdASoEAAQAAUAmJaACdLoAA5gA/vD6K67xaUa/+8Z//cZ//cZ/7uAAAA==',
  'base64',
);

/** A tiny valid JPEG. */
const JPEG_BYTES = Buffer.from(
  '/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAAEAAQDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAj/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAABAX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCfAFMd/9k=',
  'base64',
);

let clientCounter = 0;

function api(pathname: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set('cookie', cookie);
  headers.set('host', 'mothership.test');
  // Every request acts as its own client unless the caller pins an IP, so the
  // per-IP rate limiter does not couple unrelated assertions.
  if (!headers.has('x-forwarded-for')) {
    clientCounter += 1;
    headers.set(
      'x-forwarded-for',
      `10.20.${Math.floor(clientCounter / 250)}.${clientCounter % 250}`,
    );
  }
  if (!headers.has('origin')) headers.set('origin', 'http://mothership.test');

  return app.request(`http://mothership.test${pathname}`, { ...init, headers });
}

function uploadForm(file: { name: string; bytes: Buffer; type?: string }, kind?: string): FormData {
  const form = new FormData();
  form.set('file', new File([new Uint8Array(file.bytes)], file.name, { type: file.type ?? '' }));
  if (kind !== undefined) form.set('kind', kind);
  return form;
}

async function upload(
  session: string,
  file: { name: string; bytes: Buffer; type?: string },
  kind?: string,
  extraHeaders: Record<string, string> = {},
): Promise<Response> {
  return api(`/api/v1/sessions/${session}/attachments`, {
    method: 'POST',
    body: uploadForm(file, kind),
    headers: extraHeaders,
  });
}

beforeAll(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'mothership-attach-routes-'));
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
  insertWorkspace({
    id: workspaceId,
    name: 'routes-demo',
    slug: 'routes-demo',
    repo_url: 'https://github.com/fixture/routes-demo',
    default_branch: 'main',
    local_path: path.join(config.workspacesDir, 'routes-demo'),
    github_pat_encrypted: null,
    default_permission_mode: 'workspace_jail',
    has_plan_md: false,
  });

  sessionId = randomUUID();
  otherSessionId = randomUUID();

  for (const id of [sessionId, otherSessionId]) {
    insertSession({
      id,
      workspace_id: workspaceId,
      kind: 'code',
      provider_id: 'prov_fireworks',
      title: 'routes test',
      model_id: 'accounts/fireworks/models/deepseek-v3p1',
      mode: 'build',
      reasoning_effort: 'max',
      permission_mode: 'workspace_jail',
    });
  }

  cookie = `${SESSION_COOKIE_NAME}=${await issueSessionToken()}`;

  const { createApp } = await import('../../app.js');
  app = createApp() as unknown as typeof app;
});

afterAll(async () => {
  await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
});

beforeEach(async () => {
  getDb().prepare('DELETE FROM attachments').run();
  await fs.rm(attachmentRoot(), { recursive: true, force: true }).catch(() => undefined);
});

describe('F2 authentication and CSRF', () => {
  it('rejects unauthenticated access on all four endpoints', async () => {
    const noCookie = async (pathname: string, init: RequestInit = {}) => {
      const headers = new Headers(init.headers);
      headers.set('host', 'mothership.test');
      return app.request(`http://mothership.test${pathname}`, { ...init, headers });
    };

    expect(
      (
        await noCookie(`/api/v1/sessions/${sessionId}/attachments`, {
          method: 'POST',
          body: uploadForm({ name: 'a.txt', bytes: Buffer.from('a') }),
        })
      ).status,
    ).toBe(401);
    expect((await noCookie('/api/v1/attachments/x')).status).toBe(401);
    expect((await noCookie('/api/v1/attachments/x/raw')).status).toBe(401);
    expect((await noCookie('/api/v1/attachments/x', { method: 'DELETE' })).status).toBe(401);
  });

  it('rejects a cross-origin upload', async () => {
    const response = await api(`/api/v1/sessions/${sessionId}/attachments`, {
      method: 'POST',
      body: uploadForm({ name: 'a.txt', bytes: Buffer.from('a') }),
      headers: { origin: 'http://evil.example', 'x-forwarded-for': '10.99.0.1' },
    });

    expect(response.status).toBe(403);
  });
});

describe('F2 happy path', () => {
  it('uploads, reads metadata, serves raw content and deletes a text attachment', async () => {
    const created = await upload(
      sessionId,
      { name: 'PLAN.md', bytes: Buffer.from('# Plan\n\n- [ ] task\n') },
      'text',
    );
    expect(created.status).toBe(201);

    const metadata = (await created.json()) as Record<string, unknown>;
    expect(metadata).toMatchObject({
      session_id: sessionId,
      original_name: 'PLAN.md',
      media_type: 'text/markdown',
      kind: 'text',
      status: 'ready',
    });
    expect(metadata).not.toHaveProperty('storage_key');
    expect(JSON.stringify(metadata)).not.toContain(config.dataDir);

    const id = metadata.id as string;

    const fetched = await api(`/api/v1/attachments/${id}`);
    expect(fetched.status).toBe(200);
    expect(((await fetched.json()) as { id: string }).id).toBe(id);

    const raw = await api(`/api/v1/attachments/${id}/raw`);
    expect(raw.status).toBe(200);
    expect(raw.headers.get('content-type')).toBe('text/markdown');
    expect(raw.headers.get('x-content-type-options')).toBe('nosniff');
    expect(raw.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
    expect(raw.headers.get('content-disposition')).toBe('attachment; filename="PLAN.md"');
    expect(await raw.text()).toBe('# Plan\n\n- [ ] task\n');

    const removed = await api(`/api/v1/attachments/${id}`, { method: 'DELETE' });
    expect(removed.status).toBe(200);
    expect(await removed.json()).toEqual({ deleted: true, id });

    expect((await api(`/api/v1/attachments/${id}`)).status).toBe(404);
    await expect(fs.stat(path.join(attachmentRoot(), sessionId, id))).rejects.toThrow();
  });

  it('accepts PNG, JPEG and WebP images and serves them inline', async () => {
    for (const [name, bytes] of [
      ['shot.png', PNG_BYTES],
      ['shot.jpg', JPEG_BYTES],
      ['shot.webp', WEBP_BYTES],
    ] as const) {
      const response = await upload(sessionId, { name, bytes, type: 'image/png' });
      expect(response.status, name).toBe(201);

      // F3: every image is normalized to a metadata-free PNG preview.
      const metadata = (await response.json()) as {
        id: string;
        media_type: string;
        derived: { width?: number; height?: number; preview?: string };
      };
      expect(metadata.media_type).toBe('image/png');
      expect(metadata.derived.preview).toBe('preview');
      expect(metadata.derived.width).toBeGreaterThan(0);

      const raw = await api(`/api/v1/attachments/${metadata.id}/raw`);
      expect(raw.status).toBe(200);
      expect(raw.headers.get('content-type')).toBe('image/png');
      expect(raw.headers.get('content-disposition')).toBe(`inline; filename="${name}"`);
    }
  });
});

describe('F2 ownership', () => {
  it('answers 404 (never 403) for a foreign or missing attachment', async () => {
    const created = await upload(sessionId, { name: 'private.md', bytes: Buffer.from('secret') });
    const id = ((await created.json()) as { id: string }).id;

    expect((await api('/api/v1/attachments/does-not-exist')).status).toBe(404);
    expect((await api('/api/v1/attachments/does-not-exist/raw')).status).toBe(404);
    expect((await api('/api/v1/attachments/does-not-exist', { method: 'DELETE' })).status).toBe(
      404,
    );

    // Soft-deleted session hides its attachments.
    getDb()
      .prepare('UPDATE sessions SET deleted_at = ? WHERE id = ?')
      .run(new Date().toISOString(), sessionId);
    expect((await api(`/api/v1/attachments/${id}`)).status).toBe(404);
    expect((await api(`/api/v1/attachments/${id}/raw`)).status).toBe(404);
    getDb().prepare('UPDATE sessions SET deleted_at = NULL WHERE id = ?').run(sessionId);

    // Another *active* session accepts its own upload — ownership is per session.
    expect(
      (await upload(otherSessionId, { name: 'ok.txt', bytes: Buffer.from('ok') })).status,
    ).toBe(201);
  });

  it('answers 404 for uploads to a missing or soft-deleted session', async () => {
    const missing = await upload(randomUUID(), { name: 'ok.txt', bytes: Buffer.from('ok') });
    expect(missing.status).toBe(404);
    expect(((await missing.json()) as { error: { code: string } }).error.code).toBe('NOT_FOUND');

    // Even a malformed file aimed at a missing session is `404`, not `400`.
    const missingBad = await upload(randomUUID(), { name: 'x.svg', bytes: Buffer.from('data') });
    expect(missingBad.status).toBe(404);

    getDb()
      .prepare('UPDATE sessions SET deleted_at = ? WHERE id = ?')
      .run(new Date().toISOString(), otherSessionId);

    const deleted = await upload(otherSessionId, { name: 'ok.txt', bytes: Buffer.from('ok') });
    expect(deleted.status).toBe(404);
    expect(((await deleted.json()) as { error: { code: string } }).error.code).toBe('NOT_FOUND');

    getDb().prepare('UPDATE sessions SET deleted_at = NULL WHERE id = ?').run(otherSessionId);
  });
});

describe('F2 validation and security rejections', () => {
  it('rejects unsupported extensions', async () => {
    for (const name of ['x.svg', 'x.html', 'x.pdf', 'x.zip']) {
      const response = await upload(sessionId, { name, bytes: Buffer.from('data') });
      expect(response.status, name).toBe(400);
      const body = (await response.json()) as { error: { code: string } };
      expect(body.error.code).toBe('VALIDATION_ERROR');
    }
  });

  it('accepts a valid XML upload under .xml and rejects it elsewhere', async () => {
    const xml = '<?xml version="1.0" encoding="UTF-8"?><root><ok/></root>';

    const created = await upload(sessionId, { name: 'config.xml', bytes: Buffer.from(xml) });
    expect(created.status).toBe(201);

    const metadata = (await created.json()) as { id: string; media_type: string; kind: string };
    expect(metadata.kind).toBe('text');
    expect(metadata.media_type).toBe('text/plain');

    const raw = await api(`/api/v1/attachments/${metadata.id}/raw`);
    expect(raw.status).toBe(200);
    expect(raw.headers.get('content-type')).toBe('text/plain');
    expect(raw.headers.get('x-content-type-options')).toBe('nosniff');
    expect(raw.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
    expect(raw.headers.get('content-disposition')).toBe('attachment; filename="config.xml"');
    expect(await raw.text()).toBe(xml);

    // The same declaration under .txt is still a disguised binary.
    const asTxt = await upload(sessionId, { name: 'config.txt', bytes: Buffer.from(xml) });
    expect(asTxt.status).toBe(400);

    // Binary content with an .xml extension is rejected.
    const binaryXml = await upload(sessionId, { name: 'bin.xml', bytes: PNG_BYTES });
    expect(binaryXml.status).toBe(400);

    // XML with a NUL byte is still rejected by the text check.
    const nulXml = await upload(sessionId, {
      name: 'nul.xml',
      bytes: Buffer.from('<?xml version="1.0"?><a>\u0000</a>'),
    });
    expect(nulXml.status).toBe(400);
  });

  it('rejects a chunked upload that exceeds the outer bound with 413', async () => {
    // No Content-Length: the bound must be enforced while streaming.
    const boundary = '----mothership-chunked';
    const head = Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="big.txt"\r\nContent-Type: text/plain\r\n\r\n`,
    );
    const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
    const body = Buffer.concat([head, Buffer.alloc(MAX_UPLOAD_REQUEST_BYTES + 1024, 0x61), tail]);

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const step = 64 * 1024;
        for (let offset = 0; offset < body.byteLength; offset += step) {
          controller.enqueue(new Uint8Array(body.subarray(offset, offset + step)));
        }
        controller.close();
      },
    });

    const headers = new Headers({
      cookie,
      host: 'mothership.test',
      origin: 'http://mothership.test',
      'content-type': `multipart/form-data; boundary=${boundary}`,
      'x-forwarded-for': '10.77.0.9',
    });

    const request = new Request(`http://mothership.test/api/v1/sessions/${sessionId}/attachments`, {
      method: 'POST',
      body: stream,
      headers,
      duplex: 'half',
    } as RequestInit);

    const response = await app.request(request);
    expect(response.status).toBe(413);

    const payload = (await response.json()) as { error: { code: string } };
    expect(payload.error.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('serves an attachment with a Unicode filename without throwing', async () => {
    const name = 'résumé-✓.txt';
    const created = await upload(sessionId, { name, bytes: Buffer.from('unicode name') });
    expect(created.status).toBe(201);

    const metadata = (await created.json()) as { id: string; original_name: string };
    expect(metadata.original_name).toBe(name);

    const raw = await api(`/api/v1/attachments/${metadata.id}/raw`);
    expect(raw.status).toBe(200);

    const disposition = raw.headers.get('content-disposition') ?? '';
    expect(disposition).toMatch(/^attachment; filename="[\x20-\x7e]+"/);
    expect(disposition).toContain("filename*=UTF-8''");
    expect(disposition).toContain(encodeURIComponent(name).replace('%20', '%20').slice(0, 4));
    expect(await raw.text()).toBe('unicode name');
  });

  it('rejects a binary disguised as text', async () => {
    // A real PNG renamed to .txt must be caught by magic bytes.
    const pngAsText = await upload(sessionId, { name: 'not-text.txt', bytes: PNG_BYTES });
    expect(pngAsText.status).toBe(400);
    expect(((await pngAsText.json()) as { error: { code: string } }).error.code).toBe(
      'VALIDATION_ERROR',
    );

    // A zip signature renamed to .md.
    const zipAsText = await upload(sessionId, {
      name: 'not-text.md',
      bytes: Buffer.from('PK\u0003\u0004zipdata'),
    });
    expect(zipAsText.status).toBe(400);

    // NUL bytes are binary even without a known signature.
    const nulText = await upload(sessionId, {
      name: 'nul.txt',
      bytes: Buffer.from('hello\u0000world'),
    });
    expect(nulText.status).toBe(400);

    // Invalid UTF-8.
    const badUtf8 = await upload(sessionId, {
      name: 'bad.txt',
      bytes: Buffer.from([0xff, 0xfe, 0xfd]),
    });
    expect(badUtf8.status).toBe(400);
  });

  it('rejects HTML or EXE disguised as an image', async () => {
    const htmlAsPng = await upload(sessionId, {
      name: 'evil.png',
      bytes: Buffer.from('<html><script>alert(1)</script></html>'),
    });
    expect(htmlAsPng.status).toBe(400);

    const exeAsPng = await upload(sessionId, {
      name: 'evil.png',
      bytes: Buffer.from('MZ\u0090\u0000\u0003\u0000\u0000\u0000exe'),
    });
    expect(exeAsPng.status).toBe(400);

    // PNG content with a .jpg extension is a mismatch.
    const mismatch = await upload(sessionId, { name: 'wrong.jpg', bytes: PNG_BYTES });
    expect(mismatch.status).toBe(400);
  });

  it('rejects an empty upload, a missing file and an unknown kind', async () => {
    expect((await upload(sessionId, { name: 'empty.txt', bytes: Buffer.alloc(0) })).status).toBe(
      400,
    );

    const noFile = new FormData();
    noFile.set('kind', 'text');
    const missing = await api(`/api/v1/sessions/${sessionId}/attachments`, {
      method: 'POST',
      body: noFile,
    });
    expect(missing.status).toBe(400);

    expect(
      (await upload(sessionId, { name: 'ok.txt', bytes: Buffer.from('ok') }, 'video')).status,
    ).toBe(400);
  });

  it('rejects an oversized text file with 400 and an oversized image with 413', async () => {
    const bigText = Buffer.alloc(2 * 1024 * 1024 + 10, 0x61);
    const textResponse = await upload(sessionId, { name: 'big.txt', bytes: bigText });
    expect(textResponse.status).toBe(400);
    expect(((await textResponse.json()) as { error: { code: string } }).error.code).toBe(
      'VALIDATION_ERROR',
    );

    const bigImage = Buffer.concat([PNG_BYTES, Buffer.alloc(10 * 1024 * 1024, 0)]);
    const imageResponse = await upload(sessionId, { name: 'big.png', bytes: bigImage });
    expect(imageResponse.status).toBe(413);
    const body = (await imageResponse.json()) as { error: { code: string } };
    expect(body.error.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('returns the standard JSON envelope for an oversized request body', async () => {
    const huge = Buffer.alloc(MAX_UPLOAD_REQUEST_BYTES + 1024, 0x61);
    const response = await upload(sessionId, { name: 'huge.txt', bytes: huge });
    expect(response.status).toBe(413);

    const body = (await response.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe('PAYLOAD_TOO_LARGE');
    expect(typeof body.error.message).toBe('string');
  });

  it('enforces the 100 MB session quota with 409', async () => {
    // Seed the quota directly so the test does not upload 100 MB.
    const db = getDb();
    const insert = db.prepare(
      `INSERT INTO attachments (id, session_id, workspace_id, original_name, media_type, size_bytes, kind, storage_key, status)
       VALUES (?, ?, ?, 'filler.txt', 'text/plain', ?, 'text', ?, 'ready')`,
    );
    insert.run(randomUUID(), sessionId, workspaceId, 100 * 1024 * 1024 - 5, `${sessionId}/filler`);

    const response = await upload(sessionId, {
      name: 'over.txt',
      bytes: Buffer.from('more than five bytes'),
    });
    expect(response.status).toBe(409);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe('CONFLICT');
  });

  it('returns 409 on /raw while processing or failed', async () => {
    for (const status of ['processing', 'failed'] as const) {
      const created = await createAttachment({
        session_id: sessionId,
        original_name: 'pending.txt',
        media_type: 'text/plain',
        kind: 'text',
        bytes: Buffer.from('pending'),
        status,
      });

      const raw = await api(`/api/v1/attachments/${created.id}/raw`);
      expect(raw.status, status).toBe(409);
      expect(((await raw.json()) as { error: { code: string } }).error.code).toBe('CONFLICT');
    }
  });

  it('rate-limits the 11th upload in a minute with 429', async () => {
    const ip = '10.42.0.1';
    let last: Response | null = null;

    for (let attempt = 0; attempt < 11; attempt += 1) {
      last = await upload(
        sessionId,
        { name: `f${attempt}.txt`, bytes: Buffer.from(`file ${attempt}`) },
        undefined,
        { 'x-forwarded-for': ip },
      );
    }

    expect(last?.status).toBe(429);
    expect(((await last!.json()) as { error: { code: string } }).error.code).toBe('RATE_LIMITED');
  });
});

describe('F3 normalization through the endpoints', () => {
  it('normalizes an oversized EXIF-laden image and serves the sanitized preview', async () => {
    const source = await sharp({
      create: { width: 2400, height: 1800, channels: 3, background: { r: 90, g: 20, b: 30 } },
    })
      .withExifMerge({ IFD0: { ImageDescription: 'SECRET-ROUTE-EXIF' } })
      .jpeg()
      .toBuffer();

    const response = await upload(sessionId, {
      name: 'photo.jpg',
      bytes: source,
      type: 'image/jpeg',
    });
    expect(response.status).toBe(201);

    const metadata = (await response.json()) as {
      id: string;
      media_type: string;
      derived: { width: number; height: number; preview: string };
    };

    expect(metadata.derived.width).toBeLessThanOrEqual(ATTACHMENT_LIMITS.maxImageDimension);
    expect(metadata.derived.height).toBeLessThanOrEqual(ATTACHMENT_LIMITS.maxImageDimension);
    expect(metadata.derived.preview).toBe('preview');
    expect(metadata.media_type).toBe('image/png');

    const raw = await api(`/api/v1/attachments/${metadata.id}/raw`);
    expect(raw.status).toBe(200);
    expect(raw.headers.get('content-type')).toBe('image/png');
    expect(raw.headers.get('x-content-type-options')).toBe('nosniff');
    expect(raw.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
    expect(raw.headers.get('content-disposition')).toBe('inline; filename="photo.jpg"');

    const served = Buffer.from(await raw.arrayBuffer());
    const meta = await sharp(served).metadata();
    expect(meta.exif).toBeUndefined();
    expect(meta.width).toBe(1568);
    expect(meta.height).toBe(1176);
    expect(served.includes(Buffer.from('SECRET-ROUTE-EXIF'))).toBe(false);
  });

  it('rejects a corrupt PNG with 400, not 201', async () => {
    const corrupt = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(128, 0x42),
    ]);

    const response = await upload(sessionId, { name: 'broken.png', bytes: corrupt });
    expect(response.status).toBe(400);

    const body = (await response.json()) as { error: { code: string } };
    expect(body.error.code).toBe('VALIDATION_ERROR');

    // Nothing was left behind.
    const rows = getDb().prepare('SELECT COUNT(*) AS n FROM attachments').get() as { n: number };
    expect(rows.n).toBe(0);
  });

  it('truncates a large text file and reports it explicitly', async () => {
    const big = 'x'.repeat(ATTACHMENT_LIMITS.maxExtractedTextChars + 5000);
    const response = await upload(sessionId, { name: 'long.txt', bytes: Buffer.from(big) });
    expect(response.status).toBe(201);

    const metadata = (await response.json()) as {
      derived: { truncated: boolean; characters: number; originalCharacters: number };
    };

    expect(metadata.derived.truncated).toBe(true);
    expect(metadata.derived.characters).toBe(ATTACHMENT_LIMITS.maxExtractedTextChars);
    expect(metadata.derived.characters).toBeLessThan(metadata.derived.originalCharacters);
  });
});

describe('F6 session detail lists attachments', () => {
  it("includes only this session's attachments, without storage_key or DATA_DIR", async () => {
    const mine = await upload(sessionId, { name: 'mine.txt', bytes: Buffer.from('mine') });
    const mineId = ((await mine.json()) as { id: string }).id;

    const theirs = await upload(otherSessionId, {
      name: 'theirs.txt',
      bytes: Buffer.from('theirs'),
    });
    const theirsId = ((await theirs.json()) as { id: string }).id;

    const detail = await api(`/api/v1/sessions/${sessionId}`);
    expect(detail.status).toBe(200);

    const body = (await detail.json()) as {
      attachments: Array<Record<string, unknown>>;
    };

    expect(body.attachments.map((a) => a.id)).toEqual([mineId]);
    expect(body.attachments.map((a) => a.id)).not.toContain(theirsId);
    expect(JSON.stringify(body.attachments)).not.toContain('storage_key');
    expect(JSON.stringify(body.attachments)).not.toContain(config.dataDir);

    const otherDetail = await api(`/api/v1/sessions/${otherSessionId}`);
    const otherBody = (await otherDetail.json()) as { attachments: Array<{ id: string }> };
    expect(otherBody.attachments.map((a) => a.id)).toEqual([theirsId]);
  });
});

describe('F7 lifecycle management', () => {
  it('DELETE /api/v1/sessions/:id purges the session attachments and disk tree', async () => {
    const meta = (await (
      await upload(sessionId, { name: 'gone.txt', bytes: Buffer.from('gone') })
    ).json()) as { id: string };
    const id = meta.id;

    const sessionDir = path.join(attachmentRoot(), sessionId);
    await expect(fs.stat(path.join(sessionDir, id))).resolves.toBeTruthy();

    const response = await api(`/api/v1/sessions/${sessionId}`, { method: 'DELETE' });
    expect(response.status).toBe(200);

    const rows = getDb()
      .prepare('SELECT COUNT(*) AS n FROM attachments WHERE session_id = ?')
      .get(sessionId) as { n: number };
    expect(rows.n).toBe(0);
    await expect(fs.stat(sessionDir)).rejects.toThrow();

    // Restore an active session so later tests in this file still work.
    getDb().prepare('UPDATE sessions SET deleted_at = NULL WHERE id = ?').run(sessionId);
  });

  it('DELETE /api/v1/workspaces/:id purges attachments across its sessions only', async () => {
    const otherWorkspace = randomUUID();
    insertWorkspace({
      id: otherWorkspace,
      name: 'keep-me',
      slug: 'keep-me',
      repo_url: 'https://github.com/fixture/keep-me',
      default_branch: 'main',
      local_path: path.join(config.workspacesDir, 'keep-me'),
      github_pat_encrypted: null,
      default_permission_mode: 'workspace_jail',
      has_plan_md: false,
    });
    const keptSession = randomUUID();
    insertSession({
      id: keptSession,
      workspace_id: otherWorkspace,
      kind: 'code',
      provider_id: 'prov_fireworks',
      title: 'kept',
      model_id: 'accounts/fireworks/models/deepseek-v3p1',
      mode: 'build',
      reasoning_effort: 'max',
      permission_mode: 'workspace_jail',
    });

    const doomed = (await (
      await upload(sessionId, { name: 'doomed.txt', bytes: Buffer.from('d') })
    ).json()) as { id: string };
    const kept = (await (
      await upload(keptSession, { name: 'kept.txt', bytes: Buffer.from('k') })
    ).json()) as { id: string };

    const response = await api(`/api/v1/workspaces/${workspaceId}`, { method: 'DELETE' });
    expect(response.status).toBe(200);

    const doomedRows = getDb()
      .prepare('SELECT COUNT(*) AS n FROM attachments WHERE id = ?')
      .get(doomed.id) as { n: number };
    expect(doomedRows.n).toBe(0);
    await expect(fs.stat(path.join(attachmentRoot(), sessionId))).rejects.toThrow();

    // The other workspace is untouched.
    const keptRows = getDb()
      .prepare('SELECT COUNT(*) AS n FROM attachments WHERE id = ?')
      .get(kept.id) as { n: number };
    expect(keptRows.n).toBe(1);
    await expect(fs.stat(path.join(attachmentRoot(), keptSession, kept.id))).resolves.toBeTruthy();

    getDb().prepare('UPDATE workspaces SET deleted_at = NULL WHERE id = ?').run(workspaceId);
    getDb().prepare('UPDATE sessions SET deleted_at = NULL WHERE id = ?').run(sessionId);
  });
});
