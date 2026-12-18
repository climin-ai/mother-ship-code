import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Hono } from 'hono';
import { ApiError } from '@mothership/shared';
import { config } from '../config.js';
import { requireAdmin } from '../auth/middleware.js';
import { redactForLog } from '../lib/redact.js';

/**
 * System resource (docs/API.md §3.7).
 *
 * `GET /api/v1/health` is public and lives in app.ts. This route is admin-only
 * and reads host metrics directly — it never touches SQLite.
 */

/**
 * `statfs` fails on a path that does not exist yet (a freshly provisioned VPS
 * before the first clone). Walk up to the nearest existing ancestor so the top
 * bar always has real numbers for the volume that backs WORKSPACES_DIR.
 */
async function existingAncestor(target: string): Promise<string> {
  let current = path.resolve(target);

  for (;;) {
    try {
      await fs.stat(current);
      return current;
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return current;
      current = parent;
    }
  }
}

export function createSystemRoutes(): Hono {
  const system = new Hono();

  system.use('*', requireAdmin);

  system.get('/', async (c) => {
    try {
      const probePath = await existingAncestor(config.workspacesDir);
      const stats = await fs.statfs(probePath);
      const totalBytes = stats.blocks * stats.bsize;
      const freeBytes = stats.bfree * stats.bsize;

      return c.json({
        hostname: os.hostname(),
        // D2.1: a capability flag, never raw configuration or secrets.
        run_command_enabled: config.runCommandEnabled,
        ssd: {
          used_bytes: Math.max(0, totalBytes - freeBytes),
          total_bytes: totalBytes,
        },
      });
    } catch (error) {
      console.error('[system] VPS metrics unavailable', redactForLog(error));
      throw new ApiError('INTERNAL_ERROR', 'Server metrics are unavailable', {
        cause: 'statfs_failed',
      });
    }
  });

  return system;
}
