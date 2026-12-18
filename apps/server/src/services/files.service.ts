import fs from 'node:fs/promises';
import path from 'node:path';
import { ApiError, IGNORED_PATH_SEGMENTS, TOOL_LIMITS } from '@mothership/shared';
import { assertInsideWorkspaces, runGitRaw, workspaceGitContext } from './git.service.js';
import { assertNotProtected, resolveSandboxPath } from '../agent/tools/sandbox.js';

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

export async function listWorkspaceFiles(
  workspaceId: string,
  root: string,
  options: { path?: string; maxDepth?: number } = {},
): Promise<WorkspaceFileTree> {
  const base = assertInsideWorkspaces(path.join(root, options.path ?? '.'));
  const maxDepth = Math.min(Math.max(options.maxDepth ?? 3, 1), 10);
  const statuses = await statusMap(root);

  const files: WorkspaceFileEntry[] = [];

  async function walk(directory: string, depth: number): Promise<void> {
    if (files.length >= MAX_ENTRIES) return;

    const children = await fs.readdir(directory, { withFileTypes: true });
    children.sort((a, b) => a.name.localeCompare(b.name));

    for (const child of children) {
      if (files.length >= MAX_ENTRIES) return;
      if (IGNORED_PATH_SEGMENTS.includes(child.name as (typeof IGNORED_PATH_SEGMENTS)[number])) {
        continue;
      }

      const absolute = path.join(directory, child.name);
      const relative = path.relative(root, absolute) || '.';

      if (child.isDirectory()) {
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

  const rootPath = assertInsideWorkspaces(root);
  const resolved = await resolveSandboxPath(
    { workspaceRoot: rootPath, mode: 'workspace_jail' },
    trimmed,
  );
  assertNotProtected(rootPath, resolved);

  const lexical = path.resolve(rootPath, trimmed);
  const relative = path.relative(rootPath, lexical);
  let cursor = rootPath;
  for (const segment of relative.split(path.sep)) {
    cursor = path.join(cursor, segment);
    const linkStats = await fs.lstat(cursor).catch(() => null);
    if (!linkStats) {
      throw new ApiError('NOT_FOUND', 'File not found');
    }
    if (linkStats.isSymbolicLink()) {
      throw new ApiError('VALIDATION_ERROR', 'Symbolic links cannot be previewed');
    }
  }

  const stats = await fs.stat(resolved).catch(() => null);
  if (!stats) {
    throw new ApiError('NOT_FOUND', 'File not found');
  }
  if (stats.isDirectory()) {
    throw new ApiError('VALIDATION_ERROR', 'Path is a directory, not a file');
  }

  // Read a bounded prefix so a pathological file cannot exhaust memory. The
  // 50 KB byte cap and 500-line cap match the `read_file` tool.
  const byteCap = TOOL_LIMITS.READ_FILE_MAX_BYTES;
  const handle = await fs.open(resolved, 'r');
  let buffer: Buffer;
  try {
    const readSize = Math.min(stats.size, byteCap);
    buffer = Buffer.alloc(readSize);
    if (readSize > 0) await handle.read(buffer, 0, readSize, 0);
  } finally {
    await handle.close();
  }

  if (buffer.includes(0)) {
    throw new ApiError('VALIDATION_ERROR', 'Binary files cannot be previewed');
  }

  let truncated = stats.size > byteCap;
  let text = buffer.toString('utf8');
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
    path: path.relative(rootPath, resolved).split(path.sep).join('/'),
    content: lines.join('\n'),
    total_lines: lines.length,
    truncated,
  };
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
): Promise<RepoInstructions | null> {
  try {
    const rootPath = assertInsideWorkspaces(workspaceRoot);
    const lexical = path.resolve(rootPath, 'AGENTS.md');

    const linkStats = await fs.lstat(lexical).catch(() => null);
    if (!linkStats || linkStats.isSymbolicLink() || !linkStats.isFile()) return null;

    const resolved = await resolveSandboxPath(
      { workspaceRoot: rootPath, mode: 'workspace_jail' },
      'AGENTS.md',
    );
    assertNotProtected(rootPath, resolved);

    const stats = await fs.stat(resolved).catch(() => null);
    if (!stats || !stats.isFile()) return null;

    const byteCap = REPO_INSTRUCTIONS_MAX_BYTES;
    const handle = await fs.open(resolved, 'r');
    let buffer: Buffer;
    try {
      const readSize = Math.min(stats.size, byteCap);
      buffer = Buffer.alloc(readSize);
      if (readSize > 0) await handle.read(buffer, 0, readSize, 0);
    } finally {
      await handle.close();
    }

    if (buffer.includes(0)) return null;

    let truncated = stats.size > byteCap;
    let text = buffer.toString('utf8');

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
  } catch {
    return null;
  }
}
