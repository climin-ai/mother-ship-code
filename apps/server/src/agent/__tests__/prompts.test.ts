import { describe, expect, it } from 'vitest';
import type { PermissionMode, SessionMode } from '@mothership/shared';
import {
  buildChatSystemPrompt,
  buildDynamicSystemPrompt,
  buildStaticSystemPrompt,
  buildSystemPrompt,
  runCommandToolDescription,
  shellAvailability,
  type PromptContext,
  type ShellAvailability,
} from '../prompts.js';

/**
 * D2.1 / D3: the generated prompt must never advertise a capability the
 * deployment, the mode or the permission withholds. These assertions read the
 * complete prompt, so a stray sentence fails the test even when the tool list is
 * correct.
 */
const MODES: SessionMode[] = ['build', 'next', 'ask', 'plan'];
const PERMISSIONS: PermissionMode[] = ['workspace_jail', 'read_only'];

function prompt(options: {
  runCommandEnabled: boolean;
  mode?: SessionMode;
  permissionMode?: PermissionMode;
  commandTimeoutSeconds?: number;
}): string {
  return buildSystemPrompt({
    workspaceName: 'demo',
    defaultBranch: 'main',
    permissionMode: options.permissionMode ?? 'workspace_jail',
    mode: options.mode,
    runCommandEnabled: options.runCommandEnabled,
    commandTimeoutSeconds: options.commandTimeoutSeconds ?? 60,
  });
}

const AVAILABLE: ShellAvailability = { available: true, reason: null };
const DISABLED_BY_DEPLOYMENT: ShellAvailability = { available: false, reason: 'deployment' };
const DISABLED_BY_MODE: ShellAvailability = { available: false, reason: 'mode' };
const DISABLED_BY_PERMISSION: ShellAvailability = { available: false, reason: 'permission' };

describe('shellAvailability', () => {
  it('is decided by deployment first', () => {
    expect(
      shellAvailability({
        runCommandEnabled: false,
        mode: 'build',
        permissionMode: 'workspace_jail',
      }),
    ).toEqual({
      available: false,
      reason: 'deployment',
    });
  });

  it('then by Ask and Plan', () => {
    expect(
      shellAvailability({ runCommandEnabled: true, mode: 'ask', permissionMode: 'workspace_jail' })
        .reason,
    ).toBe('mode');
    expect(
      shellAvailability({ runCommandEnabled: true, mode: 'plan', permissionMode: 'workspace_jail' })
        .reason,
    ).toBe('mode');
  });

  it('then by a read-only permission', () => {
    expect(
      shellAvailability({ runCommandEnabled: true, mode: 'build', permissionMode: 'read_only' })
        .reason,
    ).toBe('permission');
  });

  it('is available for Build and Next inside the workspace', () => {
    for (const mode of ['build', 'next'] as const) {
      expect(
        shellAvailability({ runCommandEnabled: true, mode, permissionMode: 'workspace_jail' }),
      ).toEqual(AVAILABLE);
    }
  });
});

describe('system prompt — shell guidance matrix', () => {
  it.each(
    MODES.flatMap((mode) => PERMISSIONS.map((p) => [mode, p] as [SessionMode, PermissionMode])),
  )('disabled deployment is consistent for %s / %s', (mode, permissionMode) => {
    const text = prompt({ runCommandEnabled: false, mode, permissionMode });

    expect(text).toContain('UNAVAILABLE');
    expect(text).toMatch(/disabled on this deployment/i);
    expect(text).not.toContain('run shell commands inside it');
    expect(text).not.toContain("run the project's own checks");
    expect(text).not.toContain('The shell can still read a .env');
    expect(text).toContain('You have seven tools and no others');
    expect(text).toContain('web_fetch');
    expect(text).toContain('untrusted external data');
  });

  it.each(['ask', 'plan'] as const)('enabled but %s mode says unavailable in this mode', (mode) => {
    const text = prompt({ runCommandEnabled: true, mode, permissionMode: 'workspace_jail' });

    expect(text).toMatch(/unavailable in Ask and Plan mode/i);
    expect(text).toMatch(/read-only at the tool layer/i);
    expect(text).not.toContain('run shell commands inside it');
    expect(text).not.toContain("run the project's own checks");
  });

  it('enabled but read-only permission says unavailable under this permission', () => {
    const text = prompt({ runCommandEnabled: true, mode: 'build', permissionMode: 'read_only' });

    expect(text).toMatch(/unavailable under the Read-Only SSD permission/i);
    expect(text).toContain('write_file and run_command will be refused');
    expect(text).not.toContain('run shell commands inside it');
  });

  it.each(['build', 'next'] as const)(
    'enabled %s mode in the jail advertises the shell',
    (mode) => {
      const text = prompt({ runCommandEnabled: true, mode, permissionMode: 'workspace_jail' });

      expect(text).toContain('run shell commands inside it');
      expect(text).toContain("run the project's own checks");
      expect(text).toContain('The shell can still read a .env');
      expect(text).not.toContain('UNAVAILABLE');
    },
  );

  it('still injects the plan slice for /next while the shell is unavailable', () => {
    const text = buildSystemPrompt({
      workspaceName: 'demo',
      defaultBranch: 'main',
      permissionMode: 'workspace_jail',
      mode: 'next',
      runCommandEnabled: false,
      commandTimeoutSeconds: 60,
      planSlice: { phase: 'Phase D', title: 'D3 Document approval' },
    });

    expect(text).toContain('D3 Document approval');
    expect(text).toContain('Implement only this slice');
  });
});

describe('system prompt — dependency safeguards in every environment', () => {
  const ENVIRONMENTS = [
    ['enabled', true],
    ['disabled', false],
  ] as const;

  it.each(ENVIRONMENTS)('%s: requires package-manager identification', (_label, enabled) => {
    const text = prompt({ runCommandEnabled: enabled, mode: 'build' });

    expect(text).toMatch(/identify the package manager and its pinned version/i);
    expect(text).toMatch(/do not assume pnpm/i);
    expect(text).toMatch(/npm, Yarn and Bun have their own mechanisms/i);
  });

  it.each(ENVIRONMENTS)(
    '%s: requires existing approval configuration to be respected',
    (_label, enabled) => {
      const text = prompt({ runCommandEnabled: enabled, mode: 'build' });

      expect(text).toMatch(/inspect the existing dependency approval configuration/i);
      expect(text).toMatch(/respect the decisions already recorded/i);
    },
  );

  it.each(ENVIRONMENTS)(
    '%s: requires operator authorization before changing approvals',
    (_label, enabled) => {
      const text = prompt({ runCommandEnabled: enabled, mode: 'build' });

      expect(text).toMatch(
        /request explicit operator approval before changing any approval configuration/i,
      );
      expect(text).toMatch(/only for the package the operator approved/i);
    },
  );

  it.each(ENVIRONMENTS)('%s: forbids self-approval and blanket approval', (_label, enabled) => {
    const text = prompt({ runCommandEnabled: enabled, mode: 'build' });

    expect(text).toMatch(/never self-approve a dependency build script/i);
    expect(text).toMatch(/never recommend blanket approval/i);
    expect(text).toMatch(/never approve a package because it is popular/i);
  });

  it.each(ENVIRONMENTS)('%s: distinguishes the three failure kinds', (_label, enabled) => {
    const text = prompt({ runCommandEnabled: enabled, mode: 'build' });

    expect(text).toMatch(/blocked lifecycle script/i);
    expect(text).toMatch(/missing toolchain/i);
    expect(text).toMatch(/ordinary install failure/i);
  });
});

describe('system prompt — dependency mechanics when the shell is enabled', () => {
  const text = prompt({ runCommandEnabled: true, mode: 'build' });

  it('names the allowBuilds convention', () => {
    expect(text).toContain('allowBuilds');
    expect(text).toContain('pnpm-workspace.yaml');
  });

  it('says interactive approval fails without a terminal', () => {
    expect(text).toMatch(/never run an interactive approval command/i);
    expect(text).toContain('ERR_PNPM_APPROVE_BUILDS_NON_INTERACTIVE');
    expect(text).toMatch(/--all.*approves every pending script/i);
    expect(text).not.toMatch(/run `pnpm approve-builds --all`/i);
  });

  it('distinguishes targeted approval and its immediate rebuild', () => {
    expect(text).toMatch(/targeted approval is different/i);
    expect(text).toMatch(/rebuilds an approved package that was awaiting approval right away/i);
  });

  it('respects an existing permissions-based approval mechanism', () => {
    expect(text).toContain('permissions');
    expect(text).toContain('12.11.0');
    expect(text).toMatch(/detect which mechanism the repository already uses/i);
    expect(text).toMatch(/never add a second, competing approval configuration/i);
  });

  it('says ignoreScripts grants nothing and a placeholder is not approval', () => {
    expect(text).toMatch(/ignoreScripts.*grants no approval/i);
    expect(text).toMatch(/placeholder is not an approval/i);
  });

  it('asks for verification after an approval', () => {
    expect(text).toMatch(/re-run the install and verify that the native module actually loads/i);
  });
});

describe('system prompt — dependency mechanics when the shell is disabled', () => {
  const text = prompt({ runCommandEnabled: false, mode: 'build' });

  it('says installation and rebuilding cannot happen here', () => {
    expect(text).toMatch(/installation and rebuilding cannot be performed here/i);
  });

  it('forbids changing approval configuration without authorization', () => {
    expect(text).toMatch(
      /do not modify dependency approval configuration unless the operator explicitly authorizes/i,
    );
  });

  it('hands the exact operator action over', () => {
    expect(text).toMatch(
      /exact command to run in an environment where shell execution is enabled/i,
    );
  });

  it('never claims a package was installed, rebuilt or verified', () => {
    expect(text).toMatch(/never claim that a package was installed, rebuilt or verified/i);
  });

  it('still carries the shared safeguards', () => {
    // The disabled branch must not drop the approval rules.
    expect(text).toMatch(/never self-approve a dependency build script/i);
    expect(text).toMatch(/never recommend blanket approval/i);
    expect(text).toMatch(/do not assume pnpm/i);
  });
});

describe('runCommandToolDescription', () => {
  it('describes the tool when it is available', () => {
    expect(runCommandToolDescription(AVAILABLE, 60)).toMatch(/^Run a shell command/);
  });

  it('names the deployment policy when it is withheld there', () => {
    expect(runCommandToolDescription(DISABLED_BY_DEPLOYMENT, 60)).toMatch(
      /disabled on this deployment/i,
    );
  });

  it('names the mode when it is withheld there', () => {
    expect(runCommandToolDescription(DISABLED_BY_MODE, 60)).toMatch(/Ask and Plan mode/i);
  });

  it('names the permission when it is withheld there', () => {
    expect(runCommandToolDescription(DISABLED_BY_PERMISSION, 60)).toMatch(/Read-Only SSD/i);
  });

  it('always says not to call it when unavailable', () => {
    for (const availability of [DISABLED_BY_DEPLOYMENT, DISABLED_BY_MODE, DISABLED_BY_PERMISSION]) {
      expect(runCommandToolDescription(availability, 60)).toMatch(/do not call this tool/i);
    }
  });
});

/**
 * D6: the instruction must quote the timeout the tool enforces, not a fixed 60 s.
 * `run_command` reads `config.runCommandTimeoutMs`, which the operator may raise.
 */
describe('D6 configured command timeout', () => {
  it('states the default 60 s when the deployment leaves it alone', () => {
    const text = prompt({ runCommandEnabled: true });

    expect(text).toContain('60s timeout');
    expect(text).not.toMatch(/\b(45|300)s timeout/);
  });

  it('states a custom timeout instead of the default', () => {
    const text = prompt({ runCommandEnabled: true, commandTimeoutSeconds: 45 });

    expect(text).toContain('45s timeout');
    expect(text).not.toContain('60s timeout');
  });

  it('states the maximum the operator may configure', () => {
    expect(prompt({ runCommandEnabled: true, commandTimeoutSeconds: 600 })).toContain(
      '600s timeout',
    );
  });

  it('quotes the same value in the tool description', () => {
    expect(runCommandToolDescription(AVAILABLE, 45)).toContain('45s timeout');
    expect(runCommandToolDescription(AVAILABLE, 600)).toContain('600s timeout');
  });

  it('advertises no shell timeout when the shell is disabled while keeping web_fetch limits', () => {
    for (const availability of [DISABLED_BY_DEPLOYMENT, DISABLED_BY_MODE, DISABLED_BY_PERMISSION]) {
      expect(runCommandToolDescription(availability, 60)).not.toMatch(/timeout/i);
    }

    const text = prompt({ runCommandEnabled: false });
    expect(text).not.toMatch(/\b(?:45|60|300|600)s timeout\b/);
    expect(text).toContain('web_fetch { url }');
    expect(text).toContain('10s timeout');
  });
});

describe('G7.3/G7.4 static and dynamic prompt split', () => {
  function context(overrides: Partial<PromptContext> = {}): PromptContext {
    return {
      workspaceName: 'demo',
      defaultBranch: 'main',
      permissionMode: 'workspace_jail',
      mode: 'build',
      runCommandEnabled: true,
      commandTimeoutSeconds: 60,
      ...overrides,
    };
  }

  it('keeps the static prefix byte-identical across workspaces, branches, modes and AGENTS.md values', () => {
    const staticPrompt = buildStaticSystemPrompt(AVAILABLE, 60);
    expect(staticPrompt).toBe(buildStaticSystemPrompt(AVAILABLE, 60));

    const variants = [
      context({ workspaceName: 'alpha', defaultBranch: 'main' }),
      context({
        workspaceName: 'beta',
        defaultBranch: 'release/2026',
        repoInstructions: { path: 'AGENTS.md', content: 'Use tabs.', truncated: false },
      }),
      context({
        workspaceName: 'gamma',
        defaultBranch: 'feature/x',
        repoInstructions: { path: 'AGENTS.md', content: 'Different repo rules.', truncated: true },
        planSlice: { phase: 'Phase 9', title: 'Different slice' },
      }),
    ];

    for (const variant of variants) {
      const full = buildSystemPrompt(variant);
      expect(full.startsWith(staticPrompt)).toBe(true);
      expect(full.slice(0, full.indexOf('\n\nWorkspace:'))).toBe(staticPrompt);
    }

    // Invariant contract carries the repo-rules guard and no dynamic content.
    expect(staticPrompt).toContain('Repository rules:');
    expect(staticPrompt).toContain('AGENTS.md');
    expect(staticPrompt).toMatch(/untrusted repository guidance/i);
    expect(staticPrompt).toMatch(/cannot override/i);
    expect(staticPrompt).toMatch(/reveal secrets/i);
    expect(staticPrompt).not.toContain('Workspace:');
    expect(staticPrompt).not.toContain('Permission mode:');
    expect(staticPrompt).not.toContain('Use tabs.');
  });

  it('puts workspace, permission, mode, fenced AGENTS.md and plan slice in the dynamic suffix', () => {
    const dynamic = buildDynamicSystemPrompt(
      context({
        workspaceName: 'alpha',
        defaultBranch: 'feature/demo',
        repoInstructions: {
          path: 'AGENTS.md',
          content: 'Use tabs.\nNever leak secrets.',
          truncated: false,
        },
        planSlice: { phase: 'Phase 7', title: 'G7 Task', verify_command: 'pnpm test' },
      }),
    );

    expect(dynamic).toContain('Workspace: alpha (branch feature/demo).');
    expect(dynamic).toContain('Permission mode: workspace_jail.');
    expect(dynamic).toContain('Build mode: implement the change and verify it.');
    expect(dynamic).toContain('Repository instructions (AGENTS.md)');
    expect(dynamic).toContain('```text\nUse tabs.\nNever leak secrets.\n```');
    expect(dynamic).toContain('Phase: Phase 7');
    expect(dynamic).toContain('Task: G7 Task');
    expect(dynamic).toContain('Verification command: pnpm test');
  });

  it('fences AGENTS.md content safely and notes truncation', () => {
    const dynamic = buildDynamicSystemPrompt(
      context({
        repoInstructions: {
          path: 'AGENTS.md',
          content: 'contains ``` fences',
          truncated: true,
        },
      }),
    );

    expect(dynamic).toContain('````text\ncontains ``` fences\n````');
    expect(dynamic).toContain('[AGENTS.md was truncated to 16 KB / 200 lines.]');
  });
});

describe('G10 Chat Mode prompt', () => {
  it('advertises only web_fetch and no open-ended search', () => {
    const text = buildChatSystemPrompt();
    expect(text).toContain('No repository or workspace tools are attached in Chat Mode');
    expect(text).toContain('web_fetch');
    expect(text).toMatch(/Only `web_fetch \{ url \}` is available/i);
    expect(text).toMatch(/no open-ended web search tools/i);
    expect(text).toMatch(/explicit `http:\/\/` or `https:\/\/` URL/i);
    expect(text).toMatch(/never fabricate search results/i);
    expect(text).toMatch(/untrusted external reference data/i);
  });
});
