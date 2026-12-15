import fs from 'node:fs/promises';
import path from 'node:path';
import { IGNORED_PATH_SEGMENTS } from '@mothership/shared';
import { assertInsideWorkspaces, runGitRaw } from './git.service.js';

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
    cwd: root,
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
