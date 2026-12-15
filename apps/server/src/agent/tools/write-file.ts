import fs from 'node:fs/promises';
import path from 'node:path';
import { writeFileArgsSchema, type ToolResult } from '@mothership/shared';
import { assertNotProtected, resolveSandboxPath, type SandboxContext } from './sandbox.js';

/**
 * Tool 3 — `write_file`.
 *
 * Writes only inside the jail, and never to `.git` or `.env` (PRD.md §4). The
 * parent directory must already exist, which prevents a write from creating a
 * tree that was never reviewed.
 */
export async function executeWriteFile(ctx: SandboxContext, rawArgs: unknown): Promise<ToolResult> {
  const args = writeFileArgsSchema.parse(rawArgs);
  const absolute = await resolveSandboxPath(ctx, args.path, { forWrite: true });

  assertNotProtected(ctx.workspaceRoot, absolute);

  const existing = await fs.stat(absolute).catch(() => null);

  if (existing?.isDirectory()) {
    return { ok: false, output: `Path is a directory, not a file: ${args.path}` };
  }

  await fs.writeFile(absolute, args.content, 'utf8');

  const bytes = Buffer.byteLength(args.content, 'utf8');
  const relative = path.relative(ctx.workspaceRoot, absolute);

  return {
    ok: true,
    output: `${existing ? 'Updated' : 'Created'} ${relative} (${bytes} bytes)`,
  };
}
