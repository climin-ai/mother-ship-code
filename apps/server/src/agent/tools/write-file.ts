import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import {
  ApiError,
  workspaceSlugSchema,
  writeFileArgsSchema,
  type ToolResult,
} from '@mothership/shared';
import { config } from '../../config.js';
import { allowedRoots, assertNotProtected, type SandboxContext } from './sandbox.js';

type FileHandle = Awaited<ReturnType<typeof fs.open>>;
type WriteOutcome =
  { kind: 'written'; relative: string; existed: boolean; bytes: number } | { kind: 'directory' };

const O = fsSync.constants;
const NO_FOLLOW = O.O_NOFOLLOW ?? 0;
const NON_BLOCK = O.O_NONBLOCK ?? 0;
const DIRECTORY_FLAGS = O.O_RDONLY | O.O_DIRECTORY | NO_FOLLOW;
const CREATE_FLAGS = O.O_WRONLY | O.O_CREAT | O.O_EXCL | NO_FOLLOW | NON_BLOCK;
const EXISTING_FLAGS = O.O_WRONLY | NO_FOLLOW | NON_BLOCK;

function violation(message: string): ApiError {
  return new ApiError('SANDBOX_VIOLATION', message);
}

function safeWriteError(displayPath: string): ApiError {
  return new ApiError('VALIDATION_ERROR', `Unable to write file: ${displayPath}`);
}

const CREATED_ARTIFACT_NOTE =
  'a newly created file may remain because ownership-safe cleanup is unavailable';

function createdWriteError(displayPath: string): ApiError {
  return new ApiError(
    'VALIDATION_ERROR',
    `Unable to write file: ${displayPath}; ${CREATED_ARTIFACT_NOTE}`,
  );
}

function errorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

function isInside(root: string, candidate: string): boolean {
  if (candidate === root) return true;
  return candidate.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
}

/**
 * Address a child entry through an already-open directory descriptor.
 *
 * The pathname is only a Linux procfs handle to the validated parent inode; a
 * concurrent rename or symlink swap of the original parent pathname cannot
 * redirect the final open to another directory.
 */
function anchoredChildPath(parent: FileHandle, name: string): string {
  return `/proc/self/fd/${parent.fd}/${name}`;
}

interface DirectoryIdentity {
  dev: number;
  ino: number;
}

interface DirectoryMessages {
  missing: string;
  symlink: string;
  identity: string;
}

const WORKSPACES_ROOT_MESSAGES: DirectoryMessages = {
  missing: 'Workspaces root is not accessible',
  symlink: 'Workspaces root is not accessible',
  identity: 'Workspaces root identity changed during validation',
};

const WORKSPACE_ROOT_MESSAGES: DirectoryMessages = {
  missing: 'Workspace root is not accessible',
  symlink: 'Workspace root cannot be a symbolic link',
  identity: 'Workspace root identity changed during validation',
};

const CONFIGURED_ROOT_MESSAGES: DirectoryMessages = {
  missing: 'Configured write root is not accessible',
  symlink: 'Configured write root cannot be a symbolic link',
  identity: 'Configured write root identity changed during validation',
};

function sameIdentity(
  left: { dev: number; ino: number },
  right: { dev: number; ino: number },
): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}

async function lstatDirectory(
  entryPath: string,
  messages: DirectoryMessages,
): Promise<DirectoryIdentity> {
  let stats: Awaited<ReturnType<typeof fs.lstat>>;
  try {
    stats = await fs.lstat(entryPath);
  } catch {
    throw violation(messages.missing);
  }
  if (stats.isSymbolicLink()) throw violation(messages.symlink);
  if (!stats.isDirectory()) throw violation(messages.missing);
  return { dev: stats.dev, ino: stats.ino };
}

async function openDirectoryWithIdentity(
  entryPath: string,
  messages: DirectoryMessages,
): Promise<FileHandle> {
  const expected = await lstatDirectory(entryPath, messages);
  let handle: FileHandle | null = null;
  try {
    handle = await fs.open(entryPath, DIRECTORY_FLAGS);
    const opened = await handle.stat();
    if (!opened.isDirectory()) throw violation(messages.missing);
    if (!sameIdentity(expected, opened)) throw violation(messages.identity);
    return handle;
  } catch (error) {
    if (handle) await handle.close().catch(() => undefined);
    if (error instanceof ApiError) throw error;
    throw violation(messages.missing);
  }
}

async function openAnchoredDirectoryWithIdentity(
  parent: FileHandle,
  name: string,
  messages: DirectoryMessages,
): Promise<FileHandle> {
  const entryPath = anchoredChildPath(parent, name);
  const expected = await lstatDirectory(entryPath, messages);
  let handle: FileHandle | null = null;
  try {
    handle = await fs.open(entryPath, DIRECTORY_FLAGS);
    const opened = await handle.stat();
    if (!opened.isDirectory()) throw violation(messages.missing);
    if (!sameIdentity(expected, opened)) throw violation(messages.identity);
    return handle;
  } catch (error) {
    if (handle) await handle.close().catch(() => undefined);
    if (error instanceof ApiError) throw error;
    throw violation(messages.missing);
  }
}

/**
 * Acquire the workspace root only from trusted server configuration and the
 * application-authorized workspace identity. The expected path is
 * `${config.workspacesDir}/${workspaceSlug}`; the workspace must be a real
 * directory under an opened workspaces-root descriptor, with matching
 * lstat/fstat device+inode identity.
 */
async function acquireTrustedWorkspaceRoot(ctx: SandboxContext): Promise<FileHandle> {
  const slugResult = workspaceSlugSchema.safeParse(ctx.workspaceSlug);
  if (!slugResult.success) {
    throw violation('Workspace root does not match the authorized workspace');
  }

  const workspacesDir = path.resolve(config.workspacesDir);
  const expectedPath = path.join(workspacesDir, slugResult.data);
  if (!path.isAbsolute(ctx.workspaceRoot) || path.resolve(ctx.workspaceRoot) !== expectedPath) {
    throw violation('Workspace root does not match the authorized workspace');
  }

  let trustedRoot: FileHandle | null = null;
  let workspaceHandle: FileHandle | null = null;
  try {
    trustedRoot = await openDirectoryWithIdentity(workspacesDir, WORKSPACES_ROOT_MESSAGES);
    const directEntry = await lstatDirectory(expectedPath, WORKSPACE_ROOT_MESSAGES);
    workspaceHandle = await openAnchoredDirectoryWithIdentity(
      trustedRoot,
      slugResult.data,
      WORKSPACE_ROOT_MESSAGES,
    );
    const opened = await workspaceHandle.stat();
    if (!sameIdentity(directEntry, opened)) {
      throw violation(WORKSPACE_ROOT_MESSAGES.identity);
    }
    const result = workspaceHandle;
    workspaceHandle = null;
    return result;
  } catch (error) {
    if (workspaceHandle) await workspaceHandle.close().catch(() => undefined);
    if (error instanceof ApiError) throw error;
    throw violation(WORKSPACE_ROOT_MESSAGES.missing);
  } finally {
    if (trustedRoot) await trustedRoot.close().catch(() => undefined);
  }
}

async function openParentDirectory(
  rootHandle: FileHandle,
  segments: string[],
  displayPath: string,
): Promise<FileHandle> {
  let current = rootHandle;

  try {
    // Walk every directory component with O_DIRECTORY | O_NOFOLLOW, anchoring
    // each next open to the descriptor of the directory just validated.
    for (let index = 0; index < segments.length - 1; index += 1) {
      const segment = segments[index] as string;
      let next: FileHandle;

      try {
        next = await fs.open(anchoredChildPath(current, segment), DIRECTORY_FLAGS);
      } catch (error) {
        const code = errorCode(error);
        if (code === 'ENOENT') {
          throw new ApiError('VALIDATION_ERROR', 'Parent directory does not exist');
        }
        if (code === 'ENOTDIR' || code === 'ELOOP') {
          const linkStats = await fs.lstat(anchoredChildPath(current, segment)).catch(() => null);
          if (linkStats?.isSymbolicLink() || code === 'ELOOP') {
            throw violation('Symbolic links cannot be written through');
          }
          throw new ApiError('VALIDATION_ERROR', 'Parent path is not a directory');
        }
        throw safeWriteError(displayPath);
      }

      try {
        const stats = await next.stat();
        if (!stats.isDirectory()) {
          throw new ApiError('VALIDATION_ERROR', 'Parent path is not a directory');
        }
      } catch (error) {
        await next.close().catch(() => undefined);
        if (error instanceof ApiError) throw error;
        throw safeWriteError(displayPath);
      }

      await current.close().catch(() => undefined);
      current = next;
    }

    return current;
  } catch (error) {
    await current.close().catch(() => undefined);
    throw error;
  }
}

async function writeAll(handle: FileHandle, data: Buffer): Promise<void> {
  let offset = 0;
  while (offset < data.length) {
    const { bytesWritten } = await handle.write(data, offset, data.length - offset, offset);
    if (bytesWritten <= 0) throw new Error('short write');
    offset += bytesWritten;
  }
}

async function writeContained(
  ctx: SandboxContext,
  requestedPath: string,
  content: string,
): Promise<WriteOutcome> {
  const trimmed = requestedPath.trim();
  if (requestedPath.includes('\0') || trimmed.includes('\0')) {
    throw violation('Path contains a null byte');
  }

  const roots = allowedRoots(ctx);
  const primaryRoot = roots[0] as string;
  const target = path.isAbsolute(trimmed)
    ? path.resolve(trimmed)
    : path.resolve(primaryRoot, trimmed);

  if (!roots.some((root) => isInside(root, target))) {
    throw violation('Path escapes the permitted workspace roots');
  }

  // Check protected paths before any filesystem lookup so `.git/...` and
  // `.env...` stay refused even when their parent directory does not exist.
  assertNotProtected(ctx.workspaceRoot, target);

  const workspaceRootPath = path.resolve(ctx.workspaceRoot);
  const lexicalRoot = roots.find((root) => isInside(root, target));
  if (!lexicalRoot) {
    throw violation('Path escapes the permitted workspace roots');
  }

  const relativeFromRoot = path.relative(lexicalRoot, target);
  if (
    relativeFromRoot === '..' ||
    relativeFromRoot.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relativeFromRoot)
  ) {
    throw violation('Path escapes the permitted workspace roots');
  }

  const segments = relativeFromRoot === '' ? [] : relativeFromRoot.split(path.sep);
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    throw violation('Path escapes the permitted workspace roots');
  }

  const rootHandle =
    lexicalRoot === workspaceRootPath
      ? await acquireTrustedWorkspaceRoot(ctx)
      : await openDirectoryWithIdentity(lexicalRoot, CONFIGURED_ROOT_MESSAGES);

  const parent = await openParentDirectory(rootHandle, segments, requestedPath);
  try {
    if (segments.length === 0) {
      return { kind: 'directory' };
    }

    const name = segments[segments.length - 1] as string;
    const resolvedTarget = path.join(lexicalRoot, ...segments);
    // Recheck protected segments on the validated root path before mutation.
    assertNotProtected(ctx.workspaceRoot, resolvedTarget);

    const relative = path.relative(workspaceRootPath, resolvedTarget);
    const targetPath = anchoredChildPath(parent, name);
    const buffer = Buffer.from(content, 'utf8');
    const bytes = buffer.length;

    let existing: Awaited<ReturnType<typeof fs.lstat>> | null = null;
    try {
      existing = await fs.lstat(targetPath);
    } catch (error) {
      // Only a verified ENOENT under an already-open existing parent may be
      // classified as a new file. Every other lookup failure fails closed.
      if (errorCode(error) !== 'ENOENT') throw safeWriteError(requestedPath);
    }

    if (existing) {
      if (existing.isSymbolicLink()) {
        throw violation('Symbolic links cannot be written through');
      }
      if (existing.isDirectory()) {
        return { kind: 'directory' };
      }
      if (!existing.isFile()) {
        throw violation('Only regular files can be written');
      }
      if (existing.nlink !== 1) {
        throw violation('Hard-linked files cannot be written');
      }

      let handle: FileHandle | null = null;
      try {
        // Open without O_TRUNC so validation happens before any content is
        // destroyed. O_NONBLOCK avoids hanging if a race swapped in a FIFO.
        handle = await fs.open(targetPath, EXISTING_FLAGS);
        const opened = await handle.stat();
        if (!opened.isFile()) {
          throw violation('Only regular files can be written');
        }
        if (opened.nlink !== 1) {
          throw violation('Hard-linked files cannot be written');
        }
        if (opened.dev !== existing.dev || opened.ino !== existing.ino) {
          throw new ApiError('CONFLICT', 'Destination changed before it could be written');
        }

        await handle.truncate(0);
        await writeAll(handle, buffer);

        return { kind: 'written', relative, existed: true, bytes };
      } catch (error) {
        if (error instanceof ApiError) throw error;
        const code = errorCode(error);
        if (code === 'ELOOP') {
          throw violation('Symbolic links cannot be written through');
        }
        if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EISDIR') {
          throw new ApiError('CONFLICT', 'Destination changed before it could be written');
        }
        throw safeWriteError(requestedPath);
      } finally {
        if (handle) await handle.close().catch(() => undefined);
      }
    }

    let handle: FileHandle | null = null;
    let created = false;
    try {
      // Exclusive creation is atomic: a symlink or file planted between lstat
      // and open fails with EEXIST instead of being followed or overwritten.
      handle = await fs.open(targetPath, CREATE_FLAGS, 0o666);
      created = true;
      const opened = await handle.stat();
      if (!opened.isFile()) {
        throw violation('Only regular files can be written');
      }
      if (opened.nlink !== 1) {
        throw violation('Hard-linked files cannot be written');
      }

      await writeAll(handle, buffer);
      return { kind: 'written', relative, existed: false, bytes };
    } catch (error) {
      // Conservative failed-create policy: Node.js has no ownership-safe
      // unlink-by-handle primitive, and a pathname lstat-then-unlink can delete
      // an unrelated replacement entry. Preserve the artifact and report it.
      if (created) {
        if (error instanceof ApiError) {
          throw new ApiError(error.code, `${error.message}; ${CREATED_ARTIFACT_NOTE}`);
        }
        throw createdWriteError(requestedPath);
      }
      if (error instanceof ApiError) throw error;
      const code = errorCode(error);
      if (code === 'EEXIST') {
        const current = await fs.lstat(targetPath).catch(() => null);
        if (current?.isSymbolicLink()) {
          throw violation('Symbolic links cannot be written through');
        }
        throw new ApiError('CONFLICT', 'Destination changed before it could be written');
      }
      if (code === 'ELOOP') {
        throw violation('Symbolic links cannot be written through');
      }
      throw safeWriteError(requestedPath);
    } finally {
      if (handle) await handle.close().catch(() => undefined);
    }
  } finally {
    await parent.close().catch(() => undefined);
  }
}

/**
 * Tool 3 — `write_file`.
 *
 * Writes only inside the jail, and never to `.git` or `.env` (PRD.md §4). The
 * parent directory must already exist, which prevents a write from creating a
 * tree that was never reviewed. Writes are anchored to the opened parent
 * directory, reject symlinks/hard links/special entries, create new files with
 * O_EXCL|O_NOFOLLOW, and validate existing files on an open handle before
 * truncating or mutating them.
 */
export async function executeWriteFile(ctx: SandboxContext, rawArgs: unknown): Promise<ToolResult> {
  const args = writeFileArgsSchema.parse(rawArgs);
  const outcome = await writeContained(ctx, args.path, args.content);

  if (outcome.kind === 'directory') {
    return { ok: false, output: `Path is a directory, not a file: ${args.path}` };
  }

  return {
    ok: true,
    output: `${outcome.existed ? 'Updated' : 'Created'} ${outcome.relative} (${outcome.bytes} bytes)`,
  };
}
