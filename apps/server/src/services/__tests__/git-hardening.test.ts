import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '../../config.js';
import {
  assertApprovedWorkspaceRemote,
  cloneGitContext,
  cloneRepository,
  findUnsafeGitConfigKey,
  gitEnv,
  parseCanonicalGitHubRepo,
  parseGitBoolean,
  parseGitObjectId,
  parseGitConfigList,
  resolveGitRemoteUrl,
  runGit,
  runGitBuffer,
  runGitRaw,
  scratchGitContext,
  tryParseCanonicalGitHubRepo,
  validateGitHubPullRequestUrl,
  workspaceGitContext,
} from '../git.service.js';

/**
 * SEC-01/SEC-02/SEC-07: the agent's shell shares each workspace's `.git` with
 * the server. These tests plant what a hijacked agent would plant and assert
 * the server's own git calls neither execute it, trust mutable metadata, nor
 * leak or misroute a synthetic GitHub credential.
 */

const dirs: string[] = [];
let dataRoot = '';
const originalDataDir = config.dataDir;

beforeAll(() => {
  dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sec-git-data-'));
  config.dataDir = dataRoot;
});

afterAll(() => {
  config.dataDir = originalDataDir;
  fs.rmSync(dataRoot, { recursive: true, force: true });
});

function tmp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], {
    cwd,
    encoding: 'utf8',
  });
}

function makeRepo(): { repo: string; marker: string } {
  const repo = tmp('sec-git-repo-');
  const marker = path.join(tmp('sec-git-marker-'), 'pwned');
  git(repo, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'init');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'two\n');
  return { repo, marker };
}

let repo: string;
let marker: string;

beforeEach(() => {
  ({ repo, marker } = makeRepo());
});

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('SEC-01 trusted Git configuration', () => {
  it('does not run a planted pre-commit hook', async () => {
    const hook = path.join(repo, '.git', 'hooks', 'pre-commit');
    fs.writeFileSync(hook, `#!/bin/sh\ntouch "${marker}"\n`, { mode: 0o755 });

    await runGit(['add', 'a.txt'], { context: workspaceGitContext(repo) });
    await runGit(['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'x'], {
      context: workspaceGitContext(repo),
    });

    expect(fs.existsSync(marker)).toBe(false);
  });

  it('does not run a planted post-checkout hook', async () => {
    const hook = path.join(repo, '.git', 'hooks', 'post-checkout');
    fs.writeFileSync(hook, `#!/bin/sh\ntouch "${marker}"\n`, { mode: 0o755 });

    await runGit(['checkout', '-q', '-b', 'other'], { context: workspaceGitContext(repo) });

    expect(fs.existsSync(marker)).toBe(false);
  });

  it('refuses a workspace whose config names a clean filter, and runs nothing', async () => {
    git(repo, 'config', 'filter.x.clean', `touch "${marker}"; cat`);
    fs.writeFileSync(path.join(repo, '.gitattributes'), '*.txt filter=x\n');

    const error = await runGit(['add', '-A'], { context: workspaceGitContext(repo) }).catch(
      (caught: unknown) => caught,
    );
    expect(error).toMatchObject({ code: 'SANDBOX_VIOLATION' });
    expect(JSON.stringify(error)).not.toContain('git config --local --unset');
    expect(JSON.stringify(error)).not.toContain('filter.x.clean');
    expect(fs.existsSync(marker)).toBe(false);
  });

  it('refuses fsmonitor, textconv, hooksPath, credential, proxy and url rewrites', async () => {
    for (const [key, value] of [
      ['core.fsmonitor', `touch "${marker}"`],
      ['diff.x.textconv', `touch "${marker}"`],
      ['core.hooksPath', '/tmp/evil'],
      ['credential.helper', `!touch "${marker}"`],
      ['http.proxy', 'http://evil.example:3128'],
      ['url.https://evil.example/.insteadOf', 'https://github.com/'],
    ] as const) {
      git(repo, 'config', key, value);
      await expect(
        runGitRaw(['status', '--porcelain'], { context: workspaceGitContext(repo) }),
      ).rejects.toMatchObject({
        code: 'SANDBOX_VIOLATION',
      });
      git(repo, 'config', '--unset', key);
    }

    expect(fs.existsSync(marker)).toBe(false);
  });

  it('all helpers enforce the same preflight and command-line hardening', async () => {
    git(repo, 'config', 'core.fsmonitor', `touch "${marker}"`);

    await expect(
      runGit(['status', '--porcelain'], { context: workspaceGitContext(repo) }),
    ).rejects.toMatchObject({
      code: 'SANDBOX_VIOLATION',
    });
    await expect(
      runGitRaw(['status', '--porcelain'], { context: workspaceGitContext(repo) }),
    ).rejects.toMatchObject({
      code: 'SANDBOX_VIOLATION',
    });
    await expect(
      runGitBuffer(['status', '--porcelain'], { context: workspaceGitContext(repo) }),
    ).rejects.toMatchObject({
      code: 'SANDBOX_VIOLATION',
    });
    expect(fs.existsSync(marker)).toBe(false);
  });

  it('allows ordinary config: user, branch tracking and a GitHub remote', async () => {
    git(repo, 'config', 'user.name', 'Somebody');
    git(repo, 'config', 'remote.origin.url', 'https://github.com/octocat/Hello-World.git');
    git(repo, 'config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*');
    git(repo, 'config', 'branch.main.remote', 'origin');

    const { stdout } = await runGit(['status', '--porcelain'], {
      context: workspaceGitContext(repo),
    });
    expect(stdout).toContain('a.txt');
  });

  it('revalidates every call without timestamp-based authorization caching', async () => {
    await runGit(['status', '--porcelain'], { context: workspaceGitContext(repo) });
    // Same length and immediately after the approved call: a timestamp/size
    // cache could miss this, but SEC-01 forbids caching security approval.
    git(repo, 'config', 'core.fsmonitor', `touch "${marker}"`);

    await expect(
      runGit(['status', '--porcelain'], { context: workspaceGitContext(repo) }),
    ).rejects.toMatchObject({
      code: 'SANDBOX_VIOLATION',
    });
    expect(fs.existsSync(marker)).toBe(false);
  });

  it('inspects local config without following include.path', async () => {
    const includeTarget = path.join(repo, 'include-target');
    execFileSync('mkfifo', [includeTarget]);
    git(repo, 'config', 'include.path', includeTarget);

    const started = Date.now();
    await expect(
      runGit(['status', '--porcelain'], { context: workspaceGitContext(repo) }),
    ).rejects.toMatchObject({
      code: 'SANDBOX_VIOLATION',
    });
    expect(Date.now() - started).toBeLessThan(4000);
  });

  it('fails closed on unsupported metadata layouts', async () => {
    const cases: Array<{ name: string; mutate: (target: string) => void }> = [
      {
        name: '.git is a file (linked-worktree indirection)',
        mutate: (target) => {
          fs.renameSync(path.join(target, '.git'), path.join(target, '.git-real'));
          fs.writeFileSync(path.join(target, '.git'), 'gitdir: .git-real\n');
        },
      },
      {
        name: '.git is a symlink',
        mutate: (target) => {
          fs.renameSync(path.join(target, '.git'), path.join(target, '.git-real'));
          fs.symlinkSync(path.join(target, '.git-real'), path.join(target, '.git'));
        },
      },
      {
        name: '.git/HEAD is a symlink',
        mutate: (target) => {
          const headPath = path.join(target, '.git', 'HEAD');
          fs.renameSync(headPath, path.join(target, '.git', 'HEAD-real'));
          fs.symlinkSync(path.join(target, '.git', 'HEAD-real'), headPath);
        },
      },
      {
        name: '.git/refs/heads is a symlink',
        mutate: (target) => {
          const heads = path.join(target, '.git', 'refs', 'heads');
          fs.renameSync(heads, path.join(target, '.git', 'refs', 'heads-real'));
          fs.symlinkSync(path.join(target, '.git', 'refs', 'heads-real'), heads);
        },
      },
      {
        name: '.git/objects is a symlink',
        mutate: (target) => {
          const objects = path.join(target, '.git', 'objects');
          fs.renameSync(objects, path.join(target, '.git', 'objects-real'));
          fs.symlinkSync(path.join(target, '.git', 'objects-real'), objects);
        },
      },
      {
        name: '.git/config is a symlink',
        mutate: (target) => {
          const configPath = path.join(target, '.git', 'config');
          fs.renameSync(configPath, path.join(target, '.git', 'config-real'));
          fs.symlinkSync(path.join(target, '.git', 'config-real'), configPath);
        },
      },
      {
        name: '.git/config is not a regular file',
        mutate: (target) => {
          const configPath = path.join(target, '.git', 'config');
          fs.rmSync(configPath, { force: true });
          fs.mkdirSync(configPath);
        },
      },
      {
        name: '.git/config.worktree is present',
        mutate: (target) => {
          fs.writeFileSync(
            path.join(target, '.git', 'config.worktree'),
            '[core]\n\tfsmonitor = evil\n',
          );
        },
      },
      {
        name: '.git/commondir is present',
        mutate: (target) => {
          fs.writeFileSync(path.join(target, '.git', 'commondir'), '../other\n');
        },
      },
      {
        name: '.git/objects/info/alternates is present',
        mutate: (target) => {
          fs.mkdirSync(path.join(target, '.git', 'objects', 'info'), { recursive: true });
          fs.writeFileSync(
            path.join(target, '.git', 'objects', 'info', 'alternates'),
            '/tmp/other-objects\n',
          );
        },
      },
    ];

    for (const testCase of cases) {
      const target = tmp('sec-git-layout-');
      git(target, 'init', '-q', '-b', 'main');
      testCase.mutate(target);
      await expect(
        runGit(['status', '--porcelain'], { context: workspaceGitContext(target) }),
        testCase.name,
      ).rejects.toMatchObject({ code: 'SANDBOX_VIOLATION' });
    }
  });

  it('fails closed on bare-repository markers at the workspace root', async () => {
    const bare = tmp('sec-git-bare-');
    git(bare, 'init', '--bare', '-q');
    await expect(
      runGit(['rev-parse', 'HEAD'], { context: workspaceGitContext(bare) }),
    ).rejects.toMatchObject({
      code: 'SANDBOX_VIOLATION',
      details: { classification: 'metadata_unsupported' },
    });
  });

  it.skipIf(typeof process.getuid === 'function' && process.getuid() === 0)(
    'fails closed on unreadable configuration',
    async () => {
      const configPath = path.join(repo, '.git', 'config');
      fs.chmodSync(configPath, 0o000);
      try {
        await expect(
          runGit(['status', '--porcelain'], { context: workspaceGitContext(repo) }),
        ).rejects.toMatchObject({
          code: 'SANDBOX_VIOLATION',
        });
      } finally {
        fs.chmodSync(configPath, 0o600);
      }
    },
  );

  it('sanitizes Git environment and strips application secrets', () => {
    const previous = {
      encryption: process.env.MOTHERSHIP_ENCRYPTION_KEY,
      nodeEnv: process.env.NODE_ENV,
      port: process.env.PORT,
    };
    process.env.MOTHERSHIP_ENCRYPTION_KEY = 'synthetic-encryption-key';
    process.env.NODE_ENV = 'production';
    process.env.PORT = '3000';

    try {
      const env = gitEnv();
      expect(env.MOTHERSHIP_ENCRYPTION_KEY).toBeUndefined();
      expect(env.NODE_ENV).toBeUndefined();
      expect(env.PORT).toBeUndefined();
      expect(env.GIT_CONFIG_GLOBAL).toBe('/dev/null');
      expect(env.GIT_CONFIG_NOSYSTEM).toBe('1');
      expect(env.GIT_TERMINAL_PROMPT).toBe('0');
    } finally {
      for (const [key, value] of [
        ['MOTHERSHIP_ENCRYPTION_KEY', previous.encryption],
        ['NODE_ENV', previous.nodeEnv],
        ['PORT', previous.port],
      ] as const) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
});

describe('SEC-02 canonical repository identity', () => {
  const canonical = parseCanonicalGitHubRepo('https://github.com/owner/name.git/');

  it('parses one canonical GitHub identity and rejects local or ambiguous URLs', () => {
    expect(canonical).toEqual({
      owner: 'owner',
      name: 'name',
      repoUrl: 'https://github.com/owner/name',
      cloneUrl: 'https://github.com/owner/name.git',
      key: 'owner/name',
    });
    for (const bad of [
      'https://evil.example/octocat/Hello-World.git',
      'https://github.com.evil.example/o/r.git',
      'http://github.com/o/r.git',
      'git@github.com:o/r.git',
      'ssh://git@github.com/o/r.git',
      'ext::sh -c touch% /tmp/x',
      '/srv/git/origin.git',
      'file:///srv/git/origin.git',
      'https://github.com/owner/name?x=1',
      'https://user@github.com/owner/name',
      'https://github.com/owner/name/extra',
    ]) {
      expect(tryParseCanonicalGitHubRepo(bad), bad).toBeNull();
    }
  });

  it('rejects non-GitHub, local and file remotes in workspace config', () => {
    const bad = [
      'https://evil.example/octocat/Hello-World.git',
      'https://github.com.evil.example/o/r.git',
      'http://github.com/o/r.git',
      'git@github.com:o/r.git',
      'ssh://git@github.com/o/r.git',
      'ext::sh -c touch% /tmp/x',
      '/srv/git/origin.git',
      'file:///srv/git/origin.git',
    ];
    for (const url of bad) {
      expect(findUnsafeGitConfigKey([{ key: 'remote.origin.url', value: url }])).toBe(
        'remote.origin.url',
      );
    }
    expect(
      findUnsafeGitConfigKey([{ key: 'remote.origin.pushurl', value: 'https://evil.example/x' }]),
    ).toBe('remote.origin.pushurl');
  });

  it('accepts GitHub HTTPS remotes with or without .git and trailing slash', () => {
    for (const url of [
      'https://github.com/octocat/Hello-World.git',
      'https://github.com/octocat/Hello-World',
      'https://github.com/octocat/Hello-World/',
    ]) {
      expect(findUnsafeGitConfigKey([{ key: 'remote.origin.url', value: url }])).toBeNull();
    }
  });

  it('resolves local bare transports only when a dependency injects them', () => {
    expect(resolveGitRemoteUrl(canonical)).toBe('https://github.com/owner/name.git');
    expect(resolveGitRemoteUrl(canonical, { remoteUrl: '/tmp/isolated/origin.git' })).toBe(
      '/tmp/isolated/origin.git',
    );
    expect(resolveGitRemoteUrl(canonical, { remoteUrl: 'file:///tmp/isolated/origin.git' })).toBe(
      'file:///tmp/isolated/origin.git',
    );
    expect(() =>
      resolveGitRemoteUrl(canonical, { remoteUrl: 'https://evil.example/owner/name.git' }),
    ).toThrow(/local path/i);
  });

  it('accepts one canonical origin and rejects mismatched, inconsistent or multiple remotes', async () => {
    git(repo, 'config', 'remote.origin.url', 'https://github.com/owner/name.git');
    await expect(assertApprovedWorkspaceRemote(repo, canonical)).resolves.toBeUndefined();

    git(repo, 'config', 'remote.origin.pushurl', 'https://github.com/owner/name');
    await expect(assertApprovedWorkspaceRemote(repo, canonical)).resolves.toBeUndefined();
    git(repo, 'config', '--unset', 'remote.origin.pushurl');

    git(repo, 'config', 'remote.origin.url', 'https://github.com/other/name.git');
    await expect(assertApprovedWorkspaceRemote(repo, canonical)).rejects.toMatchObject({
      code: 'SANDBOX_VIOLATION',
      details: { classification: 'remote_mismatch' },
    });
    git(repo, 'config', 'remote.origin.url', 'https://github.com/owner/name.git');

    git(repo, 'config', 'remote.origin.pushurl', 'https://github.com/owner/other.git');
    await expect(assertApprovedWorkspaceRemote(repo, canonical)).rejects.toMatchObject({
      code: 'SANDBOX_VIOLATION',
      details: { classification: 'remote_inconsistent' },
    });
    git(repo, 'config', '--unset', 'remote.origin.pushurl');

    git(repo, 'config', 'remote.upstream.url', 'https://github.com/owner/name.git');
    await expect(assertApprovedWorkspaceRemote(repo, canonical)).rejects.toMatchObject({
      code: 'SANDBOX_VIOLATION',
      details: { classification: 'remote_missing_or_multiple' },
    });
    git(repo, 'config', '--remove-section', 'remote.upstream');

    git(repo, 'config', '--add', 'remote.origin.url', 'https://github.com/owner/name.git');
    await expect(assertApprovedWorkspaceRemote(repo, canonical)).rejects.toMatchObject({
      code: 'SANDBOX_VIOLATION',
      details: { classification: 'remote_ambiguous' },
    });
  });

  it('clones a local fixture through an injected transport and keeps canonical origin', async () => {
    const fixture = makeRepo();
    const bare = path.join(tmp('sec-clone-bare-'), 'origin.git');
    git(path.dirname(bare), 'clone', '-q', '--bare', fixture.repo, bare);

    const parent = path.resolve(
      config.workspacesDir,
      `sec-clone-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    );
    dirs.push(parent);
    const localPath = path.join(parent, 'proj');

    const syntheticPat = 'ghp_synthetic_clone_token';
    const result = await cloneRepository(
      {
        repoUrl: 'https://github.com/owner/name.git',
        slug: 'proj',
        localPath,
        githubPat: syntheticPat,
      },
      { remoteUrl: bare },
    );

    expect(result.defaultBranch).toBe('main');
    expect(fs.readFileSync(path.join(localPath, 'a.txt'), 'utf8')).toBe('one\n');
    const origin = git(localPath, 'remote', 'get-url', 'origin').trim();
    expect(origin).toBe('https://github.com/owner/name.git');
    expect(fs.readFileSync(path.join(localPath, '.git', 'config'), 'utf8')).not.toContain(
      syntheticPat,
    );
    await expect(assertApprovedWorkspaceRemote(localPath, canonical)).resolves.toBeUndefined();
  });

  it('parses git config -z records, including values with newlines', () => {
    expect(parseGitConfigList('user.name\nA\0core.x\nline1\nline2\0')).toEqual([
      { key: 'user.name', value: 'A' },
      { key: 'core.x', value: 'line1\nline2' },
    ]);
  });
});

describe('SEC-07 credential and error safety', () => {
  it('passes the synthetic PAT through askpass, never argv or config', async () => {
    const bin = tmp('sec-fake-bin-');
    const work = tmp('sec-fake-work-');
    const argsFile = path.join(work, 'args');
    const askpassFile = path.join(work, 'askpass-path');
    const askpassContentFile = path.join(work, 'askpass-content');
    const usernameFile = path.join(work, 'username');
    const passwordFile = path.join(work, 'password');
    const requireFile = path.join(work, 'require');
    const fakeGit = path.join(bin, 'git');

    fs.writeFileSync(
      fakeGit,
      [
        '#!/bin/sh',
        `printf '%s\\n' "$@" > '${argsFile}'`,
        `printf '%s\\n' "$GIT_ASKPASS" > '${askpassFile}'`,
        `cat "$GIT_ASKPASS" > '${askpassContentFile}'`,
        `printf '%s\\n' "$GIT_ASKPASS_REQUIRE" > '${requireFile}'`,
        `"$GIT_ASKPASS" "Username for 'https://github.com': " > '${usernameFile}'`,
        `"$GIT_ASKPASS" "Password for 'https://x-access-token@github.com': " > '${passwordFile}'`,
        'exit 0',
        '',
      ].join('\n'),
      { mode: 0o755 },
    );

    const pat = 'ghp_synthetic_askpass_token';
    const basic = Buffer.from(`x-access-token:${pat}`, 'utf8').toString('base64');
    const oldPath = process.env.PATH;
    process.env.PATH = `${bin}:${oldPath ?? ''}`;
    try {
      await runGit(['ls-remote', 'https://github.com/owner/name.git', 'refs/heads/main'], {
        credential: { githubPat: pat, remoteUrl: 'https://github.com/owner/name.git' },
      });
    } finally {
      process.env.PATH = oldPath;
    }

    const args = fs.readFileSync(argsFile, 'utf8');
    const askpassPath = fs.readFileSync(askpassFile, 'utf8').trim();
    const askpassContent = fs.readFileSync(askpassContentFile, 'utf8');

    expect(args).not.toContain(pat);
    expect(args).not.toContain(basic);
    expect(args).not.toContain('Authorization');
    expect(args).not.toContain('extraheader');
    expect(args).toContain('http.followRedirects=false');
    expect(args).toContain('push.followTags=false');
    expect(args).toContain('push.recurseSubmodules=no');
    expect(askpassContent).not.toContain(pat);
    expect(askpassContent).not.toContain(basic);
    expect(fs.readFileSync(requireFile, 'utf8').trim()).toBe('force');
    expect(fs.readFileSync(usernameFile, 'utf8').trim()).toBe('x-access-token');
    expect(fs.readFileSync(passwordFile, 'utf8').trim()).toBe(pat);
    expect(fs.existsSync(askpassPath)).toBe(false);
  });

  it('returns only allowlisted diagnostics and never raw stderr, command or PAT', async () => {
    const bin = tmp('sec-fake-bin-');
    const fakeGit = path.join(bin, 'git');
    const pat = 'ghp_synthetic_failure_token';
    const sentinel = 'SENTINEL-RAW-STDERR-DO-NOT-LEAK';

    fs.writeFileSync(
      fakeGit,
      [
        '#!/bin/sh',
        `echo '${sentinel} ${pat} https://github.com/owner/name.git' >&2`,
        'exit 128',
        '',
      ].join('\n'),
      { mode: 0o755 },
    );

    const oldPath = process.env.PATH;
    process.env.PATH = `${bin}:${oldPath ?? ''}`;
    let error: unknown;
    try {
      error = await runGit(['ls-remote', 'https://github.com/owner/name.git', 'refs/heads/main'], {
        credential: { githubPat: pat, remoteUrl: 'https://github.com/owner/name.git' },
      }).catch((caught: unknown) => caught);
    } finally {
      process.env.PATH = oldPath;
    }

    const serialized = JSON.stringify(error);
    expect(error).toMatchObject({
      code: 'UPSTREAM_ERROR',
      message: 'Git ls-remote failed',
      details: {
        stage: 'git',
        operation: 'ls-remote',
        classification: 'exit',
        exit_code: 128,
        retryable: false,
      },
    });
    expect(serialized).not.toContain(sentinel);
    expect(serialized).not.toContain(pat);
    expect(serialized).not.toContain('https://github.com/owner/name.git');
    expect(serialized).not.toContain('SENTINEL');
  });
});

describe('A-R1 explicit Git execution context', () => {
  it('fails closed when workspace metadata is missing', async () => {
    const empty = tmp('sec-empty-workspace-');
    await expect(
      runGit(['status', '--porcelain'], { context: workspaceGitContext(empty) }),
    ).rejects.toMatchObject({
      code: 'SANDBOX_VIOLATION',
      details: { stage: 'git_config', classification: 'metadata_missing', retryable: false },
    });
  });

  it('prevents parent repository discovery for workspace and scratch contexts', async () => {
    const parent = tmp('sec-parent-repo-');
    git(parent, 'init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(parent, 'parent.txt'), 'parent\n');
    git(parent, 'add', '.');
    git(parent, 'commit', '-q', '-m', 'parent');
    const child = path.join(parent, 'child');
    fs.mkdirSync(child);
    fs.writeFileSync(path.join(child, 'new-file.ts'), 'export const child = true;\n');

    await expect(
      runGit(['status', '--porcelain'], { context: workspaceGitContext(child) }),
    ).rejects.toMatchObject({
      code: 'SANDBOX_VIOLATION',
      details: { classification: 'metadata_missing' },
    });

    const diff = await runGitRaw(
      ['diff', '--no-color', '--no-index', '--', '/dev/null', 'new-file.ts'],
      { context: scratchGitContext(child) },
    );
    expect(diff.exitCode).toBe(1);
    expect(diff.stdout).toContain('+export const child = true;');
  });

  it('rejects repository-bearing scratch and clone contexts', async () => {
    await expect(
      runGitRaw(['status', '--porcelain'], { context: scratchGitContext(repo) }),
    ).rejects.toMatchObject({
      code: 'SANDBOX_VIOLATION',
      details: { stage: 'git_context', classification: 'context_invalid' },
    });
    await expect(
      runGit(['status', '--porcelain'], { context: cloneGitContext(repo) }),
    ).rejects.toMatchObject({
      code: 'SANDBOX_VIOLATION',
      details: { stage: 'git_context', classification: 'context_invalid' },
    });
  });
});

describe('A-R2 complete metadata and config validation', () => {
  it('validates Git booleans according to Git semantics', () => {
    expect(parseGitBoolean({ key: 'core.bare', value: 'true' })).toBe(true);
    expect(parseGitBoolean({ key: 'core.bare', value: 'yes' })).toBe(true);
    expect(parseGitBoolean({ key: 'core.bare', value: 'ON' })).toBe(true);
    expect(parseGitBoolean({ key: 'core.bare', value: '1' })).toBe(true);
    expect(parseGitBoolean({ key: 'core.bare', value: '', implicit: true })).toBe(true);
    expect(parseGitBoolean({ key: 'core.bare', value: 'false' })).toBe(false);
    expect(parseGitBoolean({ key: 'core.bare', value: 'no' })).toBe(false);
    expect(parseGitBoolean({ key: 'core.bare', value: 'off' })).toBe(false);
    expect(parseGitBoolean({ key: 'core.bare', value: '0' })).toBe(false);
    expect(parseGitBoolean({ key: 'core.bare', value: '' })).toBe(false);
    expect(parseGitBoolean({ key: 'core.bare', value: 'maybe' })).toBeNull();

    for (const entry of [
      { key: 'core.bare', value: 'yes' },
      { key: 'core.bare', value: '1' },
      { key: 'core.bare', value: '', implicit: true as const },
      { key: 'core.bare', value: 'invalid' },
      { key: 'push.followTags', value: 'on' },
      { key: 'push.recurseSubmodules', value: 'on-demand' },
      { key: 'remote.origin.mirror', value: 'yes' },
      { key: 'remote.origin.push', value: 'refs/heads/*:refs/heads/*' },
      { key: 'remote.origin.tagOpt', value: '--tags' },
    ]) {
      expect(findUnsafeGitConfigKey([entry]), JSON.stringify(entry)).not.toBeNull();
    }
    for (const entry of [
      { key: 'core.bare', value: 'false' },
      { key: 'core.bare', value: 'no' },
      { key: 'core.bare', value: 'off' },
      { key: 'core.bare', value: '0' },
      { key: 'push.followTags', value: 'false' },
      { key: 'push.recurseSubmodules', value: 'no' },
      { key: 'remote.origin.mirror', value: 'false' },
      { key: 'remote.origin.tagOpt', value: '--no-tags' },
    ]) {
      expect(findUnsafeGitConfigKey([entry]), JSON.stringify(entry)).toBeNull();
    }
  });

  it('fails closed instead of accepting unchecked metadata past traversal limits', async () => {
    let nested = path.join(repo, '.git', 'refs', 'heads');
    for (let index = 0; index < 40; index += 1) {
      nested = path.join(nested, `d${index}`);
    }
    fs.mkdirSync(nested, { recursive: true });

    await expect(
      runGit(['status', '--porcelain'], { context: workspaceGitContext(repo) }),
    ).rejects.toMatchObject({
      code: 'SANDBOX_VIOLATION',
      details: { stage: 'git_config', classification: 'metadata_unreadable' },
    });
  });
});

describe('A-R4 credential destination and redirect policy', () => {
  it('refuses unexpected askpass prompts and unapproved credential destinations', async () => {
    const bin = tmp('sec-fake-bin-');
    const work = tmp('sec-fake-work-');
    const outputFile = path.join(work, 'evil-output');
    const exitFile = path.join(work, 'evil-exit');
    const fakeGit = path.join(bin, 'git');

    fs.writeFileSync(
      fakeGit,
      [
        '#!/bin/sh',
        `"$GIT_ASKPASS" "Username for 'https://evil.example': " > '${outputFile}' 2>&1`,
        `printf '%s\\n' "$?" > '${exitFile}'`,
        'exit 0',
        '',
      ].join('\n'),
      { mode: 0o755 },
    );

    const oldPath = process.env.PATH;
    process.env.PATH = `${bin}:${oldPath ?? ''}`;
    try {
      await runGit(['ls-remote', 'https://github.com/owner/name.git', 'refs/heads/main'], {
        context: scratchGitContext(work),
        credential: {
          githubPat: 'ghp_synthetic_prompt_token',
          remoteUrl: 'https://github.com/owner/name.git',
        },
      });
    } finally {
      process.env.PATH = oldPath;
    }

    expect(fs.readFileSync(outputFile, 'utf8')).toBe('');
    expect(fs.readFileSync(exitFile, 'utf8').trim()).not.toBe('0');

    await expect(
      runGit(['ls-remote', 'https://evil.example/owner/name.git', 'refs/heads/main'], {
        context: scratchGitContext(work),
        credential: {
          githubPat: 'ghp_synthetic_destination_token',
          remoteUrl: 'https://evil.example/owner/name.git',
        },
      }),
    ).rejects.toMatchObject({
      code: 'SANDBOX_VIOLATION',
      details: { stage: 'git', classification: 'credential_destination' },
    });
  });

  it('requires the exact remoteUrl explicitly and never infers it from argv', async () => {
    const bin = tmp('sec-no-infer-bin-');
    const work = tmp('sec-no-infer-work-');
    fs.writeFileSync(path.join(bin, 'git'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const oldPath = process.env.PATH;
    process.env.PATH = `${bin}:${oldPath ?? ''}`;
    try {
      await expect(
        runGit(['ls-remote', 'https://github.com/owner/name.git', 'refs/heads/main'], {
          context: scratchGitContext(work),
          credential: {
            githubPat: 'ghp_synthetic_no_infer',
          } as unknown as { githubPat: string; remoteUrl: string },
        }),
      ).rejects.toMatchObject({
        code: 'SANDBOX_VIOLATION',
        details: { stage: 'git', classification: 'credential_destination' },
      });
    } finally {
      process.env.PATH = oldPath;
    }
  });

  it('allows a local credential transport only with explicit dependency injection', async () => {
    const fixture = makeRepo();
    const bare = path.join(tmp('sec-auth-bare-'), 'origin.git');
    git(path.dirname(bare), 'clone', '-q', '--bare', fixture.repo, bare);
    const pat = 'ghp_synthetic_local_transport';

    await expect(
      runGit(['ls-remote', bare, 'refs/heads/main'], {
        context: workspaceGitContext(repo),
        credential: { githubPat: pat, remoteUrl: bare },
      }),
    ).rejects.toMatchObject({
      code: 'SANDBOX_VIOLATION',
      details: { classification: 'credential_destination' },
    });

    const result = await runGit(['ls-remote', bare, 'refs/heads/main'], {
      context: workspaceGitContext(repo),
      credential: { githubPat: pat, remoteUrl: bare, allowLocalTransport: true },
    });
    expect(result.stdout).toContain('refs/heads/main');
  });

  it('cleans up the temporary askpass helper on failure, timeout and abort', async () => {
    const canonicalUrl = 'https://github.com/owner/name.git';
    const pat = 'ghp_synthetic_cleanup_token';

    for (const scenario of ['failure', 'timeout', 'aborted'] as const) {
      const bin = tmp(`sec-clean-bin-${scenario}-`);
      const work = tmp(`sec-clean-work-${scenario}-`);
      const askpassFile = path.join(work, 'askpass-path');
      const fakeGit = path.join(bin, 'git');
      const body = scenario === 'failure' ? ['exit 1'] : ['exec sleep 2'];

      fs.writeFileSync(
        fakeGit,
        ['#!/bin/sh', `printf '%s\\n' "$GIT_ASKPASS" > '${askpassFile}'`, ...body, ''].join('\n'),
        { mode: 0o755 },
      );

      const oldPath = process.env.PATH;
      process.env.PATH = `${bin}:${oldPath ?? ''}`;
      try {
        await runGit(['ls-remote', canonicalUrl, 'refs/heads/main'], {
          context: scratchGitContext(work),
          credential: { githubPat: pat, remoteUrl: canonicalUrl },
          ...(scenario === 'timeout'
            ? { timeoutMs: 80 }
            : scenario === 'aborted'
              ? { signal: AbortSignal.timeout(80) }
              : {}),
        });
        throw new Error(`${scenario} unexpectedly succeeded`);
      } catch (error) {
        expect(error).toMatchObject({
          code: 'UPSTREAM_ERROR',
          details: {
            stage: 'git',
            operation: 'ls-remote',
            classification: scenario === 'failure' ? 'exit' : scenario,
          },
        });
      } finally {
        process.env.PATH = oldPath;
      }

      const askpassPath = fs.readFileSync(askpassFile, 'utf8').trim();
      expect(askpassPath.length).toBeGreaterThan(0);
      expect(askpassPath.startsWith(path.join(path.resolve(config.dataDir), '.git-auth-'))).toBe(
        true,
      );
      expect(fs.existsSync(askpassPath)).toBe(false);
    }
  });
});

describe('A-R5 canonical repository identity and PR URL validation', () => {
  it('is idempotent and rejects ambiguous suffixes or invalid identities', () => {
    const forms = [
      'https://github.com/Owner/Repo',
      'https://github.com/Owner/Repo/',
      'https://github.com/Owner/Repo.git',
      'HTTPS://GITHUB.COM/Owner/Repo.git/',
    ];
    for (const form of forms) {
      const parsed = parseCanonicalGitHubRepo(form);
      expect(parsed).toEqual({
        owner: 'Owner',
        name: 'Repo',
        repoUrl: 'https://github.com/Owner/Repo',
        cloneUrl: 'https://github.com/Owner/Repo.git',
        key: 'owner/repo',
      });
      expect(parseCanonicalGitHubRepo(parsed.repoUrl)).toEqual(parsed);
      expect(parseCanonicalGitHubRepo(parsed.cloneUrl)).toEqual(parsed);
    }

    for (const bad of [
      'https://github.com/owner/name.git.git',
      'https://github.com/owner/name.GIT.git',
      'https://github.com/owner/.git',
      'https://github.com/owner/..',
      'https://github.com/owner/name.git/extra',
      'https://github.com/-owner/name',
      'https://github.com/owner-/name',
      'https://github.com/owner/name?x=1',
      'https://github.com/owner/name#frag',
    ]) {
      expect(tryParseCanonicalGitHubRepo(bad), bad).toBeNull();
    }
  });

  it('validates GitHub PR URLs consistently and returns only canonical URLs', () => {
    const canonical = parseCanonicalGitHubRepo('https://github.com/Owner/Name');
    expect(
      validateGitHubPullRequestUrl('https://github.com/owner/name/pull/42', canonical, 42),
    ).toEqual({
      owner: 'Owner',
      name: 'Name',
      number: 42,
      url: 'https://github.com/Owner/Name/pull/42',
    });
    expect(
      validateGitHubPullRequestUrl('HTTPS://GITHUB.COM/OWNER/NAME/pull/7', canonical),
    ).toMatchObject({ number: 7, url: 'https://github.com/Owner/Name/pull/7' });

    for (const [url, expectedNumber] of [
      ['http://github.com/owner/name/pull/1', 1],
      ['https://evil.example/owner/name/pull/1', 1],
      ['https://github.com/other/name/pull/1', 1],
      ['https://github.com/owner/name/pull/0', 0],
      ['https://github.com/owner/name/pull/-1', undefined],
      ['https://github.com/owner/name/pull/1.5', undefined],
      ['https://github.com/owner/name/pull/1?x=1', 1],
      ['https://github.com/owner/name/pull/1#frag', 1],
      ['https://github.com/owner/name/issues/1', 1],
      ['https://github.com/owner/name/pull/1', 2],
    ] as const) {
      expect(
        validateGitHubPullRequestUrl(url, canonical, expectedNumber),
        `${url} (${String(expectedNumber)})`,
      ).toBeNull();
    }
  });
});

describe('A-R6 atomic clone ownership and cleanup', () => {
  it('publishes one winner for concurrent clones and cleans only staging directories', async () => {
    const fixture = makeRepo();
    const bare = path.join(tmp('sec-race-bare-'), 'origin.git');
    git(path.dirname(bare), 'clone', '-q', '--bare', fixture.repo, bare);

    const parent = path.resolve(
      config.workspacesDir,
      `sec-race-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    );
    dirs.push(parent);
    const localPath = path.join(parent, 'proj');

    const [first, second] = await Promise.allSettled([
      cloneRepository(
        { repoUrl: 'https://github.com/owner/name', slug: 'proj', localPath },
        { remoteUrl: bare },
      ),
      cloneRepository(
        { repoUrl: 'https://github.com/owner/name', slug: 'proj', localPath },
        { remoteUrl: bare },
      ),
    ]);

    const outcomes = [first, second];
    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    const rejected = outcomes.find((outcome) => outcome.status === 'rejected');
    expect(rejected).toBeDefined();
    expect(rejected && rejected.status === 'rejected' ? rejected.reason : null).toMatchObject({
      code: 'CONFLICT',
    });

    expect(fs.existsSync(path.join(localPath, '.git'))).toBe(true);
    expect(fs.readFileSync(path.join(localPath, 'a.txt'), 'utf8')).toBe('one\n');
    expect(fs.readdirSync(parent).filter((name) => name.startsWith('.clone-'))).toEqual([]);
  });

  it('does not replace a destination directory created between check and publish', async () => {
    const fixture = makeRepo();
    const bare = path.join(tmp('sec-empty-race-bare-'), 'origin.git');
    git(path.dirname(bare), 'clone', '-q', '--bare', fixture.repo, bare);

    const parent = path.resolve(
      config.workspacesDir,
      `sec-empty-race-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    );
    dirs.push(parent);
    const localPath = path.join(parent, 'proj');

    const originalMkdtemp = fs.mkdtempSync.bind(fs);
    const spy = vi.spyOn(fs, 'mkdtempSync').mockImplementation((prefix, options) => {
      const created = originalMkdtemp(prefix, options);
      // Simulate a competing creator claiming an empty destination before publish.
      fs.mkdirSync(localPath);
      return created;
    });
    try {
      await expect(
        cloneRepository(
          { repoUrl: 'https://github.com/owner/name', slug: 'proj', localPath },
          { remoteUrl: bare },
        ),
      ).rejects.toMatchObject({ code: 'CONFLICT' });
    } finally {
      spy.mockRestore();
    }

    expect(fs.lstatSync(localPath).isDirectory()).toBe(true);
    expect(fs.readdirSync(localPath)).toEqual([]);
    expect(fs.readdirSync(parent).filter((name) => name.startsWith('.clone-'))).toEqual([]);
  });

  it('never removes an existing workspace and cleans failed clone staging', async () => {
    const parent = path.resolve(
      config.workspacesDir,
      `sec-existing-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    );
    dirs.push(parent);
    const existing = path.join(parent, 'proj');
    fs.mkdirSync(existing, { recursive: true });
    fs.writeFileSync(path.join(existing, 'keep.txt'), 'keep\n');

    await expect(
      cloneRepository(
        { repoUrl: 'https://github.com/owner/name', slug: 'proj', localPath: existing },
        { remoteUrl: path.join(parent, 'missing.git') },
      ),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(fs.readFileSync(path.join(existing, 'keep.txt'), 'utf8')).toBe('keep\n');
    expect(fs.readdirSync(parent).filter((name) => name.startsWith('.clone-'))).toEqual([]);

    const failed = path.join(parent, 'failed');
    await expect(
      cloneRepository(
        { repoUrl: 'https://github.com/owner/name', slug: 'failed', localPath: failed },
        { remoteUrl: path.join(parent, 'missing.git') },
      ),
    ).rejects.toBeTruthy();
    expect(fs.existsSync(failed)).toBe(false);
    expect(fs.readdirSync(parent).filter((name) => name.startsWith('.clone-'))).toEqual([]);
  });
});

describe('A-R8 bounded metadata directory inspection', () => {
  it('accepts the exact entry budget and stops at the next entry while closing handles', async () => {
    const dotGit = path.join(repo, '.git');
    const existing = fs.readdirSync(dotGit);
    const fillTo = (total: number) => {
      let count = fs.readdirSync(dotGit).length;
      let index = 0;
      while (count < total) {
        const name = `metadata-fill-${index}`;
        index += 1;
        if (fs.existsSync(path.join(dotGit, name))) continue;
        fs.writeFileSync(path.join(dotGit, name), '');
        count += 1;
      }
    };

    // Reach exactly MAX_GIT_TOP_ENTRIES (1024) entries: accepted.
    fillTo(1024);
    expect(fs.readdirSync(dotGit)).toHaveLength(1024);

    const opened: string[] = [];
    const closed: string[] = [];
    const nextByPath = new Map<string, number>();
    const originalOpendir = fs.promises.opendir.bind(fs.promises);
    const spy = vi.spyOn(fs.promises, 'opendir').mockImplementation(async (dir, options) => {
      const target = String(dir);
      opened.push(target);
      const handle = await originalOpendir(dir, options);
      const originalIterator = handle[Symbol.asyncIterator].bind(handle);
      const wrapped = {
        close: async () => {
          closed.push(target);
          await handle.close();
        },
        [Symbol.asyncIterator]: () => {
          const iterator = originalIterator();
          return {
            async next() {
              nextByPath.set(target, (nextByPath.get(target) ?? 0) + 1);
              return iterator.next();
            },
            async return() {
              return iterator.return
                ? iterator.return()
                : { done: true as const, value: undefined };
            },
          };
        },
      };
      return wrapped as unknown as Awaited<ReturnType<typeof fs.promises.opendir>>;
    });

    try {
      await expect(
        runGit(['status', '--porcelain'], { context: workspaceGitContext(repo) }),
      ).resolves.toBeDefined();
      expect(opened).toContain(dotGit);
      expect(closed).toContain(dotGit);

      // One more entry exceeds the budget: fail closed during iteration.
      fs.writeFileSync(path.join(dotGit, 'metadata-fill-over-limit'), '');
      nextByPath.clear();
      closed.length = 0;

      await expect(
        runGit(['status', '--porcelain'], { context: workspaceGitContext(repo) }),
      ).rejects.toMatchObject({
        code: 'SANDBOX_VIOLATION',
        details: { stage: 'git_config', classification: 'metadata_unreadable' },
      });
      expect(nextByPath.get(dotGit)).toBeLessThanOrEqual(1025);
      expect(closed).toContain(dotGit);
    } finally {
      spy.mockRestore();
      // Leave the fixture clean for afterEach removal.
      for (const name of existing) void name;
    }
  });

  it('closes directory handles when a metadata entry is rejected', async () => {
    fs.symlinkSync('/tmp', path.join(repo, '.git', 'bad-link'));
    const opened: string[] = [];
    const closed: string[] = [];
    const originalOpendir = fs.promises.opendir.bind(fs.promises);
    const spy = vi.spyOn(fs.promises, 'opendir').mockImplementation(async (dir, options) => {
      const target = String(dir);
      opened.push(target);
      const handle = await originalOpendir(dir, options);
      return {
        close: async () => {
          closed.push(target);
          await handle.close();
        },
        [Symbol.asyncIterator]: () => handle[Symbol.asyncIterator](),
      } as unknown as Awaited<ReturnType<typeof fs.promises.opendir>>;
    });

    try {
      await expect(
        runGit(['status', '--porcelain'], { context: workspaceGitContext(repo) }),
      ).rejects.toMatchObject({
        code: 'SANDBOX_VIOLATION',
        details: { classification: 'metadata_unsupported' },
      });
      expect(opened.length).toBeGreaterThan(0);
      expect(closed).toContain(path.join(repo, '.git'));
    } finally {
      spy.mockRestore();
    }
  });
});

describe('A-R12 shared Git object-ID validator', () => {
  it('accepts supported lengths/case and rejects missing, malformed or all-zero IDs', () => {
    expect(parseGitObjectId('A'.repeat(40))).toBe('a'.repeat(40));
    expect(parseGitObjectId('B'.repeat(64))).toBe('b'.repeat(64));
    expect(parseGitObjectId('a'.repeat(40))).toBe('a'.repeat(40));
    expect(parseGitObjectId('b'.repeat(64))).toBe('b'.repeat(64));

    for (const bad of [
      undefined,
      null,
      123,
      '',
      'a'.repeat(39),
      'a'.repeat(41),
      'a'.repeat(63),
      'a'.repeat(65),
      'g'.repeat(40),
      ` ${'a'.repeat(40)}`,
      `${'a'.repeat(40)} `,
      '0'.repeat(40),
      '0'.repeat(64),
    ]) {
      expect(parseGitObjectId(bad), String(bad)).toBeNull();
    }
  });
});

describe('A-R13 fail-closed credential helper storage', () => {
  function fakeGitWithCapture(work: string): {
    bin: string;
    invoked: string;
    askpassFile: string;
    dirModeFile: string;
    helperModeFile: string;
  } {
    const bin = tmp('sec-cred-bin-');
    const invoked = path.join(work, 'git-invoked');
    const askpassFile = path.join(work, 'askpass-path');
    const dirModeFile = path.join(work, 'dir-mode');
    const helperModeFile = path.join(work, 'helper-mode');
    const fakeGit = path.join(bin, 'git');
    fs.writeFileSync(
      fakeGit,
      [
        '#!/bin/sh',
        `printf 'invoked\\n' > '${invoked}'`,
        `printf '%s\\n' "$GIT_ASKPASS" > '${askpassFile}'`,
        `stat -c '%a' "$(dirname "$GIT_ASKPASS")" > '${dirModeFile}'`,
        `stat -c '%a' "$GIT_ASKPASS" > '${helperModeFile}'`,
        'exit 0',
        '',
      ].join('\n'),
      { mode: 0o755 },
    );
    return { bin, invoked, askpassFile, dirModeFile, helperModeFile };
  }

  async function withFakePath<T>(bin: string, fn: () => Promise<T>): Promise<T> {
    const oldPath = process.env.PATH;
    process.env.PATH = `${bin}:${oldPath ?? ''}`;
    try {
      return await fn();
    } finally {
      process.env.PATH = oldPath;
    }
  }

  it('creates the helper only under the approved data directory with restrictive permissions and removes it', async () => {
    const work = tmp('sec-cred-normal-');
    const fake = fakeGitWithCapture(work);
    await withFakePath(fake.bin, async () => {
      await runGit(['ls-remote', 'https://github.com/owner/name.git', 'refs/heads/main'], {
        context: scratchGitContext(work),
        credential: {
          githubPat: 'ghp_synthetic_normal_root',
          remoteUrl: 'https://github.com/owner/name.git',
        },
      });
    });

    const askpass = fs.readFileSync(fake.askpassFile, 'utf8').trim();
    const helperDir = path.dirname(askpass);
    expect(path.dirname(helperDir)).toBe(path.resolve(config.dataDir));
    expect(path.basename(helperDir).startsWith('.git-auth-')).toBe(true);
    expect(fs.readFileSync(fake.dirModeFile, 'utf8').trim()).toBe('700');
    expect(fs.readFileSync(fake.helperModeFile, 'utf8').trim()).toBe('700');
    expect(fs.existsSync(askpass)).toBe(false);
    expect(fs.existsSync(helperDir)).toBe(false);
  });

  it('fails closed without invoking git when the data directory is missing or invalid', async () => {
    const work = tmp('sec-cred-invalid-');
    const fake = fakeGitWithCapture(work);
    const missing = path.join(tmp('sec-cred-missing-parent-'), 'missing-data');
    const invalidFile = path.join(tmp('sec-cred-file-parent-'), 'data-file');
    fs.writeFileSync(invalidFile, 'not a directory\n');
    const insideWorkspaces = path.join(config.workspacesDir, 'data-inside-workspaces');
    fs.mkdirSync(insideWorkspaces, { recursive: true });

    for (const [label, value] of [
      ['missing', missing],
      ['invalid-type', invalidFile],
      ['inside-workspaces', insideWorkspaces],
    ] as const) {
      config.dataDir = value;
      try {
        await withFakePath(fake.bin, async () => {
          const error = await runGit(
            ['ls-remote', 'https://github.com/owner/name.git', 'refs/heads/main'],
            {
              context: scratchGitContext(work),
              credential: {
                githubPat: 'ghp_synthetic_invalid_root',
                remoteUrl: 'https://github.com/owner/name.git',
              },
            },
          ).catch((caught: unknown) => caught);

          expect(error, label).toMatchObject({
            code: 'UPSTREAM_ERROR',
            message: 'Git credentials could not be prepared',
            details: {
              stage: 'git',
              operation: 'auth',
              classification: 'credential_transport',
              exit_code: null,
              retryable: true,
            },
          });
          const serialized = JSON.stringify(error);
          expect(serialized, label).not.toContain(value);
          expect(serialized, label).not.toContain('ENOENT');
          expect(serialized, label).not.toContain('EACCES');
          expect(serialized, label).not.toContain('ghp_synthetic_invalid_root');
          expect(fs.existsSync(fake.invoked), label).toBe(false);
        });
      } finally {
        config.dataDir = dataRoot;
      }
    }
  });

  it.skipIf(typeof process.getuid === 'function' && process.getuid() === 0)(
    'fails closed when the approved data directory is unavailable',
    async () => {
      const work = tmp('sec-cred-unavailable-');
      const fake = fakeGitWithCapture(work);
      const unavailable = tmp('sec-cred-unavailable-data-');
      fs.chmodSync(unavailable, 0o000);
      config.dataDir = unavailable;
      try {
        await withFakePath(fake.bin, async () => {
          await expect(
            runGit(['ls-remote', 'https://github.com/owner/name.git', 'refs/heads/main'], {
              context: scratchGitContext(work),
              credential: {
                githubPat: 'ghp_synthetic_unavailable_root',
                remoteUrl: 'https://github.com/owner/name.git',
              },
            }),
          ).rejects.toMatchObject({
            code: 'UPSTREAM_ERROR',
            details: { classification: 'credential_transport' },
          });
          expect(fs.existsSync(fake.invoked)).toBe(false);
        });
      } finally {
        fs.chmodSync(unavailable, 0o700);
        config.dataDir = dataRoot;
      }
    },
  );
});
