import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { ApiError, isProtectedPathSegment, type PermissionMode } from '@mothership/shared';

/**
 * Canonical path-jail, permission enforcement and command restrictions
 * (PRD.md §4, docs/AUTH_SECURITY.md §3, docs/FEATURES.md Feature 4).
 *
 * Every tool resolves paths through here. Nothing else in the agent may touch
 * the filesystem directly, so there is exactly one place where a jail decision
 * is made.
 */

export interface SandboxContext {
  /** Canonical `${WORKSPACES_DIR}/<slug>` for the active workspace. */
  workspaceRoot: string;
  /** G? / C2: the workspace slug for the isolated runner path-jail and write-root validation. */
  workspaceSlug?: string;
  mode: PermissionMode;
  /**
   * Operator-provisioned extra mount for `extended_path`. Never accepted from
   * the client (docs/AUTH_SECURITY.md §3).
   */
  extendedRoot?: string;
  /** True only when the operator has provisioned host-wide access. */
  fullSsdEnabled?: boolean;
  /**
   * A5: the active run's abort signal. A tool that can block must stop when the
   * operator presses Stop, instead of leaving a child process behind.
   */
  abortSignal?: AbortSignal;
}

export type ToolName =
  | 'list_files'
  | 'read_file'
  | 'write_file'
  | 'search_code'
  | 'run_command'
  | 'git_diff'
  | 'web_fetch';

/** Tools that only read. They are allowed in `read_only` (and Chat Mode). */
const READ_ONLY_TOOLS: ReadonlySet<ToolName> = new Set([
  'list_files',
  'read_file',
  'search_code',
  'git_diff',
  'web_fetch',
]);

function violation(message: string, details?: Record<string, unknown>): ApiError {
  return new ApiError('SANDBOX_VIOLATION', message, details);
}

const O = fsSync.constants;
const NO_FOLLOW = O.O_NOFOLLOW ?? 0;
const DIRECTORY_FLAGS = O.O_RDONLY | (O.O_DIRECTORY ?? 0) | NO_FOLLOW;

function assertRealDirectoryRootSync(rootPath: string): void {
  let entry: fsSync.Stats;
  try {
    entry = fsSync.lstatSync(rootPath);
  } catch {
    throw violation('Workspace root is not accessible');
  }
  if (entry.isSymbolicLink()) throw violation('Workspace root cannot be a symbolic link');
  if (!entry.isDirectory()) throw violation('Workspace root is not accessible');

  let fd: number | null = null;
  try {
    fd = fsSync.openSync(rootPath, DIRECTORY_FLAGS);
    const opened = fsSync.fstatSync(fd);
    if (!opened.isDirectory()) throw violation('Workspace root is not accessible');
    if (opened.dev !== entry.dev || opened.ino !== entry.ino) {
      throw violation('Workspace root identity changed during validation');
    }
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw violation('Workspace root is not accessible');
  } finally {
    if (fd !== null) {
      try {
        fsSync.closeSync(fd);
      } catch {
        // Descriptor cleanup is best effort.
      }
    }
  }
}

async function assertRealDirectoryRoot(rootPath: string): Promise<void> {
  let entry: fsSync.Stats;
  try {
    entry = await fs.lstat(rootPath);
  } catch {
    throw violation('Workspace root is not accessible');
  }
  if (entry.isSymbolicLink()) throw violation('Workspace root cannot be a symbolic link');
  if (!entry.isDirectory()) throw violation('Workspace root is not accessible');

  let handle: Awaited<ReturnType<typeof fs.open>> | null = null;
  try {
    handle = await fs.open(rootPath, DIRECTORY_FLAGS);
    const opened = await handle.stat({ bigint: false });
    if (!opened.isDirectory()) throw violation('Workspace root is not accessible');
    if (opened.dev !== entry.dev || opened.ino !== entry.ino) {
      throw violation('Workspace root identity changed during validation');
    }
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw violation('Workspace root is not accessible');
  } finally {
    if (handle) await handle.close().catch(() => undefined);
  }
}

/**
 * C2: canonical containment check for a workspaces root. Shared by the server
 * and the isolated runner so both enforce the same realpath-aware jail.
 */
export function assertInsideRoot(target: string, workspacesDir: string): string {
  const root = path.resolve(workspacesDir);
  const resolved = path.resolve(target);

  const escapes = (candidate: string, base: string): boolean =>
    candidate === base || !candidate.startsWith(base + path.sep);

  if (escapes(resolved, root)) {
    throw violation('Path escapes the permitted workspace root');
  }

  assertRealDirectoryRootSync(root);

  try {
    const entry = fsSync.lstatSync(resolved);
    if (entry.isSymbolicLink()) {
      throw violation('Symbolic links cannot be used as workspace roots');
    }
  } catch (error) {
    if (error instanceof ApiError) throw error;
  }

  const relative = path.relative(root, resolved);
  const firstSegment = relative.split(path.sep)[0];
  if (firstSegment && firstSegment !== '..') {
    try {
      const first = fsSync.lstatSync(path.join(root, firstSegment));
      if (first.isSymbolicLink()) {
        throw violation('Path escapes the permitted workspace root through a symlink');
      }
    } catch (error) {
      if (error instanceof ApiError) throw error;
    }
  }

  let realRoot: string;
  try {
    realRoot = fsSync.realpathSync(root);
  } catch {
    throw violation('Workspace root is not accessible');
  }

  let real = resolved;
  try {
    real = fsSync.realpathSync(resolved);
  } catch {
    try {
      real = path.join(fsSync.realpathSync(path.dirname(resolved)), path.basename(resolved));
    } catch {
      real = resolved;
    }
  }

  if (escapes(real, realRoot)) {
    throw violation('Path escapes the permitted workspace root through a symlink');
  }

  return resolved;
}

/**
 * Roots a request may touch, in precedence order. The narrowest matching root is
 * used for the protected-path check so `.git` is judged relative to the repo.
 */
export function allowedRoots(ctx: SandboxContext): string[] {
  const roots = [path.resolve(ctx.workspaceRoot)];

  if (ctx.mode === 'extended_path') {
    if (!ctx.extendedRoot) {
      throw violation('Extended VPS Path is not provisioned on this deployment');
    }
    roots.push(path.resolve(ctx.extendedRoot));
  }

  if (ctx.mode === 'full_ssd') {
    if (!ctx.fullSsdEnabled) {
      throw violation('Full VPS SSD is not provisioned on this deployment');
    }
    roots.push(path.parse(path.resolve(ctx.workspaceRoot)).root);
  }

  return roots;
}

function isInside(root: string, candidate: string): boolean {
  if (candidate === root) return true;
  return candidate.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
}

/** Canonicalise a path that must already exist. */
async function canonicalExisting(candidate: string): Promise<string> {
  try {
    return await fs.realpath(candidate);
  } catch {
    throw new ApiError('NOT_FOUND', 'Path does not exist inside the workspace');
  }
}

/**
 * Resolve `requested` to a canonical absolute path and prove it stays inside an
 * allowed root.
 *
 * `realpath` is what defeats symlink escapes: a symlink inside the jail that
 * points at `/etc` resolves to `/etc`, which then fails the containment check.
 * For a path that does not exist yet, the *parent* is canonicalised and the
 * final segment is appended, so a write cannot be smuggled through a symlinked
 * directory.
 */
export async function resolveSandboxPath(
  ctx: SandboxContext,
  requested: string,
  options: { forWrite?: boolean } = {},
): Promise<string> {
  const roots = allowedRoots(ctx);
  const primaryRoot = roots[0] as string;

  if (requested.includes('\0')) {
    throw violation('Path contains a null byte');
  }

  for (const root of roots) {
    await assertRealDirectoryRoot(root);
  }

  const trimmed = requested.trim();
  const target = path.isAbsolute(trimmed)
    ? path.resolve(trimmed)
    : path.resolve(primaryRoot, trimmed);

  // Lexical containment first: cheap rejection of obvious traversal before any
  // filesystem work, and it keeps the error message useful.
  const lexicallyAllowed = roots.some((root) => isInside(root, target));
  if (!lexicallyAllowed) {
    throw violation('Path escapes the permitted workspace roots');
  }

  const canonical = await canonicalFor(target, options.forWrite === true);

  const canonicalRoots: string[] = [];
  for (const root of roots) {
    try {
      canonicalRoots.push(await fs.realpath(root));
    } catch {
      throw violation('Workspace root is not accessible');
    }
  }
  const matchedRoot = canonicalRoots.find((root) => isInside(root, canonical));

  if (!matchedRoot) {
    throw violation('Resolved path escapes the permitted workspace roots');
  }

  return canonical;
}

async function canonicalFor(target: string, forWrite: boolean): Promise<string> {
  try {
    return await fs.realpath(target);
  } catch {
    // The target does not exist yet.
    if (!forWrite) {
      // Reads may not invent paths; let the tool report a clean NOT_FOUND.
      const parent = await canonicalExisting(path.dirname(target)).catch(() => {
        throw new ApiError('NOT_FOUND', 'Path does not exist inside the workspace');
      });
      return path.join(parent, path.basename(target));
    }

    // Writes must land in an existing directory (docs/AUTH_SECURITY.md §5).
    const parent = await fs.realpath(path.dirname(target)).catch(() => {
      throw new ApiError('VALIDATION_ERROR', 'Parent directory does not exist');
    });

    return path.join(parent, path.basename(target));
  }
}

/**
 * `.git` and `.env` are untouchable through both file and shell tools, in every
 * permission mode, including Full VPS SSD.
 */
export function assertNotProtected(workspaceRoot: string, absolutePath: string): void {
  const relative = path.relative(path.resolve(workspaceRoot), absolutePath);
  const segments = relative.split(path.sep);

  for (const segment of segments) {
    if (isProtectedPathSegment(segment)) {
      throw violation('Protected path cannot be modified', {
        path: relative,
        segment,
      });
    }
  }
}

/**
 * Destructive command patterns (PRD.md §4). This is a denylist, so it is a
 * backstop rather than the primary control: the primary controls are the
 * non-root user, the 60s timeout, the output cap and the path-jail.
 */
const DESTRUCTIVE_COMMAND_PATTERNS: ReadonlyArray<{ pattern: RegExp; reason: string }> = [
  {
    pattern:
      /\brm\s+(-[a-zA-Z]*\s+)*(-[a-zA-Z]*r[a-zA-Z]*f|-[a-zA-Z]*f[a-zA-Z]*r)\s+(\/|\/\*|~|\$HOME)\s*$/i,
    reason: 'recursive delete of a root path',
  },
  { pattern: /\brm\s+-[a-zA-Z]*r[a-zA-Z]*f?\s+\/(\s|$)/i, reason: 'recursive delete of /' },
  { pattern: /(^|[\s;&|])sudo(\s|$)/i, reason: 'privilege escalation' },
  { pattern: /(^|[\s;&|])su(\s+-)?(\s|$)/i, reason: 'user switching' },
  { pattern: /\bchmod\s+(-[a-zA-Z]+\s+)*777(\s|$)/i, reason: 'world-writable permissions' },
  { pattern: /\bchmod\s+(-[a-zA-Z]+\s+)*[0-7]?777(\s|$)/i, reason: 'world-writable permissions' },
  { pattern: /\bmkfs(\.[a-z0-9]+)?(\s|$)/i, reason: 'filesystem formatting' },
  { pattern: /\bdd\b[^|;]*\bof=\/dev\//i, reason: 'raw device write' },
  { pattern: /(^|[\s;&|])shutdown(\s|$)/i, reason: 'host shutdown' },
  { pattern: /(^|[\s;&|])reboot(\s|$)/i, reason: 'host reboot' },
  { pattern: /(^|[\s;&|])halt(\s|$)/i, reason: 'host halt' },
  { pattern: /:\(\)\s*\{.*\}\s*;\s*:/, reason: 'fork bomb' },
  { pattern: /\b(>|>>)\s*\/dev\/(sd|nvme|hd)/i, reason: 'raw device write' },
  { pattern: /\bkill(all)?\s+-9\s+(-1|1)(\s|$)/i, reason: 'kill every process' },
  { pattern: /\bcrontab\b\s+-r/i, reason: 'removing scheduled jobs' },
  {
    pattern: /--no-preserve-root/i,
    reason: 'root filesystem delete',
  },
];

/** Verbs and redirections that mutate the filesystem through a shell. */
const MUTATING_SHELL_PATTERN =
  /(\brm\b|\bmv\b|\bcp\b|\btee\b|\bsed\s+-i|\btruncate\b|\bchmod\b|\bchown\b|\bln\b|\bmkdir\b|\btouch\b|\bdd\b|>>?|\bgit\s+(checkout|reset|clean|rm)\b)/i;

/**
 * Shell verbs whose arguments name a filesystem target.
 *
 * `cp` and `tee` write just as effectively as `mv`, and `dd of=` does too; they
 * were left out of the first pass, so a command could still write into a sibling
 * workspace or the data volume without being a delete.
 */
const TARGETED_SHELL_VERBS = /\b(rm|mv|cp|tee|chmod|chown|touch|mkdir|ln|dd|truncate)\b/i;

/**
 * B3: the paths a shell write must never reach.
 *
 * The data directory holds `mothership.db`; the workspaces root holds every other
 * tenant's checkout. This is a backstop — `cd / && rm -rf app/data` still slips
 * past, which is why C2 exists — but the direct forms are closed here.
 */
export interface RestrictedRoots {
  dataDir?: string;
  workspacesDir?: string;
}

function forbiddenTarget(
  target: string,
  ctx: SandboxContext,
  roots: RestrictedRoots,
): string | null {
  // `dir/*` names the directory itself, so a trailing glob is not a separate path.
  const resolved = path.resolve(ctx.workspaceRoot, target).replace(/\/\*+$/, '');
  const dataDir = roots.dataDir ? path.resolve(roots.dataDir) : null;
  const workspacesDir = roots.workspacesDir ? path.resolve(roots.workspacesDir) : null;
  const workspaceRoot = path.resolve(ctx.workspaceRoot);

  const within = (child: string, parent: string): boolean =>
    child === parent || child.startsWith(parent + path.sep);

  if (dataDir && within(resolved, dataDir)) return 'the application data directory';
  if (workspacesDir) {
    if (resolved === workspacesDir) return 'the workspaces root';
    if (within(resolved, workspacesDir) && !within(resolved, workspaceRoot))
      return 'another workspace';
  }

  return null;
}

/**
 * The arguments of a mutating shell command, without flags, modes or operators.
 *
 * Quoted paths are kept whole: a data directory under a path with a space must
 * still be recognised, and splitting on whitespace alone would miss it.
 */
function shellTargets(command: string): string[] {
  const tokens: string[] = [];
  // The bare-token group must exclude quotes, or `of="/x"` is captured as one
  // token and the quoted path never gets checked.
  const pattern = /"([^"]*)"|'([^']*)'|([^\s;&|"']+)/g;

  for (const match of command.matchAll(pattern)) {
    const token = match[1] ?? match[2] ?? match[3] ?? '';

    if (token.length === 0) continue;
    if (token.startsWith('-')) continue;
    if (/^[0-7]{3,4}$/.test(token)) continue;
    if (/^(rm|mv|chmod|chown)$/i.test(token)) continue;

    tokens.push(token);
  }

  return tokens;
}

export interface CommandCheck {
  ok: boolean;
  reason?: string;
}

/** Reject destructive commands and shell writes to protected paths. */
export function checkCommand(
  command: string,
  ctx?: SandboxContext,
  roots: RestrictedRoots = {},
): CommandCheck {
  const trimmed = command.trim();

  if (trimmed.length === 0) {
    return { ok: false, reason: 'Empty command' };
  }

  for (const { pattern, reason } of DESTRUCTIVE_COMMAND_PATTERNS) {
    if (pattern.test(trimmed)) {
      return { ok: false, reason: `Blocked destructive command: ${reason}` };
    }
  }

  // B3: a mutating command must not name the data volume or another workspace.
  // Redirections count as mutations too, not only the targeted verb list.
  if (ctx && (TARGETED_SHELL_VERBS.test(trimmed) || MUTATING_SHELL_PATTERN.test(trimmed))) {
    for (const target of shellTargets(trimmed)) {
      const forbidden = forbiddenTarget(target, ctx, roots);
      if (forbidden) {
        return { ok: false, reason: `Blocked shell write to ${forbidden}: ${target}` };
      }
    }
  }

  // `.git` / `.env` must not be rewritten through a shell either.
  if (MUTATING_SHELL_PATTERN.test(trimmed)) {
    const protectedReference = /(^|[\s/'"=])(\.git|\.env)(\/|[\s'"]|$)/i.exec(trimmed);
    if (protectedReference) {
      return {
        ok: false,
        reason: `Blocked shell write to protected path: ${protectedReference[2]}`,
      };
    }
  }

  return { ok: true };
}

/**
 * Whether a call must be paused for the one-time approval in docs/API.md §3.6.
 *
 * `read_only` blocks rather than prompts, and the workspace modes never prompt.
 */
export function requiresApproval(ctx: SandboxContext, tool: ToolName): boolean {
  if (ctx.mode === 'full_ssd') return true;

  if (ctx.mode === 'extended_path') {
    return tool === 'write_file' || tool === 'run_command';
  }

  return false;
}

/** `read_only` refuses mutations outright instead of asking. */
export function assertToolAllowed(ctx: SandboxContext, tool: ToolName): void {
  if (ctx.mode === 'read_only' && !READ_ONLY_TOOLS.has(tool)) {
    throw violation(`${tool} is not available in Read-Only SSD mode`, { tool, mode: ctx.mode });
  }

  // Unprovisioned elevated modes must fail loudly, never silently downgrade.
  if (ctx.mode === 'extended_path' && !ctx.extendedRoot) {
    throw violation('Extended VPS Path is not provisioned on this deployment');
  }

  if (ctx.mode === 'full_ssd' && !ctx.fullSsdEnabled) {
    throw violation('Full VPS SSD is not provisioned on this deployment');
  }
}
