import fs from 'node:fs/promises';
import path from 'node:path';
import {
  IGNORED_PATH_SEGMENTS,
  TOOL_LIMITS,
  listFilesArgsSchema,
  type ToolResult,
} from '@mothership/shared';
import { resolveSandboxPath, type SandboxContext } from './sandbox.js';

/**
 * Tool 1 — `list_files`.
 *
 * Bounded traversal inside the jail. `.git/` and `node_modules/` are skipped so
 * the agent never wastes context on them (PRD.md §4).
 */
export async function executeListFiles(ctx: SandboxContext, rawArgs: unknown): Promise<ToolResult> {
  const args = listFilesArgsSchema.parse(rawArgs ?? {});
  const base = await resolveSandboxPath(ctx, args.path ?? '.');

  const maxDepth = args.maxDepth ?? 3;
  const entries: string[] = [];
  let truncated = false;

  async function walk(directory: string, depth: number): Promise<void> {
    if (entries.length >= TOOL_LIMITS.LIST_FILES_MAX_ENTRIES) {
      truncated = true;
      return;
    }

    const children = await fs.readdir(directory, { withFileTypes: true });
    children.sort((a, b) => a.name.localeCompare(b.name));

    for (const child of children) {
      if (IGNORED_PATH_SEGMENTS.includes(child.name as (typeof IGNORED_PATH_SEGMENTS)[number])) {
        continue;
      }

      const absolute = path.join(directory, child.name);
      const relative = path.relative(ctx.workspaceRoot, absolute) || '.';

      if (child.isDirectory()) {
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

  const stats = await fs.stat(base).catch(() => null);

  if (stats?.isFile()) {
    return { ok: true, output: path.relative(ctx.workspaceRoot, base) };
  }

  await walk(base, 1);

  return {
    ok: true,
    output: entries.length > 0 ? entries.join('\n') : '(empty directory)',
    ...(truncated ? { truncated: true } : {}),
  };
}
