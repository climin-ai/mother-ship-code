import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import type { Stats } from 'node:fs';
import path from 'node:path';
import {
  ApiError,
  isProtectedPathSegment,
  workspaceSlugSchema,
  type ErrorCode,
} from '@mothership/shared';
import { config } from '../config.js';
import { assertInsideRoot } from '../agent/tools/sandbox-core.js';
import { PLAN_MAX_BYTES } from './plan-parser.js';

type FileHandle = Awaited<ReturnType<typeof fs.open>>;
type FileStats = Stats;

const O = fsSync.constants;
const NO_FOLLOW = O.O_NOFOLLOW ?? 0;
const NON_BLOCK = O.O_NONBLOCK ?? 0;
const DIRECTORY_FLAGS = O.O_RDONLY | (O.O_DIRECTORY ?? 0) | NO_FOLLOW;
const READ_FLAGS = O.O_RDONLY | NO_FOLLOW | NON_BLOCK;

export interface ReadFileErrorOptions {
  missingCode: ErrorCode;
  missingMessage: string;
  nonRegularCode: ErrorCode;
  nonRegularMessage: string;
  symlinkCode: ErrorCode;
  symlinkMessage: string;
  directoryCode?: ErrorCode;
  directoryMessage?: string;
  protectedMessage?: string;
  changedCode?: ErrorCode;
  changedMessage?: string;
}

export interface OpenedReadFile {
  handle: FileHandle;
  stats: FileStats;
  relative: string;
}

interface RootMessages {
  missing: string;
  symlink: string;
  identity: string;
}

const WORKSPACES_ROOT_MESSAGES: RootMessages = {
  missing: 'Workspaces root is not accessible',
  symlink: 'Workspaces root is not accessible',
  identity: 'Workspaces root identity changed during validation',
};

const WORKSPACE_ROOT_MESSAGES: RootMessages = {
  missing: 'Workspace root is not accessible',
  symlink: 'Workspace root cannot be a symbolic link',
  identity: 'Workspace root identity changed during validation',
};

function violation(message: string): ApiError {
  return new ApiError('SANDBOX_VIOLATION', message);
}

function errnoCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

function isInside(root: string, candidate: string): boolean {
  if (candidate === root) return true;
  return candidate.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
}

export function pathHasProtectedSegment(relativePath: string): boolean {
  return relativePath
    .split(path.sep)
    .some((segment) => segment.length > 0 && isProtectedPathSegment(segment));
}

export function assertNotProtectedRequested(
  requested: string,
  message = 'Blocked read of protected path',
): void {
  const segments = requested.split(/[\\/]/);
  if (segments.some((segment) => segment.length > 0 && isProtectedPathSegment(segment))) {
    throw violation(message);
  }
}

export function assertNotProtectedRead(
  root: string,
  target: string,
  message = 'Blocked read of protected path',
): void {
  const relative = path.relative(path.resolve(root), path.resolve(target));
  if (pathHasProtectedSegment(relative)) throw violation(message);
}

function validateDirectoryRootSync(
  rootPath: string,
  allowMissing: boolean,
  messages: RootMessages,
): boolean {
  let entry: fsSync.Stats;
  try {
    entry = fsSync.lstatSync(rootPath);
  } catch (error) {
    if (allowMissing && errnoCode(error) === 'ENOENT') return false;
    throw violation(messages.missing);
  }
  if (entry.isSymbolicLink()) throw violation(messages.symlink);
  if (!entry.isDirectory()) throw violation(messages.missing);

  let fd: number | null = null;
  try {
    fd = fsSync.openSync(rootPath, DIRECTORY_FLAGS);
    const opened = fsSync.fstatSync(fd);
    if (!opened.isDirectory()) throw violation(messages.missing);
    if (opened.dev !== entry.dev || opened.ino !== entry.ino) throw violation(messages.identity);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw violation(messages.missing);
  } finally {
    if (fd !== null) {
      try {
        fsSync.closeSync(fd);
      } catch {
        // Descriptor cleanup is best effort.
      }
    }
  }
  return true;
}

async function validateDirectoryRoot(
  rootPath: string,
  allowMissing: boolean,
  messages: RootMessages,
): Promise<boolean> {
  let entry: fsSync.Stats;
  try {
    entry = await fs.lstat(rootPath);
  } catch (error) {
    if (allowMissing && errnoCode(error) === 'ENOENT') return false;
    throw violation(messages.missing);
  }
  if (entry.isSymbolicLink()) throw violation(messages.symlink);
  if (!entry.isDirectory()) throw violation(messages.missing);

  let handle: FileHandle | null = null;
  try {
    handle = await fs.open(rootPath, DIRECTORY_FLAGS);
    const opened = await handle.stat({ bigint: false });
    if (!opened.isDirectory()) throw violation(messages.missing);
    if (opened.dev !== entry.dev || opened.ino !== entry.ino) throw violation(messages.identity);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw violation(messages.missing);
  } finally {
    if (handle) await handle.close().catch(() => undefined);
  }
  return true;
}

export function assertTrustedReadRootSync(
  root: string,
  options: { workspaceSlug?: string; allowMissing?: boolean } = {},
): string {
  if (!path.isAbsolute(root))
    throw violation('Workspace root does not match the authorized workspace');
  const rootPath = path.resolve(root);

  if (options.workspaceSlug !== undefined) {
    const slug = workspaceSlugSchema.safeParse(options.workspaceSlug);
    if (!slug.success) throw violation('Workspace root does not match the authorized workspace');
    const workspacesDir = path.resolve(config.workspacesDir);
    const expected = path.join(workspacesDir, slug.data);
    if (rootPath !== expected) {
      throw violation('Workspace root does not match the authorized workspace');
    }
    validateDirectoryRootSync(workspacesDir, false, WORKSPACES_ROOT_MESSAGES);
    validateDirectoryRootSync(rootPath, options.allowMissing === true, WORKSPACE_ROOT_MESSAGES);
    return rootPath;
  }

  validateDirectoryRootSync(rootPath, options.allowMissing === true, WORKSPACE_ROOT_MESSAGES);
  return rootPath;
}

export async function assertTrustedReadRoot(
  root: string,
  options: { workspaceSlug?: string; allowMissing?: boolean } = {},
): Promise<string> {
  if (!path.isAbsolute(root))
    throw violation('Workspace root does not match the authorized workspace');
  const rootPath = path.resolve(root);

  if (options.workspaceSlug !== undefined) {
    const slug = workspaceSlugSchema.safeParse(options.workspaceSlug);
    if (!slug.success) throw violation('Workspace root does not match the authorized workspace');
    const workspacesDir = path.resolve(config.workspacesDir);
    const expected = path.join(workspacesDir, slug.data);
    if (rootPath !== expected) {
      throw violation('Workspace root does not match the authorized workspace');
    }
    await validateDirectoryRoot(workspacesDir, false, WORKSPACES_ROOT_MESSAGES);
    await validateDirectoryRoot(rootPath, options.allowMissing === true, WORKSPACE_ROOT_MESSAGES);
    return rootPath;
  }

  await validateDirectoryRoot(rootPath, options.allowMissing === true, WORKSPACE_ROOT_MESSAGES);
  return rootPath;
}

async function resolveRealReadRoot(root: string): Promise<string> {
  const rootPath = path.resolve(root);
  let entry: fsSync.Stats;
  try {
    entry = await fs.lstat(rootPath);
  } catch {
    throw violation('Workspace root is not accessible');
  }
  if (entry.isSymbolicLink() || !entry.isDirectory()) {
    throw violation('Workspace root is not accessible');
  }

  let handle: FileHandle | null = null;
  try {
    handle = await fs.open(rootPath, DIRECTORY_FLAGS);
    const opened = await handle.stat({ bigint: false });
    if (!opened.isDirectory() || opened.dev !== entry.dev || opened.ino !== entry.ino) {
      throw violation('Workspace root identity changed during validation');
    }
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw violation('Workspace root is not accessible');
  } finally {
    if (handle) await handle.close().catch(() => undefined);
  }

  try {
    return await fs.realpath(rootPath);
  } catch {
    throw violation('Workspace root is not accessible');
  }
}

async function classifyAnchoredSymlink(
  linkPath: string,
  realRoot: string,
  errors: ReadFileErrorOptions,
): Promise<never> {
  let resolved: string;
  try {
    resolved = await fs.realpath(linkPath);
  } catch {
    throw violation('Symbolic link could not be resolved');
  }
  if (!isInside(realRoot, resolved)) {
    throw violation('Symbolic link escapes the workspace root');
  }
  const relative = path.relative(realRoot, resolved);
  if (pathHasProtectedSegment(relative)) {
    throw violation(errors.protectedMessage ?? 'Blocked read of protected path');
  }
  throw new ApiError(errors.symlinkCode, errors.symlinkMessage);
}

async function lstatAnchored(
  entryPath: string,
  errors: ReadFileErrorOptions,
): Promise<fsSync.Stats> {
  try {
    return await fs.lstat(entryPath);
  } catch {
    throw new ApiError(errors.missingCode, errors.missingMessage);
  }
}

export async function openCanonicalReadFile(
  root: string,
  canonicalPath: string,
  errors: ReadFileErrorOptions,
): Promise<OpenedReadFile> {
  const realRoot = await resolveRealReadRoot(root);
  const resolved = path.resolve(canonicalPath);
  if (!isInside(realRoot, resolved)) {
    throw violation('Resolved path escapes the workspace root');
  }
  const relative = path.relative(realRoot, resolved);
  if (relative.length === 0) {
    throw new ApiError(
      errors.directoryCode ?? errors.nonRegularCode,
      errors.directoryMessage ?? errors.nonRegularMessage,
    );
  }
  if (pathHasProtectedSegment(relative)) {
    throw violation(errors.protectedMessage ?? 'Blocked read of protected path');
  }

  let expected: fsSync.Stats;
  try {
    expected = await fs.lstat(resolved);
  } catch {
    throw new ApiError(errors.missingCode, errors.missingMessage);
  }
  if (expected.isSymbolicLink()) throw violation('Symbolic link could not be resolved');
  if (expected.isDirectory()) {
    throw new ApiError(
      errors.directoryCode ?? errors.nonRegularCode,
      errors.directoryMessage ?? errors.nonRegularMessage,
    );
  }
  if (!expected.isFile()) {
    throw new ApiError(errors.nonRegularCode, errors.nonRegularMessage);
  }

  let handle: FileHandle | null = null;
  try {
    try {
      handle = await fs.open(resolved, READ_FLAGS);
    } catch (error) {
      const code = errnoCode(error);
      if (code === 'ENOENT') throw new ApiError(errors.missingCode, errors.missingMessage);
      if (code === 'ELOOP' || code === 'ENOTDIR') {
        throw violation('Symbolic link could not be resolved');
      }
      throw new ApiError('VALIDATION_ERROR', 'File could not be opened');
    }

    const opened = await handle.stat({ bigint: false });
    if (!opened.isFile()) {
      throw new ApiError(errors.nonRegularCode, errors.nonRegularMessage);
    }
    if (opened.dev !== expected.dev || opened.ino !== expected.ino) {
      throw new ApiError(
        errors.changedCode ?? 'CONFLICT',
        errors.changedMessage ?? 'File changed while it was being opened',
      );
    }

    let actualPath: string;
    try {
      actualPath = await fs.readlink(`/proc/self/fd/${handle.fd}`);
    } catch {
      throw new ApiError(
        errors.changedCode ?? 'CONFLICT',
        errors.changedMessage ?? 'File changed while it was being opened',
      );
    }
    if (actualPath.endsWith(' (deleted)')) {
      throw new ApiError(
        errors.changedCode ?? 'CONFLICT',
        errors.changedMessage ?? 'File changed while it was being opened',
      );
    }
    const actual = path.resolve(actualPath);
    if (!isInside(realRoot, actual)) {
      throw violation('Resolved path escapes the workspace root');
    }
    if (pathHasProtectedSegment(path.relative(realRoot, actual))) {
      throw violation(errors.protectedMessage ?? 'Blocked read of protected path');
    }
    if (actual !== resolved) {
      throw new ApiError(
        errors.changedCode ?? 'CONFLICT',
        errors.changedMessage ?? 'File changed while it was being opened',
      );
    }

    const result = handle;
    handle = null;
    return { handle: result, stats: opened, relative: relative.split(path.sep).join('/') };
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError('VALIDATION_ERROR', 'File could not be read');
  } finally {
    if (handle) await handle.close().catch(() => undefined);
  }
}

export async function openNoSymlinkReadFile(
  root: string,
  relativePath: string,
  errors: ReadFileErrorOptions,
): Promise<OpenedReadFile> {
  const realRoot = await resolveRealReadRoot(root);
  if (relativePath.includes('\0') || path.isAbsolute(relativePath)) {
    throw violation('Resolved path escapes the workspace root');
  }
  const target = path.resolve(realRoot, relativePath);
  const relative = path.relative(realRoot, target);
  if (relative.length === 0) {
    throw new ApiError(
      errors.directoryCode ?? errors.nonRegularCode,
      errors.directoryMessage ?? errors.nonRegularMessage,
    );
  }
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw violation('Resolved path escapes the workspace root');
  }
  const segments = relative.split(path.sep).filter((segment) => segment.length > 0);
  if (segments.length === 0 || segments.some((segment) => segment === '.' || segment === '..')) {
    throw violation('Resolved path escapes the workspace root');
  }
  if (pathHasProtectedSegment(relative)) {
    throw violation(errors.protectedMessage ?? 'Blocked read of protected path');
  }

  let current: FileHandle | null = null;
  let fileHandle: FileHandle | null = null;
  try {
    const rootEntry = await fs.lstat(realRoot).catch(() => null);
    if (!rootEntry || rootEntry.isSymbolicLink() || !rootEntry.isDirectory()) {
      throw violation('Workspace root is not accessible');
    }
    try {
      current = await fs.open(realRoot, DIRECTORY_FLAGS);
    } catch {
      throw violation('Workspace root is not accessible');
    }
    const rootOpened = await current.stat();
    if (
      !rootOpened.isDirectory() ||
      rootOpened.dev !== rootEntry.dev ||
      rootOpened.ino !== rootEntry.ino
    ) {
      throw violation('Workspace root identity changed during validation');
    }

    for (let index = 0; index < segments.length - 1; index += 1) {
      const segment = segments[index] as string;
      const anchored = `/proc/self/fd/${current.fd}/${segment}`;
      const entry = await lstatAnchored(anchored, errors);
      if (entry.isSymbolicLink()) await classifyAnchoredSymlink(anchored, realRoot, errors);
      if (!entry.isDirectory()) throw new ApiError(errors.missingCode, errors.missingMessage);

      let next: FileHandle | null = null;
      try {
        try {
          next = await fs.open(anchored, DIRECTORY_FLAGS);
        } catch (error) {
          const code = errnoCode(error);
          if (code === 'ENOENT') throw new ApiError(errors.missingCode, errors.missingMessage);
          if (code === 'ENOTDIR' || code === 'ELOOP') {
            await classifyAnchoredSymlink(anchored, realRoot, errors);
          }
          throw new ApiError('VALIDATION_ERROR', 'Path could not be opened');
        }
        const opened = await next.stat();
        if (!opened.isDirectory() || opened.dev !== entry.dev || opened.ino !== entry.ino) {
          throw new ApiError(errors.missingCode, errors.missingMessage);
        }
      } catch (error) {
        if (next) await next.close().catch(() => undefined);
        if (error instanceof ApiError) throw error;
        throw new ApiError('VALIDATION_ERROR', 'Path could not be opened');
      }

      await current.close().catch(() => undefined);
      current = next;
    }

    const finalName = segments[segments.length - 1] as string;
    const finalPath = `/proc/self/fd/${current.fd}/${finalName}`;
    const finalEntry = await lstatAnchored(finalPath, errors);
    if (finalEntry.isSymbolicLink()) {
      await classifyAnchoredSymlink(finalPath, realRoot, errors);
    }
    if (finalEntry.isDirectory()) {
      throw new ApiError(
        errors.directoryCode ?? errors.nonRegularCode,
        errors.directoryMessage ?? errors.nonRegularMessage,
      );
    }
    if (!finalEntry.isFile()) {
      throw new ApiError(errors.nonRegularCode, errors.nonRegularMessage);
    }

    try {
      fileHandle = await fs.open(finalPath, READ_FLAGS);
    } catch (error) {
      const code = errnoCode(error);
      if (code === 'ENOENT') throw new ApiError(errors.missingCode, errors.missingMessage);
      if (code === 'ELOOP' || code === 'ENOTDIR') {
        await classifyAnchoredSymlink(finalPath, realRoot, errors);
      }
      throw new ApiError('VALIDATION_ERROR', 'File could not be opened');
    }
    const opened = await fileHandle.stat();
    if (!opened.isFile()) {
      throw new ApiError(errors.nonRegularCode, errors.nonRegularMessage);
    }
    if (opened.dev !== finalEntry.dev || opened.ino !== finalEntry.ino) {
      throw new ApiError(
        errors.changedCode ?? 'CONFLICT',
        errors.changedMessage ?? 'File changed while it was being opened',
      );
    }

    let actualPath: string;
    try {
      actualPath = await fs.readlink(`/proc/self/fd/${fileHandle.fd}`);
    } catch {
      throw new ApiError(
        errors.changedCode ?? 'CONFLICT',
        errors.changedMessage ?? 'File changed while it was being opened',
      );
    }
    if (actualPath.endsWith(' (deleted)')) {
      throw new ApiError(
        errors.changedCode ?? 'CONFLICT',
        errors.changedMessage ?? 'File changed while it was being opened',
      );
    }
    const actual = path.resolve(actualPath);
    if (!isInside(realRoot, actual)) {
      throw violation('Resolved path escapes the workspace root');
    }
    if (pathHasProtectedSegment(path.relative(realRoot, actual))) {
      throw violation(errors.protectedMessage ?? 'Blocked read of protected path');
    }

    const result = fileHandle;
    fileHandle = null;
    return { handle: result, stats: opened, relative: segments.join('/') };
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError('VALIDATION_ERROR', 'File could not be read');
  } finally {
    if (fileHandle) await fileHandle.close().catch(() => undefined);
    if (current) await current.close().catch(() => undefined);
  }
}

export async function readHandleBytes(
  handle: FileHandle,
  maxBytes: number,
): Promise<{ bytes: Buffer; truncated: boolean; size: number }> {
  const stats = await handle.stat({ bigint: false });
  if (!stats.isFile()) throw new ApiError('VALIDATION_ERROR', 'File is not a regular file');
  const readSize = Math.min(stats.size, maxBytes);
  const buffer = Buffer.alloc(readSize);
  let offset = 0;
  while (offset < readSize) {
    const { bytesRead } = await handle.read(buffer, offset, readSize - offset, offset);
    if (bytesRead <= 0) break;
    offset += bytesRead;
  }
  return {
    bytes: offset === readSize ? buffer : buffer.subarray(0, offset),
    truncated: stats.size > maxBytes,
    size: stats.size,
  };
}

export type PlanFileReadResult = { present: false } | { present: true; content: string };

/**
 * Synchronous bounded PLAN.md reader shared by `/next` and clone detection.
 *
 * Internal symlinks are allowed only when they resolve inside the same
 * repository root and to a non-protected regular file. The final read uses a
 * non-blocking descriptor with fstat regular-file/size validation.
 */
export function readPlanFileSync(
  workspaceRoot: string,
  workspaceSlug?: string,
): PlanFileReadResult {
  let fd: number | null = null;
  try {
    const root = assertInsideRoot(workspaceRoot, config.workspacesDir);
    assertTrustedReadRootSync(root, {
      ...(workspaceSlug !== undefined ? { workspaceSlug } : {}),
      allowMissing: true,
    });

    let rootEntry: fsSync.Stats;
    try {
      rootEntry = fsSync.lstatSync(root);
    } catch (error) {
      if (errnoCode(error) === 'ENOENT') return { present: false };
      throw new ApiError('CONFLICT', 'PLAN.md could not be inspected');
    }
    if (rootEntry.isSymbolicLink() || !rootEntry.isDirectory()) {
      throw violation('Workspace root is not accessible');
    }

    const planPath = path.join(root, 'PLAN.md');
    let planEntry: fsSync.Stats;
    try {
      planEntry = fsSync.lstatSync(planPath);
    } catch (error) {
      if (errnoCode(error) === 'ENOENT') return { present: false };
      throw new ApiError('CONFLICT', 'PLAN.md could not be inspected');
    }

    let realRoot: string;
    try {
      realRoot = fsSync.realpathSync(root);
    } catch {
      throw violation('Workspace root is not accessible');
    }

    let canonicalPlan: string;
    if (planEntry.isSymbolicLink()) {
      try {
        canonicalPlan = fsSync.realpathSync(planPath);
      } catch {
        throw new ApiError('SANDBOX_VIOLATION', 'PLAN.md resolves outside the repository root');
      }
      const relative = path.relative(realRoot, canonicalPlan);
      if (
        relative.length === 0 ||
        relative === '..' ||
        relative.startsWith(`..${path.sep}`) ||
        path.isAbsolute(relative)
      ) {
        throw new ApiError('SANDBOX_VIOLATION', 'PLAN.md resolves outside the repository root');
      }
      if (pathHasProtectedSegment(relative)) {
        throw violation('Blocked read of protected path');
      }
    } else {
      canonicalPlan = path.resolve(planPath);
      const relative = path.relative(realRoot, canonicalPlan);
      if (
        relative.length === 0 ||
        relative === '..' ||
        relative.startsWith(`..${path.sep}`) ||
        path.isAbsolute(relative)
      ) {
        throw new ApiError('SANDBOX_VIOLATION', 'PLAN.md resolves outside the repository root');
      }
      if (pathHasProtectedSegment(relative)) {
        throw violation('Blocked read of protected path');
      }
    }

    let canonicalEntry: fsSync.Stats;
    try {
      canonicalEntry = fsSync.lstatSync(canonicalPlan);
    } catch {
      throw new ApiError('CONFLICT', 'PLAN.md could not be inspected');
    }
    if (canonicalEntry.isSymbolicLink()) {
      throw new ApiError('SANDBOX_VIOLATION', 'PLAN.md resolves outside the repository root');
    }
    if (!canonicalEntry.isFile()) {
      throw new ApiError('CONFLICT', 'PLAN.md at the workspace root is not a regular file');
    }

    try {
      fd = fsSync.openSync(canonicalPlan, READ_FLAGS);
    } catch (error) {
      const code = errnoCode(error);
      if (code === 'ELOOP' || code === 'ENOTDIR') {
        throw new ApiError('SANDBOX_VIOLATION', 'PLAN.md resolves outside the repository root');
      }
      throw new ApiError('CONFLICT', 'PLAN.md could not be inspected');
    }

    const opened = fsSync.fstatSync(fd);
    if (!opened.isFile()) {
      throw new ApiError('CONFLICT', 'PLAN.md at the workspace root is not a regular file');
    }
    if (opened.size > PLAN_MAX_BYTES) {
      throw new ApiError(
        'CONFLICT',
        `PLAN.md is larger than ${PLAN_MAX_BYTES / 1024} KB and was not read`,
        { size_bytes: opened.size },
      );
    }
    if (opened.dev !== canonicalEntry.dev || opened.ino !== canonicalEntry.ino) {
      throw new ApiError('CONFLICT', 'PLAN.md could not be inspected');
    }

    let actualPath: string;
    try {
      actualPath = fsSync.readlinkSync(`/proc/self/fd/${fd}`);
    } catch {
      throw new ApiError('CONFLICT', 'PLAN.md could not be inspected');
    }
    if (actualPath.endsWith(' (deleted)')) {
      throw new ApiError('CONFLICT', 'PLAN.md could not be inspected');
    }
    const actual = path.resolve(actualPath);
    if (!isInside(realRoot, actual)) {
      throw new ApiError('SANDBOX_VIOLATION', 'PLAN.md resolves outside the repository root');
    }
    if (pathHasProtectedSegment(path.relative(realRoot, actual))) {
      throw violation('Blocked read of protected path');
    }
    if (actual !== canonicalPlan) {
      throw new ApiError('CONFLICT', 'PLAN.md could not be inspected');
    }

    const buffer = Buffer.alloc(opened.size);
    let offset = 0;
    while (offset < opened.size) {
      const bytesRead = fsSync.readSync(fd, buffer, offset, opened.size - offset, offset);
      if (bytesRead <= 0) break;
      offset += bytesRead;
    }
    if (offset !== opened.size) {
      throw new ApiError('CONFLICT', 'PLAN.md could not be read');
    }
    return { present: true, content: buffer.toString('utf8') };
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError('CONFLICT', 'PLAN.md could not be read');
  } finally {
    if (fd !== null) {
      try {
        fsSync.closeSync(fd);
      } catch {
        // Descriptor cleanup is best effort.
      }
    }
  }
}
