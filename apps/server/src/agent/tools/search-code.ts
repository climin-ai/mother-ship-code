import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { ApiError, TOOL_LIMITS, searchCodeArgsSchema, type ToolResult } from '@mothership/shared';
import {
  assertNotProtectedRequested,
  pathHasProtectedSegment,
} from '../../services/read-containment.js';
import { resolveSandboxPath, type SandboxContext } from './sandbox.js';

function isInside(root: string, candidate: string): boolean {
  if (candidate === root) return true;
  return candidate.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
}

/**
 * Tool 4 — `search_code`.
 *
 * ripgrep with a hard 5s timeout and a 50-match cap (PRD.md §4). Arguments are
 * passed as an array, never a shell string, so a query can never be executed.
 *
 * `--hidden` is deliberate (dotfiles are part of a repo), which is exactly why
 * protected paths are blocked before spawn and filtered again after resolution.
 */
export async function executeSearchCode(
  ctx: SandboxContext,
  rawArgs: unknown,
): Promise<ToolResult> {
  const args = searchCodeArgsSchema.parse(rawArgs);
  const requested = args.path ?? '.';
  assertNotProtectedRequested(requested.trim());

  const searchRoot = await resolveSandboxPath(ctx, requested);
  const rootReal = await fs.realpath(ctx.workspaceRoot).catch(() => {
    throw new ApiError('SANDBOX_VIOLATION', 'Workspace root is not accessible');
  });
  if (pathHasProtectedSegment(path.relative(rootReal, searchRoot))) {
    throw new ApiError('SANDBOX_VIOLATION', 'Blocked read of protected path');
  }

  const searchStats = await fs.lstat(searchRoot).catch(() => null);
  if (!searchStats) {
    throw new ApiError('NOT_FOUND', 'Path not found');
  }
  if (searchStats.isSymbolicLink()) {
    throw new ApiError('SANDBOX_VIOLATION', 'Symbolic link could not be resolved');
  }
  if (!searchStats.isFile() && !searchStats.isDirectory()) {
    throw new ApiError('VALIDATION_ERROR', 'Path is not a regular file or directory');
  }
  const searchRootReal = await fs.realpath(searchRoot).catch(() => {
    throw new ApiError('SANDBOX_VIOLATION', 'Path could not be resolved');
  });

  let result: { stdout: string; timedOut: boolean };
  try {
    result = await new Promise<{ stdout: string; timedOut: boolean }>((resolve, reject) => {
      const child = execFile(
        'rg',
        [
          '--line-number',
          '--no-heading',
          '--with-filename',
          '--color',
          'never',
          '--hidden',
          '--glob',
          '!.git/**',
          '--glob',
          '!node_modules/**',
          '--max-count',
          // Fetch one past the cap so "exactly at the limit" can be distinguished
          // from "there is more to see".
          String(TOOL_LIMITS.SEARCH_CODE_MAX_MATCHES + 1),
          '--',
          args.query,
          searchRoot,
        ],
        {
          timeout: TOOL_LIMITS.SEARCH_CODE_TIMEOUT_MS,
          maxBuffer: 8 * 1024 * 1024,
          killSignal: 'SIGKILL',
        },
        (error, stdout) => {
          const timedOut = Boolean(error && (error as { killed?: boolean }).killed);

          // ripgrep exits 1 when there are simply no matches — not a failure.
          if (error && !timedOut && (error as { code?: number }).code !== 1) {
            reject(error);
            return;
          }

          resolve({ stdout, timedOut });
        },
      );

      child.on('error', reject);
    });
  } catch {
    return { ok: false, output: 'Search could not be completed' };
  }

  type ResolvedLine = { display: string; rest: string };
  const pathCache = new Map<string, ResolvedLine | null>();

  const resolveLine = async (line: string): Promise<ResolvedLine | null> => {
    const separator = line.indexOf(':');
    if (separator <= 0) return null;

    const filePath = line.slice(0, separator);
    const rest = line.slice(separator);
    const absolute = path.isAbsolute(filePath)
      ? path.resolve(filePath)
      : path.resolve(searchRootReal, filePath);

    if (pathCache.has(absolute)) {
      const cached = pathCache.get(absolute);
      return cached ? { display: cached.display, rest } : null;
    }

    let resolved: string;
    try {
      resolved = await fs.realpath(absolute);
    } catch {
      pathCache.set(absolute, null);
      return null;
    }

    if (!isInside(searchRootReal, resolved)) {
      pathCache.set(absolute, null);
      return null;
    }

    const insideRoot = isInside(rootReal, resolved);
    const relativeRoot = insideRoot ? path.relative(rootReal, resolved) : '';
    const relativeSearch = path.relative(searchRootReal, resolved);
    const rawRelativeRoot = isInside(rootReal, absolute) ? path.relative(rootReal, absolute) : '';

    if (
      pathHasProtectedSegment(relativeRoot) ||
      pathHasProtectedSegment(relativeSearch) ||
      pathHasProtectedSegment(rawRelativeRoot)
    ) {
      pathCache.set(absolute, null);
      return null;
    }

    let display: string;
    if (insideRoot && relativeRoot.length > 0) {
      display = relativeRoot.split(path.sep).join('/');
    } else if (relativeSearch.length > 0) {
      display = relativeSearch.split(path.sep).join('/');
    } else {
      display = path.basename(resolved);
    }

    const entry = { display, rest };
    pathCache.set(absolute, entry);
    return { display: entry.display, rest };
  };

  const resolvedLines: ResolvedLine[] = [];
  for (const line of result.stdout.split('\n')) {
    if (line.trim().length === 0) continue;
    const resolved = await resolveLine(line);
    if (!resolved) continue;
    resolvedLines.push(resolved);
    if (resolvedLines.length > TOOL_LIMITS.SEARCH_CODE_MAX_MATCHES) break;
  }

  const matches = resolvedLines.slice(0, TOOL_LIMITS.SEARCH_CODE_MAX_MATCHES);
  const truncated = resolvedLines.length > TOOL_LIMITS.SEARCH_CODE_MAX_MATCHES || result.timedOut;
  const formatted = matches.map((match) => `${match.display}${match.rest}`).join('\n');

  if (matches.length === 0) {
    return {
      ok: true,
      output: result.timedOut ? 'Search timed out after 5s with no matches' : 'No matches found',
      ...(result.timedOut ? { truncated: true } : {}),
    };
  }

  return {
    ok: true,
    output: formatted,
    ...(truncated ? { truncated: true } : {}),
  };
}
