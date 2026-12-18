import fs from 'node:fs/promises';
import type { Dirent } from 'node:fs';
import path from 'node:path';
import {
  ApiError,
  IGNORED_PATH_SEGMENTS,
  TOOL_LIMITS,
  isProtectedPathSegment,
  listFilesArgsSchema,
  type ToolResult,
} from '@mothership/shared';
import {
  assertNotProtectedRequested,
  pathHasProtectedSegment,
} from '../../services/read-containment.js';
import { resolveSandboxPath, type SandboxContext } from './sandbox.js';

/**
 * Tool 1 — `list_files`.
 *
 * Bounded traversal inside the jail. `.git/` and `node_modules/` are skipped so
 * the agent never wastes context on them (PRD.md §4).
 */
export async function executeListFiles(ctx: SandboxContext, rawArgs: unknown): Promise<ToolResult> {
  const args = listFilesArgsSchema.parse(rawArgs ?? {});
  const requested = args.path ?? '.';
  assertNotProtectedRequested(requested.trim());

  const base = await resolveSandboxPath(ctx, requested);
  const rootReal = await fs.realpath(ctx.workspaceRoot).catch(() => {
    throw new ApiError('SANDBOX_VIOLATION', 'Workspace root is not accessible');
  });
  if (pathHasProtectedSegment(path.relative(rootReal, base))) {
    throw new ApiError('SANDBOX_VIOLATION', 'Blocked read of protected path');
  }

  const baseStats = await fs.lstat(base).catch(() => null);
  if (!baseStats) {
    throw new ApiError('NOT_FOUND', 'Path not found');
  }
  if (baseStats.isSymbolicLink()) {
    throw new ApiError('SANDBOX_VIOLATION', 'Symbolic link could not be resolved');
  }

  const relativeBase = path.relative(rootReal, base).split(path.sep).join('/') || '.';
  if (baseStats.isFile()) {
    return { ok: true, output: relativeBase };
  }
  if (!baseStats.isDirectory()) {
    throw new ApiError('VALIDATION_ERROR', 'Path is not a directory or regular file');
  }

  const maxDepth = args.maxDepth ?? 3;
  const entries: string[] = [];
  let truncated = false;

  async function walk(directory: string, depth: number): Promise<void> {
    if (entries.length >= TOOL_LIMITS.LIST_FILES_MAX_ENTRIES) {
      truncated = true;
      return;
    }

    let children: Dirent[];
    try {
      children = await fs.readdir(directory, { withFileTypes: true });
    } catch {
      throw new ApiError('VALIDATION_ERROR', 'Directory could not be read');
    }
    children.sort((a, b) => a.name.localeCompare(b.name));

    for (const child of children) {
      if (isIgnoredChild(child.name)) continue;
      if (entries.length >= TOOL_LIMITS.LIST_FILES_MAX_ENTRIES) {
        truncated = true;
        return;
      }

      const absolute = path.join(directory, child.name);
      const relative = path.relative(rootReal, absolute).split(path.sep).join('/') || '.';

      if (child.isDirectory()) {
        const stats = await fs.lstat(absolute).catch(() => null);
        if (!stats || stats.isSymbolicLink() || !stats.isDirectory()) continue;
        entries.push(`${relative}/`);

        if (depth < maxDepth) {
          await walk(absolute, depth + 1);
        } else {
          truncated = true;
        }
      } else {
        entries.push(relative);
      }

      if (entries.length >= TOOL_LIMITS.LIST_FILES_MAX_ENTRIES) {
        truncated = true;
        return;
      }
    }
  }

  await walk(base, 1);

  return {
    ok: true,
    output: entries.length > 0 ? entries.join('\n') : '(empty directory)',
    ...(truncated ? { truncated: true } : {}),
  };
}

function isIgnoredChild(name: string): boolean {
  return (
    IGNORED_PATH_SEGMENTS.includes(name as (typeof IGNORED_PATH_SEGMENTS)[number]) ||
    isProtectedPathSegment(name)
  );
}
