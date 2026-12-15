import fs from 'node:fs';
import readline from 'node:readline';
import {
  TOOL_LIMITS,
  isProtectedPathSegment,
  readFileArgsSchema,
  type ToolResult,
} from '@mothership/shared';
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
  const absolute = await resolveSandboxPath(ctx, args.path);

  /**
   * B3: the prompt told the model it could not read `.env`, and the tool happily
   * returned it. The file is refused here so the claim is true; `.env.example`
   * and `.env.sample` stay readable because they carry no credentials.
   */
  if (args.path.split('/').some((segment) => isProtectedPathSegment(segment))) {
    return { ok: false, output: `Blocked read of protected path: ${args.path}` };
  }

  const stats = await fs.promises.stat(absolute).catch(() => null);

  if (!stats) {
    return { ok: false, output: `File not found: ${args.path}` };
  }

  if (stats.isDirectory()) {
    return { ok: false, output: `Path is a directory, not a file: ${args.path}` };
  }

  const startLine = args.startLine ?? 1;
  const endLine = args.endLine ?? Number.POSITIVE_INFINITY;

  const collected: string[] = [];
  let bytes = 0;
  let truncated = false;
  let lineNumber = 0;

  const stream = fs.createReadStream(absolute, { encoding: 'utf8' });
  const reader = readline.createInterface({ input: stream, crlfDelay: Infinity });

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

  reader.close();
  stream.destroy();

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
