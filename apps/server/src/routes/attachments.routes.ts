import { Hono } from 'hono';
import { fileTypeFromBuffer } from 'file-type';
import {
  ApiError,
  ATTACHMENT_LIMITS,
  attachmentExtension,
  attachmentKindForName,
  attachmentKindSchema,
  sanitizeAttachmentName,
  type AttachmentKind,
} from '@mothership/shared';
import { requireAdmin } from '../auth/middleware.js';
import { heavyOperationRateLimit } from '../middleware/rate-limit.js';
import {
  createAttachment,
  deleteAttachment,
  getAttachment,
  readAttachmentById,
  sessionAttachmentBytes,
} from '../services/attachments.service.js';
import type { AttachmentMetadata } from '@mothership/shared';

/**
 * F2 — the authenticated attachment endpoints (docs/API.md §3.5.1).
 *
 * Every route is admin-only. Upload and delete additionally pass the global
 * same-origin guard; upload sits in the heavy rate-limit tier. Ownership is
 * resolved through the service, which joins `sessions` and `workspaces` and
 * requires both to be active, so a foreign or soft-deleted id answers `404` —
 * never `403`.
 */

/** The validated media type stored for a text upload. */
const TEXT_MEDIA_TYPES: Record<string, string> = {
  '.md': 'text/markdown',
  '.txt': 'text/plain',
  '.log': 'text/plain',
  '.ts': 'text/plain',
  '.tsx': 'text/plain',
  '.js': 'text/plain',
  '.py': 'text/plain',
  '.css': 'text/plain',
  '.json': 'application/json',
  '.csv': 'text/csv',
  '.yaml': 'text/plain',
  '.yml': 'text/plain',
  '.xml': 'text/plain',
};

/** The magic-byte media type each image extension must actually decode to. */
const IMAGE_MEDIA_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
};

/**
 * Outer request bound: a 10 MB image plus multipart framing. Caddy enforces the
 * same number at the edge (`Caddyfile` `request_body`).
 */
export const MAX_UPLOAD_REQUEST_BYTES = ATTACHMENT_LIMITS.maxImageBytes + 1024 * 1024;

const STRICT_RAW_CSP = "default-src 'none'; sandbox";

/** Printable ASCII only, so a header value can never carry a non-Latin1 byte. */
function toPrintableAscii(value: string): string {
  let result = '';

  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    result += code >= 0x20 && code <= 0x7e ? character : '_';
  }

  return result;
}

/**
 * A `Content-Disposition` value that cannot inject a header and cannot throw.
 *
 * HTTP header values are Latin-1, so a Unicode filename in the legacy
 * `filename="…"` parameter would make the response constructor throw a
 * `TypeError`. The legacy parameter is reduced to printable ASCII and, when the
 * name actually changed, an RFC 5987 `filename*=UTF-8''…` parameter carries the
 * real name so the browser still saves it correctly.
 */
function contentDisposition(kind: AttachmentKind, originalName: string): string {
  const safe = sanitizeAttachmentName(originalName).replace(/["\\]/g, '_');
  const type = kind === 'image' ? 'inline' : 'attachment';
  const ascii = toPrintableAscii(safe);

  if (ascii === safe) return `${type}; filename="${ascii}"`;

  const encoded = encodeURIComponent(safe).replace(
    /['()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );

  return `${type}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/**
 * Read the multipart body while enforcing the outer bound.
 *
 * `Content-Length` is checked first so an obviously oversized upload is refused
 * before a byte is read. A chunked request has no trustworthy length, so the
 * body is consumed **incrementally** and the reader is cancelled the moment the
 * accumulated total crosses the limit — an oversized chunked upload is never
 * buffered into memory.
 */
async function readBoundedForm(c: {
  req: {
    header: (name: string) => string | undefined;
    raw: { body: ReadableStream<Uint8Array> | null };
  };
}): Promise<FormData> {
  const declared = Number(c.req.header('content-length') ?? '0');

  if (Number.isFinite(declared) && declared > MAX_UPLOAD_REQUEST_BYTES) {
    throw new ApiError('PAYLOAD_TOO_LARGE', 'The upload exceeds the 10 MB attachment limit', {
      max_bytes: MAX_UPLOAD_REQUEST_BYTES,
    });
  }

  const stream = c.req.raw.body;
  const chunks: Uint8Array[] = [];
  let total = 0;

  if (stream) {
    const reader = stream.getReader();

    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;

        total += value.byteLength;

        if (total > MAX_UPLOAD_REQUEST_BYTES) {
          await reader.cancel().catch(() => undefined);
          throw new ApiError('PAYLOAD_TOO_LARGE', 'The upload exceeds the 10 MB attachment limit', {
            max_bytes: MAX_UPLOAD_REQUEST_BYTES,
          });
        }

        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
  }

  const buffer = Buffer.concat(chunks);

  try {
    return await new Response(buffer, {
      headers: {
        'content-type': c.req.header('content-type') ?? '',
      },
    }).formData();
  } catch {
    throw new ApiError('VALIDATION_ERROR', 'The upload is not valid multipart/form-data');
  }
}

/** Reject anything that is not valid UTF-8 text. */
function assertUtf8Text(bytes: Buffer): void {
  // A NUL byte is a binary marker even when the rest decodes as UTF-8.
  if (bytes.includes(0)) {
    throw new ApiError('VALIDATION_ERROR', 'The file contains binary data and is not valid text', {
      reason: 'binary',
    });
  }

  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new ApiError('VALIDATION_ERROR', 'The file is not valid UTF-8 text', {
      reason: 'encoding',
    });
  }
}

interface ValidatedUpload {
  kind: AttachmentKind;
  mediaType: string;
  bytes: Buffer;
}

/**
 * Validate one upload: extension → kind, then magic bytes.
 *
 * The extension decides the claimed kind; the bytes decide whether that claim is
 * true. A binary disguised as text, or HTML/EXE disguised as an image, is
 * refused here — the client's `Content-Type` is never trusted.
 */
async function validateUpload(
  fileName: string,
  bytes: Buffer,
  declaredKind?: AttachmentKind,
): Promise<ValidatedUpload> {
  const extension = attachmentExtension(fileName);
  const kind = attachmentKindForName(fileName);

  if (!kind) {
    throw new ApiError(
      'VALIDATION_ERROR',
      extension
        ? `Unsupported file type ${extension}`
        : 'The attachment needs a recognised file extension',
      { extension: extension || null },
    );
  }

  if (declaredKind && declaredKind !== kind) {
    throw new ApiError('VALIDATION_ERROR', `The file does not match the declared kind`, {
      kind: declaredKind,
    });
  }

  if (kind === 'text') {
    if (bytes.byteLength > ATTACHMENT_LIMITS.maxTextBytes) {
      throw new ApiError('VALIDATION_ERROR', 'Text attachments are limited to 2 MB', {
        max_bytes: ATTACHMENT_LIMITS.maxTextBytes,
      });
    }

    /**
     * `file-type` knows binary signatures; a match normally means this is not
     * text. F2-R1: an XML declaration (`<?xml …>`) is a legitimate text file that
     * `file-type` reports as `application/xml`, so that one signature is allowed
     * — and only under the `.xml` extension. The same bytes under `.txt` or `.md`
     * stay rejected, and the UTF-8 / NUL check below still runs.
     */
    const detected = await fileTypeFromBuffer(bytes);
    const isXmlText = extension === '.xml' && detected?.mime === 'application/xml';

    if (detected && !isXmlText) {
      throw new ApiError(
        'VALIDATION_ERROR',
        'The file contains binary data and is not valid text',
        {
          reason: 'binary',
          detected: detected.mime,
        },
      );
    }

    assertUtf8Text(bytes);

    const mediaType = TEXT_MEDIA_TYPES[extension] ?? 'text/plain';
    return { kind, mediaType, bytes };
  }

  // Images.
  if (bytes.byteLength > ATTACHMENT_LIMITS.maxImageBytes) {
    throw new ApiError('PAYLOAD_TOO_LARGE', 'Images are limited to 10 MB', {
      max_bytes: ATTACHMENT_LIMITS.maxImageBytes,
    });
  }

  const expected = IMAGE_MEDIA_TYPES[extension];
  const detected = await fileTypeFromBuffer(bytes);

  if (!detected || !expected || detected.mime !== expected) {
    throw new ApiError('VALIDATION_ERROR', 'The image content does not match its extension', {
      expected: expected ?? null,
      detected: detected?.mime ?? null,
    });
  }

  return { kind, mediaType: expected, bytes };
}

export function createAttachmentRoutes(): Hono {
  const attachments = new Hono();

  attachments.use('*', requireAdmin);

  // ── POST /api/v1/sessions/:id/attachments ──────────────────────────────────
  attachments.post('/sessions/:id/attachments', heavyOperationRateLimit, async (c) => {
    const sessionId = c.req.param('id');

    /**
     * F2-R2b: prove the session exists and is active **before** reading the
     * body. A malformed upload aimed at a missing or soft-deleted session must
     * answer `404`, not `400`.
     */
    const used = sessionAttachmentBytes(sessionId);

    const form = await readBoundedForm(c);

    const file = form.get('file');

    if (!(file instanceof File)) {
      throw new ApiError('VALIDATION_ERROR', 'A file field is required');
    }

    if (file.size === 0) {
      throw new ApiError('VALIDATION_ERROR', 'The file is empty');
    }

    const rawKind = form.get('kind');
    let declaredKind: AttachmentKind | undefined;

    if (rawKind !== null && rawKind !== '') {
      const parsed = attachmentKindSchema.safeParse(rawKind);
      if (!parsed.success) {
        throw new ApiError('VALIDATION_ERROR', 'Unknown attachment kind');
      }
      declaredKind = parsed.data;
    }

    const bytes = Buffer.from(await file.arrayBuffer());
    const validated = await validateUpload(file.name, bytes, declaredKind);

    if (used + validated.bytes.byteLength > ATTACHMENT_LIMITS.maxSessionBytes) {
      throw new ApiError('CONFLICT', 'This session has reached its 100 MB attachment quota', {
        limit_bytes: ATTACHMENT_LIMITS.maxSessionBytes,
      });
    }

    const metadata = await createAttachment({
      session_id: sessionId,
      original_name: file.name,
      media_type: validated.mediaType,
      kind: validated.kind,
      bytes: validated.bytes,
    });

    return c.json(metadata, 201);
  });

  // ── GET /api/v1/attachments/:id ───────────────────────────────────────────
  attachments.get('/attachments/:id', (c) => c.json(getAttachment(c.req.param('id'))));

  // ── GET /api/v1/attachments/:id/raw ───────────────────────────────────────
  attachments.get('/attachments/:id/raw', async (c) => {
    const { bytes, metadata } = await readAttachmentById(c.req.param('id'));

    return c.body(new Uint8Array(bytes), 200, {
      'Content-Type': metadata.media_type,
      'X-Content-Type-Options': 'nosniff',
      // The route owns its CSP; app.ts preserves a route-level value.
      'Content-Security-Policy': STRICT_RAW_CSP,
      'Content-Disposition': contentDisposition(metadata.kind, metadata.original_name),
      'Cache-Control': 'no-store',
    });
  });

  // ── DELETE /api/v1/attachments/:id ────────────────────────────────────────
  attachments.delete('/attachments/:id', async (c) => {
    const id = c.req.param('id');
    const metadata = getAttachment(id);

    await deleteAttachment(metadata.session_id, id);

    return c.json({ deleted: true, id });
  });

  return attachments;
}

/** Re-exported for tests that assert the DTO shape. */
export type { AttachmentMetadata };
