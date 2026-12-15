import { describe, expect, it } from 'vitest';
import type { PermissionMode, SessionMode } from '@mothership/shared';
import { buildSystemPrompt, runCommandToolDescription } from '../prompts.js';

/**
 * D2.1: the generated prompt must never advertise a capability the deployment
 * withholds. These assertions read the complete prompt, so a stray sentence that
 * promises shell access fails the test even when the tool list is correct.
 */
const MODES: SessionMode[] = ['build', 'next', 'ask', 'plan'];
const PERMISSIONS: PermissionMode[] = ['workspace_jail', 'read_only'];

function prompt(options: {
  runCommandEnabled: boolean;
  mode?: SessionMode;
  permissionMode?: PermissionMode;
}): string {
  return buildSystemPrompt({
    workspaceName: 'demo',
    defaultBranch: 'main',
    permissionMode: options.permissionMode ?? 'workspace_jail',
    mode: options.mode,
    runCommandEnabled: options.runCommandEnabled,
  });
}

const CASES: Array<[SessionMode, PermissionMode]> = MODES.flatMap((mode) =>
  PERMISSIONS.map((permissionMode) => [mode, permissionMode] as [SessionMode, PermissionMode]),
);

describe('system prompt with shell disabled', () => {
  it.each(CASES)('is consistent for %s mode and %s permission', (mode, permissionMode) => {
    const text = prompt({ runCommandEnabled: false, mode, permissionMode });

    // Correct guidance is present.
    expect(text).toContain('UNAVAILABLE');
    expect(text).toContain('Shell execution is disabled');
    expect(text).toMatch(/name the exact check that remains outstanding/i);

    // No contradictory statements anywhere in the prompt.
    expect(text).not.toContain('run shell commands inside it');
    expect(text).not.toContain("run the project's own checks");
    expect(text).not.toContain('The shell can still read a .env');

    // The six-tool contract is preserved.
    expect(text).toContain('You have six tools and no others');
  });

  it('keeps read_only guidance identical in both configurations', () => {
    const disabled = prompt({ runCommandEnabled: false, permissionMode: 'read_only' });
    const enabled = prompt({ runCommandEnabled: true, permissionMode: 'read_only' });

    expect(disabled).toContain('write_file and run_command will be refused');
    expect(enabled).toContain('write_file and run_command will be refused');
  });

  it('still injects the plan slice for /next', () => {
    const text = buildSystemPrompt({
      workspaceName: 'demo',
      defaultBranch: 'main',
      permissionMode: 'workspace_jail',
      mode: 'next',
      runCommandEnabled: false,
      planSlice: { phase: 'Phase D', title: 'D2.1 Enforce restrictions' },
    });

    expect(text).toContain('D2.1 Enforce restrictions');
    expect(text).toContain('Implement only this slice');
  });
});

describe('system prompt with shell enabled', () => {
  it.each(MODES)('advertises shell execution in %s mode', (mode) => {
    const text = prompt({ runCommandEnabled: true, mode });

    expect(text).toContain('run shell commands inside it');
    expect(text).toContain("run the project's own checks");
    expect(text).toContain('The shell can still read a .env');
    expect(text).not.toContain('UNAVAILABLE');
  });
});

describe('runCommandToolDescription', () => {
  it('describes the tool when the deployment allows it', () => {
    expect(runCommandToolDescription(true)).toMatch(/^Run a shell command/);
  });

  it('marks it unavailable when the deployment disables it', () => {
    expect(runCommandToolDescription(false)).toMatch(/^Unavailable on this deployment/);
  });
});
