import fs from 'node:fs/promises';
import type { Dirent } from 'node:fs';
import path from 'node:path';
import {
  ApiError,
  IGNORED_PATH_SEGMENTS,
  TOOL_LIMITS,
  isProtectedPathSegment,
} from '@mothership/shared';
import { runGitRaw, workspaceGitContext } from './git.service.js';
import {
  assertNotProtectedRequested,
  assertTrustedReadRoot,
  openNoSymlinkReadFile,
  pathHasProtectedSegment,
  readHandleBytes,
} from './read-containment.js';
import { resolveSandboxPath } from '../agent/tools/sandbox.js';

/**
 * VPS Files drawer data (docs/API.md §3.3, docs/FEATURES.md Feature 6).
 *
 * Reads the checkout directly: a bounded tree plus each file's git status, so
 * the drawer can show "Changed on VPS" without a second round trip.
 */
export interface WorkspaceFileEntry {
  path: string;
  type: 'file' | 'dir';
  git_status: string;
}

export interface WorkspaceFileTree {
  workspace_id: string;
  files: WorkspaceFileEntry[];
}

const MAX_ENTRIES = 2_000;

/** `git status --porcelain` collapsed to a path → single-letter code map. */
async function statusMap(root: string): Promise<Map<string, string>> {
  const { stdout } = await runGitRaw(['status', '--porcelain=v1', '-uall', '--no-renames'], {
    context: workspaceGitContext(root),
  });

  const map = new Map<string, string>();

  for (const line of stdout.split('\n')) {
    if (line.trim().length === 0) continue;

    const index = line[0] ?? ' ';
    const worktree = line[1] ?? ' ';
    const filePath = line.slice(3).trim();

    if (filePath.length === 0) continue;

    const code = index === '?' ? '?' : index !== ' ' ? index : worktree;
    map.set(filePath, code);
  }

  return map;
}

function isIgnoredChild(name: string): boolean {
  return (
    IGNORED_PATH_SEGMENTS.includes(name as (typeof IGNORED_PATH_SEGMENTS)[number]) ||
    isProtectedPathSegment(name)
  );
}

export async function listWorkspaceFiles(
  workspaceId: string,
  root: string,
  options: { path?: string; maxDepth?: number; workspaceSlug?: string } = {},
): Promise<WorkspaceFileTree> {
  const requested = options.path ?? '.';
  assertNotProtectedRequested(requested.trim());

  const rootPath = await assertTrustedReadRoot(root, {
    ...(options.workspaceSlug !== undefined ? { workspaceSlug: options.workspaceSlug } : {}),
    allowMissing: true,
  });
  const rootStats = await fs.lstat(rootPath).catch(() => null);
  if (!rootStats) {
    throw new ApiError('NOT_FOUND', 'Workspace directory not found');
  }
  if (rootStats.isSymbolicLink() || !rootStats.isDirectory()) {
    throw new ApiError('SANDBOX_VIOLATION', 'Workspace root is not accessible');
  }
  const realRoot = await fs.realpath(rootPath).catch(() => {
    throw new ApiError('SANDBOX_VIOLATION', 'Workspace root is not accessible');
  });

  const base = await resolveSandboxPath(
    { workspaceRoot: rootPath, mode: 'workspace_jail' },
    requested,
  );
  if (pathHasProtectedSegment(path.relative(realRoot, base))) {
    throw new ApiError('SANDBOX_VIOLATION', 'Blocked read of protected path');
  }

  const baseStats = await fs.lstat(base).catch(() => null);
  if (!baseStats) {
    throw new ApiError('NOT_FOUND', 'Directory not found');
  }
  if (baseStats.isSymbolicLink()) {
    throw new ApiError('SANDBOX_VIOLATION', 'Symbolic link could not be resolved');
  }
  if (!baseStats.isDirectory()) {
    throw new ApiError('VALIDATION_ERROR', 'Path is not a directory');
  }

  const maxDepth = Math.min(Math.max(options.maxDepth ?? 3, 1), 10);
  let statuses: Map<string, string>;
  try {
    statuses = await statusMap(rootPath);
  } catch {
    statuses = new Map();
  }

  const files: WorkspaceFileEntry[] = [];

  async function walk(directory: string, depth: number): Promise<void> {
    if (files.length >= MAX_ENTRIES) return;

    let children: Dirent[];
    try {
      children = await fs.readdir(directory, { withFileTypes: true });
    } catch {
      throw new ApiError('VALIDATION_ERROR', 'Directory could not be read');
    }
    children.sort((a, b) => a.name.localeCompare(b.name));

    for (const child of children) {
      if (files.length >= MAX_ENTRIES) return;
      if (isIgnoredChild(child.name)) continue;

      const absolute = path.join(directory, child.name);
      const relative = path.relative(realRoot, absolute).split(path.sep).join('/') || '.';

      if (child.isDirectory()) {
        const stats = await fs.lstat(absolute).catch(() => null);
        if (!stats || stats.isSymbolicLink() || !stats.isDirectory()) continue;
        files.push({ path: relative, type: 'dir', git_status: 'clean' });
        if (depth < maxDepth) await walk(absolute, depth + 1);
      } else {
        files.push({ path: relative, type: 'file', git_status: statuses.get(relative) ?? 'clean' });
      }
    }
  }

  await walk(base, 1);

  return { workspace_id: workspaceId, files };
}

export interface WorkspaceFilePreview {
  workspace_id: string;
  path: string;
  content: string;
  total_lines: number;
  truncated: boolean;
}

/**
 * G5 — read-only, path-jailed preview of one workspace file.
 *
 * Mirrors the `read_file` tool's 500-line / 50 KB cap and rejects protected
 * paths (`.git`, `.env`), traversal/symlink escapes, directories and binary
 * files containing NUL bytes.
 */
export async function readWorkspaceFile(
  workspaceId: string,
  root: string,
  requestedPath: string,
  workspaceSlug?: string,
): Promise<WorkspaceFilePreview> {
  const trimmed = requestedPath.trim();
  if (trimmed.length === 0) {
    throw new ApiError('VALIDATION_ERROR', 'path is required');
  }
  if (path.isAbsolute(trimmed)) {
    throw new ApiError('SANDBOX_VIOLATION', 'Path must be relative to the workspace');
  }
  if (trimmed.includes('\0')) {
    throw new ApiError('SANDBOX_VIOLATION', 'Path contains a null byte');
  }

  assertNotProtectedRequested(trimmed);

  const rootPath = await assertTrustedReadRoot(root, {
    ...(workspaceSlug !== undefined ? { workspaceSlug } : {}),
    allowMissing: true,
  });
  const rootStats = await fs.lstat(rootPath).catch(() => null);
  if (!rootStats) {
    throw new ApiError('NOT_FOUND', 'Workspace checkout is missing');
  }
  if (rootStats.isSymbolicLink() || !rootStats.isDirectory()) {
    throw new ApiError('SANDBOX_VIOLATION', 'Workspace root is not accessible');
  }
  const realRoot = await fs.realpath(rootPath).catch(() => {
    throw new ApiError('SANDBOX_VIOLATION', 'Workspace root is not accessible');
  });

  const resolved = await resolveSandboxPath(
    { workspaceRoot: rootPath, mode: 'workspace_jail' },
    trimmed,
  );
  if (pathHasProtectedSegment(path.relative(realRoot, resolved))) {
    throw new ApiError('SANDBOX_VIOLATION', 'Blocked read of protected path');
  }

  const opened = await openNoSymlinkReadFile(rootPath, trimmed, {
    missingCode: 'NOT_FOUND',
    missingMessage: 'File not found',
    nonRegularCode: 'VALIDATION_ERROR',
    nonRegularMessage: 'Path is not a regular file',
    directoryCode: 'VALIDATION_ERROR',
    directoryMessage: 'Path is a directory, not a file',
    symlinkCode: 'VALIDATION_ERROR',
    symlinkMessage: 'Symbolic links cannot be previewed',
    protectedMessage: 'Blocked read of protected path',
    changedCode: 'VALIDATION_ERROR',
    changedMessage: 'File changed while it was being opened',
  });

  try {
    const { bytes, truncated: byteTruncated } = await readHandleBytes(
      opened.handle,
      TOOL_LIMITS.READ_FILE_MAX_BYTES,
    );

    if (bytes.includes(0)) {
      throw new ApiError('VALIDATION_ERROR', 'Binary files cannot be previewed');
    }

    let truncated = byteTruncated;
    let text = bytes.toString('utf8');
    if (truncated) {
      // Avoid showing a half-written final line at the byte boundary.
      const lastNewline = text.lastIndexOf('\n');
      if (lastNewline !== -1) text = text.slice(0, lastNewline);
    }

    let lines = text.length === 0 ? [] : text.split(/\r\n|\r|\n/);
    if (text.endsWith('\n') || text.endsWith('\r')) lines.pop();
    if (lines.length > TOOL_LIMITS.READ_FILE_MAX_LINES) {
      lines = lines.slice(0, TOOL_LIMITS.READ_FILE_MAX_LINES);
      truncated = true;
    }

    return {
      workspace_id: workspaceId,
      path: opened.relative,
      content: lines.join('\n'),
      total_lines: lines.length,
      truncated,
    };
  } finally {
    await opened.handle.close().catch(() => undefined);
  }
}

export const REPO_INSTRUCTIONS_MAX_BYTES = 16 * 1024;
export const REPO_INSTRUCTIONS_MAX_LINES = 200;

export interface RepoInstructions {
  path: 'AGENTS.md';
  content: string;
  truncated: boolean;
}

/**
 * G7.4 — bounded root `AGENTS.md` loader for the dynamic system prompt.
 *
 * A repository file is untrusted input, so every invalid shape (missing,
 * directory, symlink, escaping root, binary/NUL) returns `null` instead of
 * failing a chat turn. Valid text is capped at 16 KB or 200 lines, whichever
 * comes first, with clean UTF-8 and line truncation.
 */
export async function readRepoInstructions(
  workspaceRoot: string,
  workspaceSlug?: string,
): Promise<RepoInstructions | null> {
  try {
    const rootPath = await assertTrustedReadRoot(workspaceRoot, {
      ...(workspaceSlug !== undefined ? { workspaceSlug } : {}),
      allowMissing: true,
    });
    const rootStats = await fs.lstat(rootPath).catch(() => null);
    if (!rootStats || rootStats.isSymbolicLink() || !rootStats.isDirectory()) return null;

    const opened = await openNoSymlinkReadFile(rootPath, 'AGENTS.md', {
      missingCode: 'NOT_FOUND',
      missingMessage: 'File not found',
      nonRegularCode: 'VALIDATION_ERROR',
      nonRegularMessage: 'Path is not a regular file',
      directoryCode: 'VALIDATION_ERROR',
      directoryMessage: 'Path is a directory, not a file',
      symlinkCode: 'VALIDATION_ERROR',
      symlinkMessage: 'Symbolic links cannot be read',
      protectedMessage: 'Blocked read of protected path',
      changedCode: 'VALIDATION_ERROR',
      changedMessage: 'File changed while it was being opened',
    });

    try {
      const { bytes, truncated: byteTruncated } = await readHandleBytes(
        opened.handle,
        REPO_INSTRUCTIONS_MAX_BYTES,
      );

      if (bytes.includes(0)) return null;

      let truncated = byteTruncated;
      let text = bytes.toString('utf8');

      if (truncated) {
        // Drop a replacement character produced by cutting a multi-byte code point.
        if (text.endsWith('\uFFFD')) text = text.slice(0, -1);
        const lastNewline = text.lastIndexOf('\n');
        if (lastNewline > 0) text = text.slice(0, lastNewline);
      }

      let lines = text.length === 0 ? [] : text.split(/\r\n|\r|\n/);
      if (text.endsWith('\n') || text.endsWith('\r')) lines.pop();

      if (lines.length > REPO_INSTRUCTIONS_MAX_LINES) {
        lines = lines.slice(0, REPO_INSTRUCTIONS_MAX_LINES);
        truncated = true;
      }

      return {
        path: 'AGENTS.md',
        content: lines.join('\n'),
        truncated,
      };
    } finally {
      await opened.handle.close().catch(() => undefined);
    }
  } catch {
    return null;
  }
}
