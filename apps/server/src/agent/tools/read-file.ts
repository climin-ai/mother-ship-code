import fs from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline';
import { ApiError, TOOL_LIMITS, readFileArgsSchema, type ToolResult } from '@mothership/shared';
import {
  assertNotProtectedRequested,
  openCanonicalReadFile,
  pathHasProtectedSegment,
} from '../../services/read-containment.js';
import { resolveSandboxPath, type SandboxContext } from './sandbox.js';

/**
 * Tool 2 — `read_file`.
 *
 * Streams lines instead of loading the file, so a pathological file cannot OOM
 * the VPS. Stops at the first applicable limit (500 lines or 50 KB) and says so
 * (PRD.md §4).
 */
export async function executeReadFile(ctx: SandboxContext, rawArgs: unknown): Promise<ToolResult> {
  const args = readFileArgsSchema.parse(rawArgs);
  const requested = args.path.trim();

  assertNotProtectedRequested(requested);

  const absolute = await resolveSandboxPath(ctx, args.path);
  const rootReal = await fs.realpath(ctx.workspaceRoot).catch(() => {
    throw new ApiError('SANDBOX_VIOLATION', 'Workspace root is not accessible');
  });
  if (pathHasProtectedSegment(path.relative(rootReal, absolute))) {
    throw new ApiError('SANDBOX_VIOLATION', 'Blocked read of protected path');
  }

  const opened = await openCanonicalReadFile(ctx.workspaceRoot, absolute, {
    missingCode: 'NOT_FOUND',
    missingMessage: 'File not found',
    nonRegularCode: 'VALIDATION_ERROR',
    nonRegularMessage: 'Path is not a regular file',
    directoryCode: 'VALIDATION_ERROR',
    directoryMessage: 'Path is a directory, not a file',
    symlinkCode: 'SANDBOX_VIOLATION',
    symlinkMessage: 'Symbolic links cannot be read',
    protectedMessage: 'Blocked read of protected path',
    changedCode: 'CONFLICT',
    changedMessage: 'File changed while it was being opened',
  });

  const startLine = args.startLine ?? 1;
  const endLine = args.endLine ?? Number.POSITIVE_INFINITY;

  const collected: string[] = [];
  let bytes = 0;
  let truncated = false;
  let lineNumber = 0;

  try {
    const stream = opened.handle.createReadStream({ encoding: 'utf8', autoClose: false });
    const reader = readline.createInterface({ input: stream, crlfDelay: Infinity });

    try {
      for await (const line of reader) {
        lineNumber += 1;

        if (lineNumber < startLine) continue;
        if (lineNumber > endLine) break;

        if (collected.length >= TOOL_LIMITS.READ_FILE_MAX_LINES) {
          truncated = true;
          break;
        }

        const lineBytes = Buffer.byteLength(line, 'utf8') + 1;
        if (bytes + lineBytes > TOOL_LIMITS.READ_FILE_MAX_BYTES) {
          truncated = true;
          break;
        }

        bytes += lineBytes;
        collected.push(line);
      }
    } finally {
      reader.close();
      stream.destroy();
    }
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError('VALIDATION_ERROR', 'Unable to read file');
  } finally {
    await opened.handle.close().catch(() => undefined);
  }

  if (collected.length === 0) {
    return { ok: true, output: '(no lines in the requested range)' };
  }

  const body = collected.join('\n');

  if (!truncated) {
    return { ok: true, output: body };
  }

  const firstLine = startLine;
  const lastLine = startLine + collected.length - 1;

  return {
    ok: true,
    truncated: true,
    output: `[lines ${firstLine}-${lastLine} — truncated at the first limit reached]\n${body}`,
  };
}
