import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ApiError } from '@mothership/shared';
import { shellEnv } from '../shell-env.js';
import { config } from '../config.js';
import { assertInsideRoot } from '../agent/tools/sandbox-core.js';
import { parsePlan, PLAN_MAX_BYTES } from './plan-parser.js';

/**
 * Git operations against the VPS SSD (ARCHITECTURE.md §3.1, §3.3).
 *
 * Every call goes through `execFile` with an argument array — never a shell
 * string — so a repository name or PAT can never be interpreted as shell syntax
 * (docs/AUTH_SECURITY.md §5).
 */

const CLONE_TIMEOUT_MS = 180_000;
const GIT_TIMEOUT_MS = 60_000;
const MAX_BUFFER_BYTES = 16 * 1024 * 1024;

export interface GitResult {
  stdout: string;
  stderr: string;
}

/**
 * Why a raw git call did not exit normally. `null` means git ran and exited.
 *
 * D5-R17: `execFile` reports a buffer overflow or a spawn failure with a *string*
 * code, not a number. Collapsing those to exit code 1 made them indistinguishable
 * from `git diff --no-index` finding a difference.
 */
export type GitProcessFailure = 'timeout' | 'aborted' | 'buffer' | 'spawn' | null;

export interface GitRawResult extends GitResult {
  exitCode: number;
  /** True when the command was killed by the timeout, not exited normally. */
  killed: boolean;
  /** Explicit process-level failure, or null when git exited on its own. */
  failure: GitProcessFailure;
}

/**
 * Git runs repository hooks as the server user, so it gets the same filtered
 * environment as the shell rather than the server's full process.env.
 *
 * H1/SEC-01: no system or global config is ever read, and git can never prompt.
 */
export function gitEnv(): NodeJS.ProcessEnv {
  return {
    ...shellEnv(),
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_ASKPASS: '/bin/false',
  };
}

/**
 * H1/SEC-01: the agent's shell (a separate container) shares each workspace's
 * `.git` directory with this process. Anything it writes there is attacker-
 * controlled, and git executes several things named in repository config or
 * hooks. These command-line overrides beat `.git/config`, so they are prepended
 * to every server-side git call.
 *
 *  - `core.hooksPath=/dev/null`  no repository hook can run (pre-commit, pre-push, ...)
 *  - `core.fsmonitor=false`      `git status` / `git diff` cannot run a monitor command
 *  - `credential.helper=`        resets the list; a planted helper is never asked
 *  - `commit.gpgsign` / `tag.gpgsign` / `push.gpgSign` false  no gpg program is invoked
 *  - `protocol.ext.allow=never`  `ext::<command>` URLs are refused
 *  - `core.sshCommand=/bin/false` no SSH command can be launched
 */
export const GIT_HARDENING_ARGS: readonly string[] = [
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'core.fsmonitor=false',
  '-c',
  'credential.helper=',
  '-c',
  'commit.gpgsign=false',
  '-c',
  'tag.gpgsign=false',
  '-c',
  'push.gpgSign=false',
  '-c',
  'protocol.ext.allow=never',
  '-c',
  'core.sshCommand=/bin/false',
  '-c',
  'http.followRedirects=false',
  '-c',
  'push.followTags=false',
  '-c',
  'push.recurseSubmodules=no',
];

/**
 * H1/SEC-01: config keys a workspace's own `.git/config` may not contain when
 * the server runs git there. Each one either names a program git will execute
 * (filters, textconv, external diff, merge drivers, credential helpers, ssh,
 * proxy, pager, editor), redirects where credentials/objects come from (`url.*`,
 * `http.*`, `include.*`, alternates), or changes repository interpretation
 * (`extensions.*`, `core.bare`, `core.worktree`). Ordinary keys (`user.*`,
 * `branch.*`, `core.filemode`, `remote.origin.fetch`, ...) are untouched.
 */
const BLOCKED_CONFIG_KEY =
  /^(filter\.|diff\.external$|diff\..+\.(textconv|command)$|merge\..+\.(driver|recursive)$|credential\.|include\.|includeif\.|url\.|https?\.|protocol\.|submodule\.|gpg\.|alias\.|mergetool\.|difftool\.|pager\.|sendemail\.|extensions\.|core\.(hookspath|fsmonitor|sshcommand|gitproxy|pager|editor|askpass|attributesfile|worktree|alternaterefscommand)$|remote\..+\.(uploadpack|receivepack|proxy|proxyauthmethod|vcs)$|sequence\.editor$|rebase\.instructionformat$)/;

/** SEC-02: a remote URL must be a canonical GitHub HTTPS repository URL. */
const REMOTE_URL_KEY = /^remote\..+\.(url|pushurl)$/i;

export interface CanonicalGitHubRepository {
  owner: string;
  name: string;
  /** Canonical web/API URL without a trailing `.git`. */
  repoUrl: string;
  /** Canonical HTTPS clone/push URL. */
  cloneUrl: string;
  /** Case-insensitive identity key (`owner/name`). */
  key: string;
}

const GITHUB_OWNER_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const GITHUB_REPO_NAME_PATTERN = /^[A-Za-z0-9._-]{1,100}$/;
const GITHUB_REPO_URL_PATTERN = /^https:\/\/github\.com\/([^/]+)\/([^/]+?)\/?$/i;

/**
 * SEC-02/A-R5: derive one canonical GitHub repository identity from trusted
 * application state (`workspaces.repo_url`). Parsing is idempotent: both the
 * canonical web URL and the canonical `.git` clone URL resolve to the same
 * identity. Rejects credentials, alternate hosts, ports, query strings,
 * fragments, local paths, file URLs and repeated/ambiguous `.git` suffixes.
 */
export function tryParseCanonicalGitHubRepo(raw: string): CanonicalGitHubRepository | null {
  const value = raw.trim();
  const match = GITHUB_REPO_URL_PATTERN.exec(value);
  if (!match?.[1] || !match[2]) return null;

  const owner = match[1];
  let name = match[2];
  if (name.toLowerCase().endsWith('.git')) {
    name = name.slice(0, -4);
    // Repeated transport suffixes are ambiguous, not a canonical repository name.
    if (name.toLowerCase().endsWith('.git')) return null;
  }

  if (
    !GITHUB_OWNER_PATTERN.test(owner) ||
    !GITHUB_REPO_NAME_PATTERN.test(name) ||
    name.includes('..') ||
    /^\.+$/.test(name)
  ) {
    return null;
  }

  return {
    owner,
    name,
    repoUrl: `https://github.com/${owner}/${name}`,
    cloneUrl: `https://github.com/${owner}/${name}.git`,
    key: `${owner}/${name}`.toLowerCase(),
  };
}

export function parseCanonicalGitHubRepo(raw: string): CanonicalGitHubRepository {
  const parsed = tryParseCanonicalGitHubRepo(raw);
  if (!parsed) {
    throw new ApiError('VALIDATION_ERROR', 'repo_url must be a GitHub HTTPS repository URL');
  }
  return parsed;
}

export type GitObjectId = string & { readonly __brand: 'GitObjectId' };

const GIT_OBJECT_ID_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;

/**
 * A-R12: one typed validator for external Git/GitHub commit identities used as
 * shipping evidence. Accepts supported 40/64-hex object IDs, normalizes case,
 * and rejects malformed, missing or all-zero values. This is evidence validation
 * only; repository snapshot/blob calculations retain their separate assumptions.
 */
export function parseGitObjectId(value: unknown): GitObjectId | null {
  if (typeof value !== 'string' || !GIT_OBJECT_ID_PATTERN.test(value)) return null;
  if (/^0+$/.test(value)) return null;
  return value.toLowerCase() as GitObjectId;
}

export function sameGitHubRepository(a: string, b: string): boolean {
  const left = tryParseCanonicalGitHubRepo(a);
  const right = tryParseCanonicalGitHubRepo(b);
  return left !== null && right !== null && left.key === right.key;
}

export interface ValidatedGitHubPullRequestUrl {
  owner: string;
  name: string;
  number: number;
  /** Canonical URL built from the approved repository identity and positive PR number. */
  url: string;
}

/**
 * A-R5: one shared GitHub pull-request URL validator. Requires the approved
 * HTTPS origin, exact repository (case-insensitive owner/name), expected
 * `/pull/<positive number>` path and, when supplied, a matching positive PR
 * number. Returns the canonical URL rather than echoing unvalidated upstream text.
 */
export function validateGitHubPullRequestUrl(
  raw: unknown,
  canonical: CanonicalGitHubRepository,
  expectedNumber?: number,
): ValidatedGitHubPullRequestUrl | null {
  if (typeof raw !== 'string' || raw.trim().length === 0) return null;

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }

  if (
    parsed.protocol !== 'https:' ||
    parsed.hostname !== 'github.com' ||
    parsed.origin !== 'https://github.com' ||
    parsed.port !== '' ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.search !== '' ||
    parsed.hash !== ''
  ) {
    return null;
  }

  const match = /^\/([^/]+)\/([^/]+)\/pull\/([1-9]\d*)$/.exec(parsed.pathname);
  if (!match?.[1] || !match[2] || !match[3]) return null;

  const owner = match[1];
  const name = match[2];
  if (!GITHUB_OWNER_PATTERN.test(owner) || !GITHUB_REPO_NAME_PATTERN.test(name)) return null;
  if (`${owner}/${name}`.toLowerCase() !== canonical.key) return null;

  const number = Number(match[3]);
  if (!Number.isSafeInteger(number) || number <= 0) return null;
  if (
    expectedNumber !== undefined &&
    (!Number.isSafeInteger(expectedNumber) || expectedNumber <= 0 || expectedNumber !== number)
  ) {
    return null;
  }

  return {
    owner: canonical.owner,
    name: canonical.name,
    number,
    url: `https://github.com/${canonical.owner}/${canonical.name}/pull/${number}`,
  };
}

export interface GitConfigEntry {
  key: string;
  value: string;
  /** True only for a valueless Git config key (Git boolean `true`). */
  implicit?: true;
}

/** Parse `git config --list -z` output (`key\nvalue\0` or `key\0` records). */
export function parseGitConfigList(raw: string): GitConfigEntry[] {
  const entries: GitConfigEntry[] = [];
  for (const record of raw.split('\0')) {
    if (record.length === 0) continue;
    const newline = record.indexOf('\n');
    entries.push(
      newline === -1
        ? { key: record, value: '', implicit: true }
        : { key: record.slice(0, newline), value: record.slice(newline + 1) },
    );
  }
  return entries;
}

/** Git boolean semantics: true/yes/on/1, false/no/off/0 or explicit empty; null invalid. */
export function parseGitBoolean(entry: GitConfigEntry): boolean | null {
  if (entry.implicit) return true;
  const value = entry.value.trim().toLowerCase();
  if (value === 'true' || value === 'yes' || value === 'on' || value === '1') return true;
  if (value === 'false' || value === 'no' || value === 'off' || value === '0' || value === '') {
    return false;
  }
  return null;
}

const PUBLISHING_CONFIG_KEY =
  /^(remote\..+\.(push|tagopt|mirror)|remote\.pushdefault|branch\..+\.pushremote)$/i;

/** Returns the first offending key, or null when the config is acceptable. */
export function findUnsafeGitConfigKey(entries: readonly GitConfigEntry[]): string | null {
  for (const entry of entries) {
    const { key, value } = entry;
    const lower = key.toLowerCase();
    if (BLOCKED_CONFIG_KEY.test(lower)) return key;
    if (lower === 'core.bare' && parseGitBoolean(entry) !== false) return key;
    if (lower === 'push.followtags' && parseGitBoolean(entry) !== false) return key;
    if (PUBLISHING_CONFIG_KEY.test(lower)) {
      if (lower.endsWith('.mirror') && parseGitBoolean(entry) === false) continue;
      if (lower.endsWith('.tagopt') && value.trim().toLowerCase() === '--no-tags') continue;
      if (
        lower === 'push.recursesubmodules' &&
        ['no', 'false', 'off', '0', ''].includes(value.trim().toLowerCase()) &&
        !entry.implicit
      )
        continue;
      return key;
    }
    if (lower === 'push.recursesubmodules') {
      if (entry.implicit) return key;
      if (!['no', 'false', 'off', '0', ''].includes(value.trim().toLowerCase())) return key;
    }
    if (REMOTE_URL_KEY.test(lower) && tryParseCanonicalGitHubRepo(value) === null) return key;
  }
  return null;
}

const MAX_GIT_CONFIG_BYTES = 1024 * 1024;
const MAX_GIT_TOP_ENTRIES = 1024;
const MAX_REF_ENTRIES = 20_000;
const MAX_REF_DEPTH = 32;
const MAX_LOG_ENTRIES = 20_000;
const MAX_LOG_DEPTH = 16;
const MAX_OBJECTS_ENTRIES = 1024;
const MAX_PACK_ENTRIES = 4096;
const MAX_INFO_ENTRIES = 1024;
const MAX_HOOK_ENTRIES = 2048;
const MAX_BRANCH_ENTRIES = 2048;
const MAX_BRANCH_DEPTH = 8;
const SUPPORTED_GIT_DIRS = new Set(['objects', 'refs', 'logs', 'hooks', 'info', 'branches']);
const UNSUPPORTED_GIT_METADATA = [
  'commondir',
  'config.worktree',
  'objects/info/alternates',
  'objects/info/http-alternates',
  'worktrees',
  'info/grafts',
  'refs/replace',
] as const;

function errnoCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' || typeof code === 'number' ? String(code) : undefined;
}

function configViolation(message: string, classification: string): ApiError {
  return new ApiError('SANDBOX_VIOLATION', message, {
    stage: 'git_config',
    classification,
    retryable: false,
  });
}

function metadataUnsupported(): ApiError {
  return configViolation(
    'Workspace Git metadata uses an unsupported layout.',
    'metadata_unsupported',
  );
}

function metadataUnreadable(): ApiError {
  return configViolation('Workspace Git metadata could not be inspected.', 'metadata_unreadable');
}

async function lstatOrNull(target: string): Promise<fs.Stats | null> {
  try {
    return await fs.promises.lstat(target);
  } catch (error) {
    if (errnoCode(error) === 'ENOENT') return null;
    throw metadataUnreadable();
  }
}

/**
 * A-R8: iterate a metadata directory incrementally. Entry budgets are enforced
 * by callers inside the loop so an over-budget directory stops immediately
 * without materializing the full listing. The directory handle is closed on
 * normal completion, thrown validation errors and filesystem exceptions.
 */
type DirectoryHandle = Awaited<ReturnType<typeof fs.promises.opendir>>;

async function iterateDirEntries(
  directory: string,
  onEntry: (entry: fs.Dirent) => Promise<void> | void,
): Promise<void> {
  let handle: DirectoryHandle | null = null;
  try {
    handle = await fs.promises.opendir(directory);
    for await (const entry of handle) {
      await onEntry(entry);
    }
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw metadataUnreadable();
  } finally {
    if (handle !== null) await handle.close().catch(() => undefined);
  }
}

function assertSafeDirent(entry: fs.Dirent): void {
  if (entry.isSymbolicLink()) throw metadataUnsupported();
  if (!entry.isFile() && !entry.isDirectory()) throw metadataUnsupported();
}

async function assertFlatMetadataDir(directory: string, maxEntries: number): Promise<void> {
  let seen = 0;
  await iterateDirEntries(directory, (entry) => {
    seen += 1;
    if (seen > maxEntries) throw metadataUnreadable();
    assertSafeDirent(entry);
    if (entry.isDirectory()) throw metadataUnsupported();
  });
}

/**
 * A-R2: bounded recursive metadata walk. Reaching the entry or depth limit is a
 * fail-closed error, never a silent "rest unchecked" approval.
 */
async function assertMetadataTree(
  directory: string,
  maxEntries: number,
  maxDepth: number,
): Promise<void> {
  let seen = 0;

  async function walk(current: string, depth: number): Promise<void> {
    if (depth > maxDepth) throw metadataUnreadable();
    await iterateDirEntries(current, async (entry) => {
      seen += 1;
      if (seen > maxEntries) throw metadataUnreadable();
      assertSafeDirent(entry);
      if (entry.isDirectory()) {
        if (depth === maxDepth) throw metadataUnreadable();
        await walk(path.join(current, entry.name), depth + 1);
      }
    });
  }

  await walk(directory, 0);
}

/**
 * Supported object layout: immediate fanout directories (`00`-`ff`) are opaque
 * content-addressed data and their contents are NOT validated or rescanned on
 * every call; `info` and `pack` are small, bounded directories and are checked
 * for symlinks/special files. This is bounded metadata inspection, not complete
 * object-store validation.
 */
async function assertObjectsMetadata(objectsDir: string): Promise<void> {
  let seen = 0;
  await iterateDirEntries(objectsDir, async (entry) => {
    seen += 1;
    if (seen > MAX_OBJECTS_ENTRIES) throw metadataUnreadable();
    assertSafeDirent(entry);
    // Git may transiently create a regular tmp_obj_* loose-object file while a
    // concurrent writer is active. It is harmless metadata data, not executable
    // config; symlinks/special files were already rejected above.
    if (entry.isFile() && /^tmp_obj_[A-Za-z0-9]+$/.test(entry.name)) return;
    if (!entry.isDirectory()) throw metadataUnsupported();
    if (entry.name === 'info') {
      await assertFlatMetadataDir(path.join(objectsDir, 'info'), MAX_INFO_ENTRIES);
    } else if (entry.name === 'pack') {
      await assertFlatMetadataDir(path.join(objectsDir, 'pack'), MAX_PACK_ENTRIES);
    } else if (!/^[0-9a-f]{2}$/.test(entry.name)) {
      throw metadataUnsupported();
    }
  });
}

/**
 * SEC-01/A-R1/A-R2: inspect a required workspace checkout's metadata shape
 * without running git. A normal checkout has a real `.git` directory, regular
 * `HEAD`/`config`, and only supported metadata entries. Missing `.git` or bare
 * markers fail closed; parent repository discovery is never used as a fallback.
 */
async function assertWorkspaceGitMetadata(cwd: string): Promise<string> {
  const rootStat = await lstatOrNull(cwd);
  if (!rootStat || !rootStat.isDirectory() || rootStat.isSymbolicLink()) {
    throw metadataUnreadable();
  }

  const dotGit = path.join(cwd, '.git');
  const dotGitStat = await lstatOrNull(dotGit);
  if (dotGitStat === null) {
    const head = await lstatOrNull(path.join(cwd, 'HEAD'));
    const objects = await lstatOrNull(path.join(cwd, 'objects'));
    const refs = await lstatOrNull(path.join(cwd, 'refs'));
    if (head !== null && (objects !== null || refs !== null)) {
      throw metadataUnsupported();
    }
    throw configViolation('Workspace Git metadata is missing.', 'metadata_missing');
  }

  if (!dotGitStat.isDirectory() || dotGitStat.isSymbolicLink()) {
    throw metadataUnsupported();
  }

  for (const relative of UNSUPPORTED_GIT_METADATA) {
    const entry = await lstatOrNull(path.join(dotGit, relative));
    if (entry !== null) throw metadataUnsupported();
  }

  let topSeen = 0;
  await iterateDirEntries(dotGit, (entry) => {
    topSeen += 1;
    if (topSeen > MAX_GIT_TOP_ENTRIES) throw metadataUnreadable();
    assertSafeDirent(entry);
    if (entry.isDirectory() && !SUPPORTED_GIT_DIRS.has(entry.name)) {
      throw metadataUnsupported();
    }
  });

  const headStat = await lstatOrNull(path.join(dotGit, 'HEAD'));
  if (!headStat || !headStat.isFile() || headStat.isSymbolicLink()) {
    throw metadataUnsupported();
  }

  for (const directory of ['objects', 'refs']) {
    const stat = await lstatOrNull(path.join(dotGit, directory));
    if (!stat || !stat.isDirectory() || stat.isSymbolicLink()) {
      throw metadataUnsupported();
    }
  }

  await assertObjectsMetadata(path.join(dotGit, 'objects'));
  await assertMetadataTree(path.join(dotGit, 'refs'), MAX_REF_ENTRIES, MAX_REF_DEPTH);

  const logsStat = await lstatOrNull(path.join(dotGit, 'logs'));
  if (logsStat !== null) {
    if (!logsStat.isDirectory() || logsStat.isSymbolicLink()) throw metadataUnsupported();
    await assertMetadataTree(path.join(dotGit, 'logs'), MAX_LOG_ENTRIES, MAX_LOG_DEPTH);
  }

  const hooksStat = await lstatOrNull(path.join(dotGit, 'hooks'));
  if (hooksStat !== null) {
    if (!hooksStat.isDirectory() || hooksStat.isSymbolicLink()) throw metadataUnsupported();
    await assertFlatMetadataDir(path.join(dotGit, 'hooks'), MAX_HOOK_ENTRIES);
  }

  const infoStat = await lstatOrNull(path.join(dotGit, 'info'));
  if (infoStat !== null) {
    if (!infoStat.isDirectory() || infoStat.isSymbolicLink()) throw metadataUnsupported();
    await assertFlatMetadataDir(path.join(dotGit, 'info'), MAX_INFO_ENTRIES);
  }

  const branchesStat = await lstatOrNull(path.join(dotGit, 'branches'));
  if (branchesStat !== null) {
    if (!branchesStat.isDirectory() || branchesStat.isSymbolicLink()) throw metadataUnsupported();
    await assertMetadataTree(path.join(dotGit, 'branches'), MAX_BRANCH_ENTRIES, MAX_BRANCH_DEPTH);
  }

  for (const file of [
    'index',
    'packed-refs',
    'FETCH_HEAD',
    'ORIG_HEAD',
    'MERGE_HEAD',
    'CHERRY_PICK_HEAD',
    'REVERT_HEAD',
  ]) {
    const stat = await lstatOrNull(path.join(dotGit, file));
    if (stat !== null && (!stat.isFile() || stat.isSymbolicLink())) {
      throw metadataUnsupported();
    }
  }

  const configPath = path.join(dotGit, 'config');
  const configStat = await lstatOrNull(configPath);
  if (!configStat) {
    throw configViolation('Workspace Git configuration could not be read.', 'config_unreadable');
  }
  if (!configStat.isFile() || configStat.isSymbolicLink()) throw metadataUnsupported();
  if (configStat.size > MAX_GIT_CONFIG_BYTES) {
    throw configViolation('Workspace Git configuration could not be read.', 'config_unreadable');
  }

  let handle: fs.promises.FileHandle | null = null;
  try {
    const noFollow = fs.constants.O_NOFOLLOW ?? 0;
    handle = await fs.promises.open(configPath, fs.constants.O_RDONLY | noFollow);
    const opened = await handle.stat();
    if (!opened.isFile()) throw metadataUnsupported();
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw configViolation('Workspace Git configuration could not be read.', 'config_unreadable');
  } finally {
    await handle?.close().catch(() => undefined);
  }

  return configPath;
}

/**
 * SEC-01/A-R1/A-R2: read and validate the workspace's local config on every
 * call. There is no timestamp/size authorization cache. `--file` +
 * `--no-includes` inspects only the verified regular file and never follows
 * untrusted includes. This preflight is not atomic with a concurrent writer.
 */
export async function readWorkspaceGitConfig(cwd: string): Promise<GitConfigEntry[]> {
  const configPath = await assertWorkspaceGitMetadata(cwd);

  const stdout = await new Promise<string>((resolve, reject) => {
    execFile(
      'git',
      ['config', '--file', configPath, '--no-includes', '--list', '-z'],
      {
        cwd: os.tmpdir(),
        timeout: 10_000,
        maxBuffer: MAX_BUFFER_BYTES,
        env: { ...gitEnv(), GIT_CEILING_DIRECTORIES: os.tmpdir() },
      },
      (error, out) => {
        if (error) {
          reject(
            configViolation('Workspace Git configuration could not be read.', 'config_unreadable'),
          );
          return;
        }
        resolve(out);
      },
    );
  });

  const entries = parseGitConfigList(stdout);
  if (findUnsafeGitConfigKey(entries) !== null) {
    throw configViolation(
      'Workspace Git configuration contains a setting that is not allowed.',
      'config_blocked',
    );
  }

  return entries;
}

export async function assertWorkspaceGitConfigSafe(cwd: string): Promise<void> {
  await readWorkspaceGitConfig(cwd);
}

/**
 * SEC-02: a shipping workspace must have exactly one publishing destination:
 * `origin`, with one fetch URL and no divergent/multiple push URLs. Every URL
 * must resolve to the canonical GitHub repository derived from trusted state.
 */
export async function assertApprovedWorkspaceRemote(
  cwd: string,
  canonical: CanonicalGitHubRepository,
): Promise<void> {
  const entries = await readWorkspaceGitConfig(cwd);
  const remotes = new Map<string, { url: string[]; pushurl: string[] }>();

  for (const { key, value } of entries) {
    const match = /^remote\.(.+)\.(url|pushurl)$/i.exec(key);
    if (!match?.[1] || !match[2]) continue;
    const remoteName = match[1];
    const kind = match[2].toLowerCase();
    const bucket = remotes.get(remoteName) ?? { url: [], pushurl: [] };
    if (kind === 'url') bucket.url.push(value);
    else bucket.pushurl.push(value);
    remotes.set(remoteName, bucket);
  }

  const remoteError = (classification: string): ApiError =>
    new ApiError('SANDBOX_VIOLATION', 'Workspace Git remote configuration is not allowed.', {
      stage: 'validate',
      classification,
      retryable: false,
    });

  const origin = remotes.get('origin');
  if (remotes.size !== 1 || !origin) throw remoteError('remote_missing_or_multiple');
  if (origin.url.length !== 1) throw remoteError('remote_ambiguous');
  if (origin.pushurl.length > 1) throw remoteError('remote_ambiguous');

  const fetchUrl = tryParseCanonicalGitHubRepo(origin.url[0] ?? '');
  if (!fetchUrl) throw remoteError('remote_invalid');
  if (fetchUrl.key !== canonical.key) throw remoteError('remote_mismatch');

  if (origin.pushurl.length === 1) {
    const pushUrl = tryParseCanonicalGitHubRepo(origin.pushurl[0] ?? '');
    if (!pushUrl || pushUrl.key !== fetchUrl.key) throw remoteError('remote_inconsistent');
  }
}

export interface GitCredential {
  githubPat: string;
  /**
   * Exact remote URL for this authenticated invocation. Production callers
   * must always pass the approved canonical destination explicitly; it is never
   * inferred from arbitrary URLs found among subprocess arguments.
   */
  remoteUrl: string;
  /** Set only by an explicit dependency-injected local test transport. */
  allowLocalTransport?: boolean;
}

export interface GitTransportDependencies {
  /**
   * Test-fixture seam only. Production callers never set this, so a workspace
   * cannot select a local bare remote; only an explicit dependency injection
   * from an isolated test can replace the canonical GitHub transport.
   */
  remoteUrl?: string;
}

export function resolveGitRemoteUrl(
  canonical: CanonicalGitHubRepository,
  dependencies: GitTransportDependencies = {},
): string {
  if (dependencies.remoteUrl === undefined) return canonical.cloneUrl;

  const value = dependencies.remoteUrl.trim();
  if (
    value.length === 0 ||
    /[\0\r\n]/.test(value) ||
    (!path.isAbsolute(value) && !value.startsWith('file:///'))
  ) {
    throw new ApiError('VALIDATION_ERROR', 'Test Git transport must be a local path or file URL');
  }
  return value;
}

export type GitExecutionContext =
  | { readonly kind: 'workspace'; readonly root: string }
  | { readonly kind: 'scratch'; readonly root: string }
  | { readonly kind: 'clone'; readonly root: string };

export function workspaceGitContext(root: string): GitExecutionContext {
  return { kind: 'workspace', root };
}

export function scratchGitContext(root: string): GitExecutionContext {
  return { kind: 'scratch', root };
}

export function cloneGitContext(root: string): GitExecutionContext {
  return { kind: 'clone', root };
}

export interface GitProcessOptions {
  /** Explicit execution policy. Production callers must always provide this. */
  context?: GitExecutionContext;
  /** Back-compat: strict workspace context when `context` is omitted. */
  cwd?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface RunGitOptions extends GitProcessOptions {
  credential?: GitCredential;
}

interface PreparedGitContext {
  cwd: string;
  env: NodeJS.ProcessEnv;
}

function contextViolation(classification: string, message: string): ApiError {
  return new ApiError('SANDBOX_VIOLATION', message, {
    stage: 'git_context',
    classification,
    retryable: false,
  });
}

function credentialViolation(classification = 'credential_destination'): ApiError {
  return new ApiError('SANDBOX_VIOLATION', 'Authenticated Git destination is not approved.', {
    stage: 'git',
    operation: 'auth',
    classification,
    exit_code: null,
    retryable: false,
  });
}

async function assertIsolatedContextRoot(root: string, kind: 'scratch' | 'clone'): Promise<void> {
  const stat = await lstatOrNull(root);
  if (!stat || !stat.isDirectory() || stat.isSymbolicLink()) {
    throw contextViolation(
      'context_invalid',
      kind === 'clone'
        ? 'Clone staging context is not a real directory.'
        : 'Scratch Git context is not a real directory.',
    );
  }

  const dotGit = await lstatOrNull(path.join(root, '.git'));
  if (dotGit !== null) {
    throw contextViolation(
      'context_invalid',
      'Isolated Git context must not contain a repository.',
    );
  }
  const head = await lstatOrNull(path.join(root, 'HEAD'));
  const objects = await lstatOrNull(path.join(root, 'objects'));
  const refs = await lstatOrNull(path.join(root, 'refs'));
  if (head !== null && (objects !== null || refs !== null)) {
    throw contextViolation(
      'context_invalid',
      'Isolated Git context must not contain a repository.',
    );
  }

  if (kind === 'clone') {
    try {
      assertInsideWorkspaces(root);
    } catch {
      throw contextViolation(
        'context_invalid',
        'Clone staging context is outside the workspace root.',
      );
    }
  }
}

/**
 * A-R1: resolve one explicit Git execution policy. Workspace contexts require a
 * validated checkout and pin GIT_DIR/GIT_WORK_TREE so Git can never discover a
 * parent repository. Scratch and clone contexts are isolated directories with a
 * ceiling that stops upward repository discovery.
 */
async function prepareGitContext(options: GitProcessOptions): Promise<PreparedGitContext> {
  let context: GitExecutionContext;
  if (options.context) {
    if (
      options.cwd !== undefined &&
      path.resolve(options.cwd) !== path.resolve(options.context.root)
    ) {
      throw contextViolation('context_ambiguous', 'Git context and working directory disagree.');
    }
    context = options.context;
  } else if (options.cwd !== undefined) {
    context = workspaceGitContext(options.cwd);
  } else {
    context = scratchGitContext(os.tmpdir());
  }

  const root = path.resolve(context.root);
  if (context.kind === 'workspace') {
    // Fresh metadata + config validation on every call; missing metadata fails closed.
    await readWorkspaceGitConfig(root);
    return {
      cwd: root,
      env: {
        ...gitEnv(),
        GIT_DIR: path.join(root, '.git'),
        GIT_WORK_TREE: root,
        GIT_CEILING_DIRECTORIES: path.dirname(root),
      },
    };
  }

  await assertIsolatedContextRoot(root, context.kind);
  return {
    cwd: root,
    env: {
      ...gitEnv(),
      GIT_CEILING_DIRECTORIES: path.dirname(root),
    },
  };
}

const ASKPASS_SCRIPT = [
  '#!/bin/sh',
  'case "$1" in',
  '  "Username for \'https://github.com\':"*|"Username for \'https://x-access-token@github.com\':"*) printf \'%s\\n\' "x-access-token" ;;',
  '  "Password for \'https://github.com\':"*|"Password for \'https://x-access-token@github.com\':"*) printf \'%s\\n\' "$MOTHERSHIP_GIT_ASKPASS_TOKEN" ;;',
  '  *) exit 1 ;;',
  'esac',
  '',
].join('\n');

/**
 * SEC-07/A-R4: credentials never enter argv. Git receives a short-lived askpass
 * helper path and the PAT in its child-only environment; the helper script
 * itself contains no secret, answers only the approved GitHub HTTPS prompts,
 * and is removed on success, failure, timeout or abort.
 */
function credentialPreparationError(): ApiError {
  return new ApiError('UPSTREAM_ERROR', 'Git credentials could not be prepared', {
    stage: 'git',
    operation: 'auth',
    classification: 'credential_transport',
    exit_code: null,
    retryable: true,
  });
}

function pathIsInside(child: string, parent: string): boolean {
  return (
    child === parent || child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep)
  );
}

/**
 * A-R13: production credential helpers must live only in the approved,
 * application-owned data directory. There is no implicit OS temp fallback.
 * Missing, non-directory, symlinked, inaccessible, workspace-shared, cache or
 * root locations fail closed with a sanitized credential-transport error.
 */
function credentialHelperRoot(): string {
  const dataDir = path.resolve(config.dataDir);
  const workspacesDir = path.resolve(config.workspacesDir);

  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(dataDir);
  } catch {
    throw credentialPreparationError();
  }
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw credentialPreparationError();

  let realData: string;
  let realWorkspaces: string;
  try {
    realData = fs.realpathSync(dataDir);
    realWorkspaces = fs.existsSync(workspacesDir) ? fs.realpathSync(workspacesDir) : workspacesDir;
  } catch {
    throw credentialPreparationError();
  }

  if (
    pathIsInside(realData, realWorkspaces) ||
    pathIsInside(realData, '/cache') ||
    path.parse(realData).root === realData
  ) {
    throw credentialPreparationError();
  }

  try {
    fs.accessSync(realData, fs.constants.W_OK | fs.constants.X_OK);
  } catch {
    throw credentialPreparationError();
  }

  return realData;
}

async function withGitCredential<T>(
  credential: GitCredential | undefined,
  baseEnv: NodeJS.ProcessEnv,
  run: (env: NodeJS.ProcessEnv) => Promise<T>,
): Promise<T> {
  if (!credential?.githubPat) return run(baseEnv);

  let dir: string | null = null;
  let askpass = '';
  try {
    // The hardened app runtime mounts /tmp noexec. Use only the approved
    // app-only data volume (never shared with the runner) so the transient
    // helper is executable without weakening container protections.
    const root = credentialHelperRoot();
    dir = await fs.promises.mkdtemp(path.join(root, '.git-auth-'));
    await fs.promises.chmod(dir, 0o700);
    askpass = path.join(dir, 'askpass.sh');
    await fs.promises.writeFile(askpass, ASKPASS_SCRIPT, { mode: 0o700 });
    await fs.promises.chmod(askpass, 0o700);
  } catch {
    if (dir !== null) {
      await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
    throw credentialPreparationError();
  }

  try {
    return await run({
      ...baseEnv,
      GIT_ASKPASS: askpass,
      GIT_ASKPASS_REQUIRE: 'force',
      MOTHERSHIP_GIT_ASKPASS_TOKEN: credential.githubPat,
    });
  } finally {
    // Cleanup failures are swallowed without exposing paths, diagnostics or
    // credentials through API responses or tool output.
    await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * A-R4: bind an authenticated invocation to its approved destination. Production
 * accepts only a canonical GitHub HTTPS URL in argv; a local path/file URL is
 * accepted only when a dependency-injected test fixture explicitly allows it.
 */
function assertCredentialDestination(args: readonly string[], credential: GitCredential): void {
  const remoteUrl = credential.remoteUrl;
  if (typeof remoteUrl !== 'string' || remoteUrl.length === 0 || !args.includes(remoteUrl)) {
    throw credentialViolation();
  }

  const canonical = tryParseCanonicalGitHubRepo(remoteUrl);
  if (!canonical) {
    const isLocal = path.isAbsolute(remoteUrl) || remoteUrl.startsWith('file:///');
    if (!isLocal || credential.allowLocalTransport !== true) throw credentialViolation();
  }

  for (const arg of args) {
    if (arg === remoteUrl) continue;
    if (/^(?:https?|ssh|git|file|ext):\/\//i.test(arg) || /^[^@\s]+@[^:\s]+:/.test(arg)) {
      throw credentialViolation();
    }
  }
}

const SAFE_GIT_OPERATIONS = new Set([
  'add',
  'branch',
  'cat-file',
  'checkout',
  'clone',
  'commit',
  'config',
  'diff',
  'fetch',
  'init',
  'ls-remote',
  'ls-tree',
  'push',
  'read-tree',
  'remote',
  'reset',
  'rev-parse',
  'status',
  'symbolic-ref',
  'write-tree',
]);

function safeGitOperation(args: readonly string[]): string {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? '';
    if (arg === '-c' || arg === '--config-env') {
      index += 1;
      continue;
    }
    if (arg.startsWith('-')) continue;
    return SAFE_GIT_OPERATIONS.has(arg) ? arg : 'other';
  }
  return 'other';
}

/**
 * SEC-07: authenticated git failures return only allowlisted diagnostics. Raw
 * stderr, command lines, remote URLs and credential material never leave here.
 */
function safeGitProcessError(args: readonly string[], error: unknown): ApiError {
  const killed =
    typeof error === 'object' &&
    error !== null &&
    'killed' in error &&
    Boolean((error as { killed?: unknown }).killed);
  const rawCode =
    typeof error === 'object' && error !== null && 'code' in error
      ? (error as { code?: unknown }).code
      : undefined;
  const errorName =
    typeof error === 'object' && error !== null && 'name' in error
      ? String((error as { name?: unknown }).name)
      : '';
  const aborted = rawCode === 'ABORT_ERR' || errorName === 'AbortError';
  const classification = aborted
    ? 'aborted'
    : killed
      ? 'timeout'
      : rawCode === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
        ? 'buffer'
        : typeof rawCode === 'number'
          ? 'exit'
          : 'spawn';
  const operation = safeGitOperation(args);
  const exitCode = typeof rawCode === 'number' ? rawCode : null;

  return new ApiError(
    'UPSTREAM_ERROR',
    operation === 'other' ? 'The Git operation failed' : `Git ${operation} failed`,
    {
      stage: 'git',
      operation,
      classification,
      exit_code: exitCode,
      retryable: classification === 'timeout' || classification === 'spawn',
    },
  );
}

export async function runGit(args: string[], options: RunGitOptions = {}): Promise<GitResult> {
  const prepared = await prepareGitContext(options);
  if (options.credential) assertCredentialDestination(args, options.credential);

  return withGitCredential(options.credential, prepared.env, (env) => {
    return new Promise((resolve, reject) => {
      execFile(
        'git',
        [...GIT_HARDENING_ARGS, ...args],
        {
          cwd: prepared.cwd,
          timeout: options.timeoutMs ?? GIT_TIMEOUT_MS,
          maxBuffer: MAX_BUFFER_BYTES,
          env,
          ...(options.signal ? { signal: options.signal } : {}),
        },
        (error, stdout, stderr) => {
          if (error) {
            reject(safeGitProcessError(args, error));
            return;
          }
          resolve({ stdout, stderr });
        },
      );
    });
  });
}

/**
 * Run git and return its output even when it exits non-zero.
 *
 * `git diff` and `git diff --no-index` exit 1 when they find differences, which
 * is a normal result rather than a failure.
 */
export async function runGitRaw(
  args: string[],
  options: GitProcessOptions = {},
): Promise<GitRawResult> {
  const prepared = await prepareGitContext(options);

  return new Promise((resolve) => {
    execFile(
      'git',
      [...GIT_HARDENING_ARGS, ...args],
      {
        cwd: prepared.cwd,
        timeout: options.timeoutMs ?? GIT_TIMEOUT_MS,
        maxBuffer: MAX_BUFFER_BYTES,
        env: prepared.env,
        ...(options.signal ? { signal: options.signal } : {}),
      },
      (error, stdout, stderr) => {
        const exitCode =
          error && typeof (error as { code?: unknown }).code === 'number'
            ? (error as { code: number }).code
            : error
              ? 1
              : 0;

        // D5-R10/R17: a timeout, a buffer overflow or a spawn failure is not a
        // diff result. Callers that interpret exit codes need to tell them apart.
        const killed = Boolean(error && (error as { killed?: boolean }).killed);
        const rawCode = (error as { code?: unknown } | null)?.code;
        const errorName =
          error && typeof error === 'object' && 'name' in error
            ? String((error as { name?: unknown }).name)
            : '';
        const aborted = rawCode === 'ABORT_ERR' || errorName === 'AbortError';

        const failure: GitProcessFailure = !error
          ? null
          : aborted
            ? 'aborted'
            : killed
              ? 'timeout'
              : typeof rawCode === 'number'
                ? null
                : rawCode === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
                  ? 'buffer'
                  : 'spawn';

        resolve({ stdout, stderr, exitCode, killed, failure });
      },
    );
  });
}

/**
 * Canonical path-jail for workspace filesystem access. A workspace root must sit
 * strictly inside WORKSPACES_DIR and may never be the root itself.
 *
 * F3: comparing strings is not enough. A symlink created inside a workspace
 * (`ln -s /etc link`) is textually inside the jail while resolving anywhere on
 * the box; the files drawer listed the app's own `mothership.db` that way. The
 * resolved path is checked whenever it exists, and its parent when it does not,
 * so a clone target that does not exist yet still passes.
 */
export function assertInsideWorkspaces(target: string): string {
  return assertInsideRoot(target, config.workspacesDir);
}

export interface CloneRepositoryInput {
  repoUrl: string;
  slug: string;
  localPath: string;
  githubPat?: string | null;
}

export interface CloneOwnership {
  localPath: string;
  /** Device and inode identity captured from the operation-owned checkout. */
  dev: string;
  ino: string;
}

export interface CloneRepositoryResult {
  defaultBranch: string;
  ownership: CloneOwnership;
}

export type CloneCleanupResult = 'removed' | 'missing' | 'not_owned' | 'failed';

function lstatOwnership(target: string): CloneOwnership | null {
  try {
    const stat = fs.lstatSync(target, { bigint: true });
    if (!stat.isDirectory() || stat.isSymbolicLink()) return null;
    return { localPath: target, dev: stat.dev.toString(), ino: stat.ino.toString() };
  } catch {
    return null;
  }
}

function ownershipMatches(ownership: CloneOwnership): boolean {
  const current = lstatOwnership(ownership.localPath);
  return current !== null && current.dev === ownership.dev && current.ino === ownership.ino;
}

function cleanupReservation(ownership: CloneOwnership): void {
  if (!ownershipMatches(ownership)) return;
  try {
    // Only remove our empty reservation directory; never recurse into a destination
    // that another operation or operator may have populated.
    fs.rmdirSync(ownership.localPath);
  } catch {
    // Non-empty or changed: preserve it.
  }
}

/**
 * A-R11: remove a cloned checkout only when the destination still has the exact
 * device/inode identity of the operation that cloned it. A replacement or
 * unrelated directory is preserved.
 */
export function cleanupOwnedClone(ownership: CloneOwnership): CloneCleanupResult {
  let current: fs.BigIntStats;
  try {
    current = fs.lstatSync(ownership.localPath, { bigint: true });
  } catch (error) {
    return errnoCode(error) === 'ENOENT' ? 'missing' : 'not_owned';
  }

  if (
    !current.isDirectory() ||
    current.isSymbolicLink() ||
    current.dev.toString() !== ownership.dev ||
    current.ino.toString() !== ownership.ino
  ) {
    return 'not_owned';
  }

  try {
    fs.rmSync(ownership.localPath, { recursive: true, force: true });
    return 'removed';
  } catch {
    return 'failed';
  }
}

/**
 * Clone a repository into `${WORKSPACES_DIR}/<slug>` and report its checked-out
 * branch. The caller is responsible for the duplicate-slug check.
 *
 * SEC-02: the source is the canonical GitHub HTTPS identity derived from the
 * validated repo URL. A test fixture may inject a local bare transport, which is
 * applied only as a command-line URL rewrite; the persisted origin stays the
 * canonical GitHub URL and is verified before returning.
 */
export async function cloneRepository(
  input: CloneRepositoryInput,
  dependencies: GitTransportDependencies = {},
): Promise<CloneRepositoryResult> {
  const canonical = parseCanonicalGitHubRepo(input.repoUrl);
  const remoteUrl = resolveGitRemoteUrl(canonical, dependencies);
  const localPath = assertInsideWorkspaces(input.localPath);

  if (fs.existsSync(localPath)) {
    throw new ApiError('CONFLICT', 'Workspace directory already exists on the VPS', {
      local_path: localPath,
    });
  }

  const parent = path.dirname(localPath);
  fs.mkdirSync(parent, { recursive: true });

  // A-R6/A-R11: clone into an operation-owned staging directory, then reserve
  // and atomically publish the destination. Cleanup removes only artifacts owned
  // by this operation.
  const stagingRoot = fs.mkdtempSync(path.join(parent, '.clone-'));
  const stagingCheckout = path.join(stagingRoot, 'checkout');
  let reservation: CloneOwnership | null = null;

  try {
    const args =
      dependencies.remoteUrl === undefined
        ? ['clone', '--no-tags', canonical.cloneUrl, stagingCheckout]
        : [
            '-c',
            `url.${remoteUrl}.insteadOf=${canonical.cloneUrl}`,
            'clone',
            '--no-tags',
            canonical.cloneUrl,
            stagingCheckout,
          ];

    await runGit(args, {
      context: cloneGitContext(stagingRoot),
      timeoutMs: CLONE_TIMEOUT_MS,
      ...(input.githubPat
        ? {
            credential: {
              githubPat: input.githubPat,
              remoteUrl: canonical.cloneUrl,
            },
          }
        : {}),
    });

    await assertApprovedWorkspaceRemote(stagingCheckout, canonical);
    const defaultBranch = await detectDefaultBranch(stagingCheckout);
    const checkoutOwnership = lstatOwnership(stagingCheckout);
    if (!checkoutOwnership) {
      throw contextViolation('context_invalid', 'Clone checkout is not a real directory.');
    }

    // Reserve the destination exclusively. This rejects any pre-existing file or
    // directory, including an empty directory created after the initial check.
    try {
      fs.mkdirSync(localPath);
    } catch (error) {
      if (errnoCode(error) === 'EEXIST') {
        throw new ApiError('CONFLICT', 'Workspace directory already exists on the VPS', {
          local_path: localPath,
        });
      }
      throw new ApiError('UPSTREAM_ERROR', 'Workspace destination could not be reserved', {
        stage: 'clone',
        classification: 'destination_unavailable',
        exit_code: null,
        retryable: true,
      });
    }

    reservation = lstatOwnership(localPath);
    if (!reservation || !ownershipMatches(reservation)) {
      reservation = null;
      throw new ApiError('CONFLICT', 'Workspace destination changed during clone', {
        local_path: localPath,
      });
    }

    // Recheck ownership immediately before the atomic replacement of our own
    // empty reservation. If another actor changed the destination, preserve it.
    const currentReservation = lstatOwnership(localPath);
    if (
      !currentReservation ||
      currentReservation.dev !== reservation.dev ||
      currentReservation.ino !== reservation.ino
    ) {
      reservation = null;
      throw new ApiError('CONFLICT', 'Workspace destination changed during clone', {
        local_path: localPath,
      });
    }

    fs.renameSync(stagingCheckout, localPath);
    reservation = null;
    const published = lstatOwnership(localPath);
    if (
      !published ||
      published.dev !== checkoutOwnership.dev ||
      published.ino !== checkoutOwnership.ino
    ) {
      throw new ApiError('CONFLICT', 'Workspace destination changed during clone', {
        local_path: localPath,
      });
    }

    return { defaultBranch, ownership: published };
  } catch (error) {
    if (reservation) cleanupReservation(reservation);
    throw error;
  } finally {
    try {
      fs.rmSync(stagingRoot, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup of this operation's staging directory only.
    }
  }
}

/** The branch HEAD points at after clone, e.g. `main`. */
export async function detectDefaultBranch(localPath: string): Promise<string> {
  const { stdout } = await runGit(['symbolic-ref', '--short', 'HEAD'], {
    context: workspaceGitContext(localPath),
  });
  const branch = stdout.trim();
  return branch.length > 0 ? branch : 'main';
}

/**
 * `/next` mode is only offered for repositories that ship a PLAN.md with at
 * least one runnable `- [ ] **Title**` / `- [x] **Title**` slice at the root.
 * A PLAN.md containing only prose or tables is not a runnable plan.
 */
export function detectPlanMd(localPath: string): boolean {
  const root = path.resolve(localPath);
  const planPath = path.join(root, 'PLAN.md');

  try {
    if (!fs.existsSync(planPath)) return false;

    const realRoot = fs.realpathSync(root);
    const realPlan = fs.realpathSync(planPath);
    const relative = path.relative(realRoot, realPlan);

    if (relative.length === 0 || relative.startsWith('..') || path.isAbsolute(relative)) {
      return false;
    }

    const stats = fs.statSync(realPlan);
    if (!stats.isFile() || stats.size > PLAN_MAX_BYTES) return false;

    return parsePlan(fs.readFileSync(realPlan, 'utf8')).has_plan_md;
  } catch {
    return false;
  }
}

/** Remove a cloned checkout after a soft delete with `?purge_files=true`. */
export function purgeWorkspaceFiles(localPath: string): boolean {
  const resolved = assertInsideWorkspaces(localPath);

  if (!fs.existsSync(resolved)) return false;

  fs.rmSync(resolved, { recursive: true, force: true });
  return true;
}

/** Verify a local checkout still exists before any tool touches it. */
export function workspaceCheckoutExists(localPath: string): boolean {
  return fs.existsSync(path.join(localPath, '.git'));
}

export const git = {
  run: runGit,
  cloneRepository,
  detectDefaultBranch,
  detectPlanMd,
  purgeWorkspaceFiles,
  workspaceCheckoutExists,
  assertInsideWorkspaces,
};

export interface GitBufferResult {
  stdout: Buffer;
  stderr: string;
  exitCode: number;
  killed: boolean;
  failure: GitProcessFailure;
}

/**
 * D5-R23: binary-safe git output. Review baselines must be compared byte for
 * byte; decoding to UTF-8 first would silently change the content.
 */
export async function runGitBuffer(
  args: string[],
  options: GitProcessOptions = {},
): Promise<GitBufferResult> {
  const prepared = await prepareGitContext(options);

  return new Promise((resolve) => {
    execFile(
      'git',
      [...GIT_HARDENING_ARGS, ...args],
      {
        cwd: prepared.cwd,
        timeout: options.timeoutMs ?? GIT_TIMEOUT_MS,
        maxBuffer: MAX_BUFFER_BYTES,
        env: prepared.env,
        encoding: 'buffer',
        ...(options.signal ? { signal: options.signal } : {}),
      },
      (error, stdout, stderr) => {
        const rawCode = (error as { code?: unknown } | null)?.code;
        const killed = Boolean(error && (error as { killed?: boolean }).killed);
        const errorName =
          error && typeof error === 'object' && 'name' in error
            ? String((error as { name?: unknown }).name)
            : '';
        const aborted = rawCode === 'ABORT_ERR' || errorName === 'AbortError';

        const exitCode = typeof rawCode === 'number' ? rawCode : error ? 1 : 0;

        const failure: GitProcessFailure = !error
          ? null
          : aborted
            ? 'aborted'
            : killed
              ? 'timeout'
              : typeof rawCode === 'number'
                ? null
                : rawCode === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
                  ? 'buffer'
                  : 'spawn';

        resolve({
          stdout: Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout ?? ''),
          stderr: Buffer.isBuffer(stderr) ? stderr.toString('utf8') : String(stderr ?? ''),
          exitCode,
          killed,
          failure,
        });
      },
    );
  });
}
