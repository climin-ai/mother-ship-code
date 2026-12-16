import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { ApiError } from '@mothership/shared';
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
  findActiveSession,
  findAttachmentInSession,
  findAttachmentOwned,
  insertAttachment,
  listAttachmentsForSession,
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
function requireActiveSession(sessionId: string, workspaceId?: string): string {
  const session = findActiveSession(sessionId);

  if (!session) {
    // Missing, soft-deleted session or soft-deleted workspace: one answer.
    throw new ApiError('NOT_FOUND', 'Session not found');
  }

  if (workspaceId !== undefined && workspaceId !== session.workspace_id) {
    // A workspace that does not own the session is indistinguishable from a
    // missing one — never confirm the session exists to a mismatched caller.
    throw new ApiError('NOT_FOUND', 'Session not found');
  }

  return session.workspace_id;
}

export interface CreateAttachmentInput {
  session_id: string;
  workspace_id?: string;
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
  const derivedJson = input.derived ? JSON.stringify(input.derived) : null;
  const status = input.status ?? 'ready';

  await fs.mkdir(directory, { recursive: true });

  const originalPath = path.join(directory, ORIGINAL_FILE);

  try {
    await fs.writeFile(originalPath, input.bytes, { flag: 'wx' });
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
      media_type: input.media_type,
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
  const originalPath = path.join(directory, ORIGINAL_FILE);

  await assertContainedFile(originalPath);

  const bytes = await fs.readFile(originalPath).catch(() => {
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

  updateAttachment({
    id: safeId,
    status: input.status,
    derived_json: input.derived ? JSON.stringify(input.derived) : row.derived_json,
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
  update: updateAttachmentStatus,
  bytes: sessionAttachmentBytes,
  delete: deleteAttachment,
  removeSessionFiles: removeSessionAttachmentFiles,
  toMetadata: toAttachmentMetadata,
};
