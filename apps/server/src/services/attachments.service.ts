import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import sharp, { type Metadata, type Sharp } from 'sharp';
import { fileTypeFromBuffer } from 'file-type';
import { ApiError, ATTACHMENT_LIMITS } from '@mothership/shared';
import {
  attachmentDerivedSchema,
  sanitizeAttachmentName,
  type AttachmentDerived,
  type AttachmentKind,
  type AttachmentMetadata,
  type AttachmentStatus,
} from '@mothership/shared';
import { config } from '../config.js';
import {
  deleteAttachmentRow,
  deleteAttachmentsForSession,
  deleteAttachmentsForWorkspace,
  failProcessingAttachments,
  findActiveSession,
  findAttachmentInSession,
  findAttachmentOwned,
  insertAttachment,
  listAllAttachments,
  listAllSessionIds,
  listAttachmentsForSession,
  listMessagePartsForSession,
  listReadyAttachmentsBefore,
  listSessionIdsForWorkspace,
  sumAttachmentBytesForSession,
  updateAttachment,
  type AttachmentRow,
} from '../db/queries.js';

/**
 * F1 — session-scoped attachment storage.
 *
 * Bytes live under `${DATA_DIR}/attachments/<session_id>/<attachment_id>/`,
 * completely outside `${WORKSPACES_DIR}`, so an attachment can never appear in
 * `git diff` or a pull request. The SQLite row is the metadata; this service is
 * the only code that touches the filesystem.
 *
 * Three rules hold on every path:
 *
 * 1. **Nothing user-supplied becomes a path.** The directory names are the
 *    validated `session_id` and a server-generated `attachment_id`; the files
 *    inside are server-controlled names (`original`, `preview`). The display
 *    name never reaches the filesystem.
 * 2. **Containment is checked against the real path.** A symlink inside the
 *    attachment root that points elsewhere is refused, following the same
 *    `realpath` discipline as the tool sandbox.
 * 3. **Ownership fails closed.** A cross-session, missing, soft-deleted session
 *    or soft-deleted workspace all answer `NOT_FOUND`, so an id from another
 *    session reveals nothing.
 */

/** Server-controlled filenames inside `<attachment_id>/`. */
const ORIGINAL_FILE = 'original';
const PREVIEW_FILE = 'preview';
/** F3: the bounded text artifact, written only when a file was truncated. */
const EXTRACTED_FILE = 'extracted';

/** Ids are UUIDs or slugs; anything else is rejected before touching disk. */
const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;

export function attachmentRoot(): string {
  return path.resolve(config.dataDir, 'attachments');
}

/** Resolve and validate an id that will become a path segment. */
function assertSafeId(value: string, field: 'session_id' | 'attachment_id'): string {
  if (typeof value !== 'string' || !SAFE_ID.test(value)) {
    throw new ApiError('VALIDATION_ERROR', `Invalid ${field}`, { field });
  }

  return value;
}

/**
 * Resolve the directory for one attachment and prove it is inside the root.
 *
 * `realpath` is used when the path exists; a not-yet-created directory is
 * checked lexically first and then created under a verified parent. A symlink
 * anywhere on the way is therefore caught.
 */
async function attachmentDirectory(sessionId: string, attachmentId: string): Promise<string> {
  const root = attachmentRoot();
  const directory = path.resolve(root, sessionId, attachmentId);

  const relative = path.relative(root, directory);

  if (relative.length === 0 || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new ApiError('SANDBOX_VIOLATION', 'Attachment path escapes the attachment store', {
      field: 'attachment_id',
    });
  }

  // If anything along the path exists as a symlink, realpath diverges from root.
  await fs.mkdir(root, { recursive: true });
  const realRoot = await fs.realpath(root);

  let realDirectory: string;
  try {
    realDirectory = await fs.realpath(directory);
  } catch {
    // Does not exist yet: verify the parent that will hold it.
    const parent = path.dirname(directory);
    let realParent: string;
    try {
      realParent = await fs.realpath(parent);
    } catch {
      realParent = path.join(realRoot, sessionId);
      await fs.mkdir(parent, { recursive: true });
      realParent = await fs.realpath(parent);
    }

    const parentRelative = path.relative(realRoot, realParent);
    if (parentRelative.startsWith('..') || path.isAbsolute(parentRelative)) {
      throw new ApiError('SANDBOX_VIOLATION', 'Attachment directory escapes the attachment store', {
        field: 'attachment_id',
      });
    }

    return directory;
  }

  const realRelative = path.relative(realRoot, realDirectory);
  if (realRelative.length === 0 || realRelative.startsWith('..') || path.isAbsolute(realRelative)) {
    throw new ApiError('SANDBOX_VIOLATION', 'Attachment directory escapes the attachment store', {
      field: 'attachment_id',
    });
  }

  return realDirectory;
}

/** Assert a concrete file is a regular file inside the attachment root. */
async function assertContainedFile(filePath: string): Promise<void> {
  const root = attachmentRoot();
  await fs.mkdir(root, { recursive: true });
  const realRoot = await fs.realpath(root);

  let realFile: string;
  try {
    realFile = await fs.realpath(filePath);
  } catch {
    throw new ApiError('NOT_FOUND', 'Attachment content is not available');
  }

  const relative = path.relative(realRoot, realFile);
  if (relative.length === 0 || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new ApiError('SANDBOX_VIOLATION', 'Attachment file escapes the attachment store');
  }

  const stats = await fs.stat(realFile).catch(() => null);
  if (!stats || !stats.isFile()) {
    throw new ApiError('NOT_FOUND', 'Attachment content is not available');
  }
}

function parseDerived(value: string | null): AttachmentDerived | null {
  if (!value) return null;

  try {
    const parsed = attachmentDerivedSchema.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * The public DTO. `storage_key` is deliberately dropped and no path is included:
 * this is the only shape that may leave the service.
 */
export function toAttachmentMetadata(row: AttachmentRow): AttachmentMetadata {
  return {
    id: row.id,
    session_id: row.session_id,
    original_name: row.original_name,
    media_type: row.media_type,
    size_bytes: row.size_bytes,
    kind: row.kind,
    status: row.status,
    derived: parseDerived(row.derived_json),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

/** Resolve an active session and assert the optional workspace pin matches. */
function requireActiveSession(sessionId: string, workspaceId?: string | null): string | null {
  const session = findActiveSession(sessionId);

  if (!session) {
    // Missing, soft-deleted session or soft-deleted workspace: one answer.
    throw new ApiError('NOT_FOUND', 'Session not found');
  }

  if (session.kind === 'chat') {
    if (workspaceId !== undefined && workspaceId !== null) {
      throw new ApiError('NOT_FOUND', 'Session not found');
    }
  } else if (workspaceId !== undefined && workspaceId !== session.workspace_id) {
    // A workspace that does not own the session is indistinguishable from a
    // missing one — never confirm the session exists to a mismatched caller.
    throw new ApiError('NOT_FOUND', 'Session not found');
  }

  return session.workspace_id;
}

/* ── F3: normalization ────────────────────────────────────────────────────── */

export interface NormalizedText {
  text: string;
  derived: AttachmentDerived;
  /** True when the text was cut to the canonical character bound. */
  truncated: boolean;
}

/**
 * F3: validate and bound a text attachment.
 *
 * Encoding is checked strictly (`fatal: true`), NUL bytes are refused, and the
 * `file-type` signature check allows only the XML declaration under `.xml`. The
 * text is then cut to `maxExtractedTextChars` on a **code-point boundary** — a
 * plain `slice` could split a surrogate pair and produce invalid UTF-16.
 */
export async function normalizeText(bytes: Buffer, extension: string): Promise<NormalizedText> {
  if (bytes.byteLength > ATTACHMENT_LIMITS.maxTextBytes) {
    throw new ApiError('VALIDATION_ERROR', 'Text attachments are limited to 2 MB', {
      max_bytes: ATTACHMENT_LIMITS.maxTextBytes,
    });
  }

  if (bytes.includes(0)) {
    throw new ApiError('VALIDATION_ERROR', 'The file contains binary data and is not valid text', {
      reason: 'binary',
    });
  }

  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new ApiError('VALIDATION_ERROR', 'The file is not valid UTF-8 text', {
      reason: 'encoding',
    });
  }

  const detected = await fileTypeFromBuffer(bytes);
  const isXmlText = extension === '.xml' && detected?.mime === 'application/xml';

  if (detected && !isXmlText) {
    throw new ApiError('VALIDATION_ERROR', 'The file contains binary data and is not valid text', {
      reason: 'binary',
      detected: detected.mime,
    });
  }

  const originalCharacters = Array.from(text).length;

  if (originalCharacters <= ATTACHMENT_LIMITS.maxExtractedTextChars) {
    return {
      text,
      truncated: false,
      derived: { truncated: false, characters: originalCharacters, originalCharacters },
    };
  }

  // `Array.from` iterates by code point, so the cut can never split a surrogate.
  const bounded = Array.from(text).slice(0, ATTACHMENT_LIMITS.maxExtractedTextChars).join('');

  return {
    text: bounded,
    truncated: true,
    derived: {
      truncated: true,
      characters: Array.from(bounded).length,
      originalCharacters,
    },
  };
}

export interface NormalizedImage {
  preview: Buffer;
  derived: AttachmentDerived;
  mediaType: string;
}

export interface NormalizeImageOptions {
  /** Test seam: shortens the processing timeout so the kill path is exercised. */
  timeoutMs?: number;
  /** Test seam: overrides the pixel ceiling. */
  maxPixels?: number;
}

/**
 * F3: decode, downscale and re-encode an image with no metadata.
 *
 * Three protections, in order:
 *
 * 1. **`limitInputPixels`** refuses a header that claims more pixels than the
 *    ceiling before any pixel buffer is allocated — the decompression-bomb
 *    guard. `sequentialRead` avoids holding every scanline at once.
 * 2. **`fit: 'inside'`, `withoutEnlargement: true`** caps the longest side at
 *    1568 px without upscaling a small image.
 * 3. **Re-encoding** drops EXIF, GPS, IPTC, XMP and comments: `sharp` copies
 *    metadata only when asked with `withMetadata()`, and we never ask.
 *
 * The whole pass races a hard timeout; a slow or stuck decode rejects.
 */
export async function normalizeImage(
  bytes: Buffer,
  options: NormalizeImageOptions = {},
): Promise<NormalizedImage> {
  if (bytes.byteLength > ATTACHMENT_LIMITS.maxImageBytes) {
    throw new ApiError('PAYLOAD_TOO_LARGE', 'Images are limited to 10 MB', {
      max_bytes: ATTACHMENT_LIMITS.maxImageBytes,
    });
  }

  const timeoutMs = options.timeoutMs ?? ATTACHMENT_LIMITS.imageProcessingTimeoutMs;
  const maxPixels = options.maxPixels ?? ATTACHMENT_LIMITS.maxImagePixels;

  const run = async (): Promise<NormalizedImage> => {
    let pipeline: Sharp;

    try {
      pipeline = sharp(bytes, {
        limitInputPixels: maxPixels,
        sequentialRead: true,
        failOn: 'error',
      });
    } catch {
      throw new ApiError('VALIDATION_ERROR', 'The image could not be decoded');
    }

    let metadata: Metadata;
    try {
      metadata = await pipeline.metadata();
    } catch {
      throw new ApiError('VALIDATION_ERROR', 'The image could not be decoded');
    }

    if (metadata.format !== 'png' && metadata.format !== 'jpeg' && metadata.format !== 'webp') {
      throw new ApiError('VALIDATION_ERROR', 'The image format is not supported');
    }

    if (metadata.width && metadata.height && metadata.width * metadata.height > maxPixels) {
      throw new ApiError(
        'VALIDATION_ERROR',
        'The image dimensions exceed the allowed pixel count',
        {
          max_pixels: maxPixels,
        },
      );
    }

    try {
      // `rotate()` auto-orients from EXIF *before* the metadata is dropped.
      const { data, info } = await sharp(bytes, {
        limitInputPixels: maxPixels,
        sequentialRead: true,
        failOn: 'error',
      })
        .rotate()
        .resize({
          width: ATTACHMENT_LIMITS.maxImageDimension,
          height: ATTACHMENT_LIMITS.maxImageDimension,
          fit: 'inside',
          withoutEnlargement: true,
        })
        .png({ compressionLevel: 9 })
        .toBuffer({ resolveWithObject: true });

      return {
        preview: data,
        mediaType: 'image/png',
        derived: { width: info.width, height: info.height, preview: PREVIEW_FILE },
      };
    } catch {
      throw new ApiError('VALIDATION_ERROR', 'The image could not be processed');
    }
  };

  let timer: NodeJS.Timeout | undefined;

  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new ApiError('CONFLICT', 'The image took too long to process', { reason: 'timeout' }));
    }, timeoutMs);
  });

  try {
    return await Promise.race([run(), timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export interface CreateAttachmentInput {
  session_id: string;
  workspace_id?: string | null;
  original_name: string;
  media_type: string;
  kind: AttachmentKind;
  /** Original bytes. The service owns the filename; the caller never supplies one. */
  bytes: Buffer;
  derived?: AttachmentDerived | null;
  status?: AttachmentStatus;
}

/**
 * Store an attachment: write the bytes, then the metadata row.
 *
 * If either step fails the other is undone, so a failed upload never leaves
 * orphaned bytes or a row pointing at nothing.
 */
export async function createAttachment(input: CreateAttachmentInput): Promise<AttachmentMetadata> {
  const sessionId = assertSafeId(input.session_id, 'session_id');
  const workspaceId = requireActiveSession(sessionId, input.workspace_id);

  const id = randomUUID();
  const directory = await attachmentDirectory(sessionId, id);
  const originalName = sanitizeAttachmentName(input.original_name);

  const storageKey = `${sessionId}/${id}`;

  /**
   * F3: normalize before anything is written as `ready`.
   *
   * Text is validated and bounded; an image is decoded, downscaled and
   * re-encoded without metadata. A normalization failure throws before a row or
   * a directory exists, so a rejected upload leaves nothing behind.
   */
  let derived = input.derived ?? null;
  let mediaType = input.media_type;
  let extractedText: string | null = null;
  let preview: Buffer | null = null;

  if (input.kind === 'text') {
    const extension = path.extname(originalName).toLowerCase();
    const normalized = await normalizeText(input.bytes, extension);
    derived = normalized.derived;
    if (normalized.truncated) extractedText = normalized.text;
  } else {
    const normalized = await normalizeImage(input.bytes);
    derived = normalized.derived;
    mediaType = normalized.mediaType;
    preview = normalized.preview;
  }

  const derivedJson = derived ? JSON.stringify(derived) : null;
  const status = input.status ?? 'ready';

  await fs.mkdir(directory, { recursive: true });

  const originalPath = path.join(directory, ORIGINAL_FILE);

  try {
    await fs.writeFile(originalPath, input.bytes, { flag: 'wx' });
    if (extractedText !== null) {
      await fs.writeFile(path.join(directory, EXTRACTED_FILE), extractedText, { flag: 'wx' });
    }
    if (preview) {
      await fs.writeFile(path.join(directory, PREVIEW_FILE), preview, { flag: 'wx' });
    }
  } catch {
    await fs.rm(directory, { recursive: true, force: true }).catch(() => undefined);
    throw new ApiError('CONFLICT', 'The attachment could not be stored');
  }

  try {
    insertAttachment({
      id,
      session_id: sessionId,
      workspace_id: workspaceId,
      original_name: originalName,
      media_type: mediaType,
      size_bytes: input.bytes.byteLength,
      kind: input.kind,
      storage_key: storageKey,
      derived_json: derivedJson,
      status,
    });
  } catch {
    // Roll the bytes back so a failed insert leaves nothing behind.
    await fs.rm(directory, { recursive: true, force: true }).catch(() => undefined);
    throw new ApiError('CONFLICT', 'The attachment record could not be saved');
  }

  const row = findAttachmentOwned(id);
  if (!row) {
    await fs.rm(directory, { recursive: true, force: true }).catch(() => undefined);
    throw new ApiError('CONFLICT', 'The attachment record could not be read back');
  }

  return toAttachmentMetadata(row);
}

/** Read metadata for an attachment owned by an active session and workspace. */
export function getAttachment(id: string): AttachmentMetadata {
  const safeId = assertSafeId(id, 'attachment_id');
  const row = findAttachmentOwned(safeId);

  if (!row) throw new ApiError('NOT_FOUND', 'Attachment not found');

  return toAttachmentMetadata(row);
}

/** Read metadata pinned to one session — a cross-session id is `NOT_FOUND`. */
export function getAttachmentInSession(sessionId: string, id: string): AttachmentMetadata {
  const safeSession = assertSafeId(sessionId, 'session_id');
  const safeId = assertSafeId(id, 'attachment_id');
  const row = findAttachmentInSession(safeSession, safeId);

  if (!row) throw new ApiError('NOT_FOUND', 'Attachment not found');

  return toAttachmentMetadata(row);
}

/** List a session's attachments, oldest first. */
export function listSessionAttachments(sessionId: string): AttachmentMetadata[] {
  const safeSession = assertSafeId(sessionId, 'session_id');
  requireActiveSession(safeSession);

  return listAttachmentsForSession(safeSession).map(toAttachmentMetadata);
}

/**
 * Read the stored original bytes.
 *
 * The row must exist and be `ready`; the file is re-checked for containment so
 * a symlink planted in the attachment directory cannot be read through.
 */
export async function readAttachmentBytes(
  sessionId: string,
  id: string,
): Promise<{ bytes: Buffer; metadata: AttachmentMetadata }> {
  const safeSession = assertSafeId(sessionId, 'session_id');
  const safeId = assertSafeId(id, 'attachment_id');
  const row = findAttachmentInSession(safeSession, safeId);

  if (!row) throw new ApiError('NOT_FOUND', 'Attachment not found');

  if (row.status !== 'ready') {
    throw new ApiError('CONFLICT', 'Attachment is not ready');
  }

  const directory = await attachmentDirectory(row.session_id, row.id);
  const originalPath = path.join(directory, ORIGINAL_FILE);

  await assertContainedFile(originalPath);

  const bytes = await fs.readFile(originalPath).catch(() => {
    throw new ApiError('NOT_FOUND', 'Attachment content is not available');
  });

  return { bytes, metadata: toAttachmentMetadata(row) };
}

/**
 * F2: read the stored original bytes by id alone.
 *
 * Used by `GET /api/v1/attachments/:id/raw`, where the caller knows only the id.
 * Ownership still comes from `findAttachmentOwned`, which joins the session and
 * workspace and requires both to be active, and the file is re-checked for
 * containment exactly as the session-pinned read does.
 */
export async function readAttachmentById(
  id: string,
): Promise<{ bytes: Buffer; metadata: AttachmentMetadata }> {
  const safeId = assertSafeId(id, 'attachment_id');
  const row = findAttachmentOwned(safeId);

  if (!row) throw new ApiError('NOT_FOUND', 'Attachment not found');

  if (row.status !== 'ready') {
    throw new ApiError('CONFLICT', 'Attachment is not ready');
  }

  const directory = await attachmentDirectory(row.session_id, row.id);

  /**
   * F3: an image is served from its normalized `preview` — downscaled and
   * stripped of metadata — never from the original bytes. Text serves the
   * original file.
   */
  const fileName = row.kind === 'image' ? PREVIEW_FILE : ORIGINAL_FILE;
  const filePath = path.join(directory, fileName);

  await assertContainedFile(filePath);

  const bytes = await fs.readFile(filePath).catch(() => {
    throw new ApiError('NOT_FOUND', 'Attachment content is not available');
  });

  return { bytes, metadata: toAttachmentMetadata(row) };
}

/**
 * F3: the bounded text of a text attachment, ready for the model pipeline.
 *
 * Returns the stored `extracted` artifact when the upload was truncated, and the
 * original text otherwise — so F4 never has to read unbounded raw bytes or
 * guess which file to open. The path is contained exactly like every other read.
 */
export async function readNormalizedText(
  sessionId: string,
  id: string,
): Promise<{ text: string; metadata: AttachmentMetadata }> {
  const safeSession = assertSafeId(sessionId, 'session_id');
  const safeId = assertSafeId(id, 'attachment_id');
  const row = findAttachmentInSession(safeSession, safeId);

  if (!row) throw new ApiError('NOT_FOUND', 'Attachment not found');

  if (row.kind !== 'text') {
    throw new ApiError('VALIDATION_ERROR', 'Attachment is not a text attachment');
  }

  if (row.status !== 'ready') {
    throw new ApiError('CONFLICT', 'Attachment is not ready');
  }

  const directory = await attachmentDirectory(row.session_id, row.id);
  const metadata = toAttachmentMetadata(row);
  const truncated = metadata.derived?.truncated === true;
  const filePath = path.join(directory, truncated ? EXTRACTED_FILE : ORIGINAL_FILE);

  await assertContainedFile(filePath);

  const bytes = await fs.readFile(filePath).catch(() => {
    throw new ApiError('NOT_FOUND', 'Attachment content is not available');
  });

  return { text: bytes.toString('utf8'), metadata };
}

/**
 * F4: the normalized preview of an image, pinned to one session.
 *
 * The chat pipeline never touches the original bytes: it reads the sanitized,
 * downscaled, metadata-free `preview`, and the session pin means an id from
 * another session cannot be resolved even if the caller supplies it.
 */
export async function readAttachmentPreviewInSession(
  sessionId: string,
  id: string,
): Promise<{ bytes: Buffer; metadata: AttachmentMetadata }> {
  const safeSession = assertSafeId(sessionId, 'session_id');
  const safeId = assertSafeId(id, 'attachment_id');
  const row = findAttachmentInSession(safeSession, safeId);

  if (!row) throw new ApiError('NOT_FOUND', 'Attachment not found');

  if (row.kind !== 'image') {
    throw new ApiError('VALIDATION_ERROR', 'Attachment is not an image');
  }

  if (row.status !== 'ready') {
    throw new ApiError('CONFLICT', 'Attachment is not ready');
  }

  const directory = await attachmentDirectory(row.session_id, row.id);
  const filePath = path.join(directory, PREVIEW_FILE);

  await assertContainedFile(filePath);

  const bytes = await fs.readFile(filePath).catch(() => {
    throw new ApiError('NOT_FOUND', 'Attachment content is not available');
  });

  return { bytes, metadata: toAttachmentMetadata(row) };
}

/** Update the processing outcome of an existing attachment. */
export function updateAttachmentStatus(
  sessionId: string,
  id: string,
  input: {
    status: AttachmentStatus;
    derived?: AttachmentDerived | null;
    media_type?: string;
    size_bytes?: number;
  },
): AttachmentMetadata {
  const safeSession = assertSafeId(sessionId, 'session_id');
  const safeId = assertSafeId(id, 'attachment_id');
  const row = findAttachmentInSession(safeSession, safeId);

  if (!row) throw new ApiError('NOT_FOUND', 'Attachment not found');

  // F3: an explicit `null` clears `derived_json`; `undefined` leaves it alone.
  const derivedJson =
    input.derived === undefined
      ? row.derived_json
      : input.derived === null
        ? null
        : JSON.stringify(input.derived);

  updateAttachment({
    id: safeId,
    status: input.status,
    derived_json: derivedJson,
    media_type: input.media_type ?? row.media_type,
    size_bytes: input.size_bytes ?? row.size_bytes,
  });

  const updated = findAttachmentOwned(safeId);
  if (!updated) throw new ApiError('NOT_FOUND', 'Attachment not found');

  return toAttachmentMetadata(updated);
}

/** Bytes already stored for a session (quota check). */
export function sessionAttachmentBytes(sessionId: string): number {
  const safeSession = assertSafeId(sessionId, 'session_id');
  requireActiveSession(safeSession);

  return sumAttachmentBytesForSession(safeSession);
}

/**
 * Delete one attachment: remove the row, then the directory.
 *
 * The row is deleted first so a crash between the two steps leaves an orphaned
 * directory (sweepable) rather than a row pointing at missing bytes.
 */
export async function deleteAttachment(sessionId: string, id: string): Promise<void> {
  const safeSession = assertSafeId(sessionId, 'session_id');
  const safeId = assertSafeId(id, 'attachment_id');
  const row = findAttachmentInSession(safeSession, safeId);

  if (!row) throw new ApiError('NOT_FOUND', 'Attachment not found');

  const directory = await attachmentDirectory(row.session_id, row.id);

  if (!deleteAttachmentRow(safeId)) {
    throw new ApiError('NOT_FOUND', 'Attachment not found');
  }

  await fs.rm(directory, { recursive: true, force: true }).catch(() => undefined);
}

/** Remove every attachment directory for a session (session/workspace deletion). */
export async function removeSessionAttachmentFiles(sessionId: string): Promise<void> {
  const safeSession = assertSafeId(sessionId, 'session_id');
  const root = attachmentRoot();
  const directory = path.resolve(root, safeSession);

  const relative = path.relative(root, directory);
  if (relative.length === 0 || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new ApiError('SANDBOX_VIOLATION', 'Attachment path escapes the attachment store');
  }

  await fs.rm(directory, { recursive: true, force: true }).catch(() => undefined);
}

/* ── F7: lifecycle ────────────────────────────────────────────────────────── */

/**
 * F7: remove one session's attachment rows and its directory tree.
 *
 * Called when a session (or its workspace) is deleted, and used by the sweeps.
 */
export async function removeSessionAttachments(sessionId: string): Promise<number> {
  const safeSession = assertSafeId(sessionId, 'session_id');
  const removed = deleteAttachmentsForSession(safeSession);
  await removeSessionAttachmentFiles(safeSession);
  return removed;
}

/** F7: remove every attachment belonging to a workspace's sessions. */
export async function removeWorkspaceAttachments(workspaceId: string): Promise<number> {
  const sessions = listSessionIdsForWorkspace(workspaceId);
  let removed = 0;

  for (const sessionId of sessions) {
    removed += await removeSessionAttachments(sessionId);
  }

  // Belt and braces: a row whose session was already gone is still cleared.
  removed += deleteAttachmentsForWorkspace(workspaceId);

  return removed;
}

/** Remove the directory of one attachment, ignoring a missing tree. */
async function removeAttachmentDirectory(sessionId: string, attachmentId: string): Promise<void> {
  const root = attachmentRoot();
  const directory = path.resolve(root, sessionId, attachmentId);
  const relative = path.relative(root, directory);

  if (relative.length === 0 || relative.startsWith('..') || path.isAbsolute(relative)) return;

  await fs.rm(directory, { recursive: true, force: true }).catch(() => undefined);

  // Clean the now-empty <session_id>/ directory, but never the root itself.
  await fs.rmdir(path.resolve(root, sessionId)).catch(() => undefined);
}

/**
 * F7 boot recovery: nothing can legitimately still be `processing` when the
 * process starts, so every such row is marked `failed`, its `derived_json`
 * cleared and its partial files removed.
 */
export async function recoverInterruptedAttachments(): Promise<number> {
  const rows = failProcessingAttachments(null);

  for (const row of rows) {
    await removeAttachmentDirectory(row.session_id, row.id);
  }

  return rows.length;
}

/** Does any persisted message in the session reference this attachment id? */
function isReferencedInMessages(sessionId: string, attachmentId: string): boolean {
  for (const parts of listMessagePartsForSession(sessionId)) {
    try {
      const parsed = JSON.parse(parts) as Array<{ type?: string; data?: { id?: string } }>;
      if (
        Array.isArray(parsed) &&
        parsed.some((part) => part?.type === 'data-attachment' && part.data?.id === attachmentId)
      ) {
        return true;
      }
    } catch {
      // A corrupt parts row cannot reference anything.
    }
  }

  return false;
}

export interface SweepOptions {
  /** Injectable clock for deterministic tests. */
  now?: number;
  /** Override the 24-hour retention window. */
  retentionMs?: number;
}

export interface SweepResult {
  failedProcessing: number;
  abandoned: number;
  orphanDirectories: number;
}

/**
 * F7: the 24-hour abandoned-upload sweep.
 *
 * A `ready` attachment older than the window is removed **only** when no
 * persisted message references it. A referenced attachment is kept forever; a
 * fresh unreferenced upload is kept until it ages out.
 */
export async function sweepAbandonedAttachments(options: SweepOptions = {}): Promise<number> {
  const now = options.now ?? Date.now();
  const retentionMs = options.retentionMs ?? ATTACHMENT_LIMITS.abandonedRetentionMs;
  const cutoff = new Date(now - retentionMs).toISOString();

  const candidates = listReadyAttachmentsBefore(cutoff);
  let removed = 0;

  for (const row of candidates) {
    if (isReferencedInMessages(row.session_id, row.id)) continue;

    deleteAttachmentRow(row.id);
    await removeAttachmentDirectory(row.session_id, row.id);
    removed += 1;
  }

  return removed;
}

/**
 * F7: remove attachment directories that no active row owns.
 *
 * Covers a session/workspace that was deleted, a row that was removed, and a
 * pre-send chip whose DELETE failed. Every directory name is validated and
 * contained under `attachmentRoot()` before anything is removed.
 */
export async function sweepOrphanAttachmentDirectories(): Promise<number> {
  const root = attachmentRoot();
  await fs.mkdir(root, { recursive: true });

  const sessions = new Map(listAllSessionIds().map((row) => [row.id, row.deleted_at]));
  const rows = new Set(listAllAttachments().map((row) => `${row.session_id}/${row.id}`));

  let removed = 0;

  for (const sessionEntry of await fs.readdir(root, { withFileTypes: true })) {
    if (!sessionEntry.isDirectory() || !SAFE_ID.test(sessionEntry.name)) continue;

    const sessionId = sessionEntry.name;
    const sessionDir = path.join(root, sessionId);

    // A soft-deleted or missing session owns nothing.
    const sessionActive = sessions.has(sessionId) && sessions.get(sessionId) === null;

    if (!sessionActive) {
      await fs.rm(sessionDir, { recursive: true, force: true }).catch(() => undefined);
      removed += 1;
      continue;
    }

    for (const attachmentEntry of await fs.readdir(sessionDir, { withFileTypes: true })) {
      if (!attachmentEntry.isDirectory() || !SAFE_ID.test(attachmentEntry.name)) continue;

      if (rows.has(`${sessionId}/${attachmentEntry.name}`)) continue;

      const directory = path.resolve(root, sessionId, attachmentEntry.name);
      const relative = path.relative(root, directory);
      if (relative.length === 0 || relative.startsWith('..') || path.isAbsolute(relative)) continue;

      await fs.rm(directory, { recursive: true, force: true }).catch(() => undefined);
      removed += 1;
    }

    await fs.rmdir(sessionDir).catch(() => undefined);
  }

  return removed;
}

/**
 * F7: one lifecycle pass — timed-out `processing` rows, the abandoned-upload
 * sweep and the orphan-directory sweep.
 */
export async function runAttachmentLifecycleSweep(
  options: SweepOptions = {},
): Promise<SweepResult> {
  const now = options.now ?? Date.now();
  const cutoff = new Date(now - ATTACHMENT_LIMITS.imageProcessingTimeoutMs).toISOString();

  const stale = failProcessingAttachments(cutoff);
  for (const row of stale) {
    await removeAttachmentDirectory(row.session_id, row.id);
  }

  const abandoned = await sweepAbandonedAttachments(options);
  const orphanDirectories = await sweepOrphanAttachmentDirectories();

  return { failedProcessing: stale.length, abandoned, orphanDirectories };
}

export const attachmentStorage = {
  ORIGINAL_FILE,
  PREVIEW_FILE,
  root: attachmentRoot,
  create: createAttachment,
  get: getAttachment,
  getInSession: getAttachmentInSession,
  list: listSessionAttachments,
  read: readAttachmentBytes,
  readById: readAttachmentById,
  readNormalizedText,
  readAttachmentPreviewInSession,
  update: updateAttachmentStatus,
  bytes: sessionAttachmentBytes,
  delete: deleteAttachment,
  removeSessionFiles: removeSessionAttachmentFiles,
  removeSession: removeSessionAttachments,
  removeWorkspace: removeWorkspaceAttachments,
  recover: recoverInterruptedAttachments,
  sweep: runAttachmentLifecycleSweep,
  toMetadata: toAttachmentMetadata,
};
