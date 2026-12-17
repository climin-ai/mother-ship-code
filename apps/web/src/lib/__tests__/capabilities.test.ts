import { describe, expect, it } from 'vitest';
import { shellIndicator, shellPolicyHelper, shellPolicyLabel, shellState } from '../capabilities';

/**
 * D2.1: the capability display must never claim shell execution is available
 * when the deployment has disabled it, and must stay quiet when it is enabled.
 */
describe('shellIndicator', () => {
  it('reports a disabled shell', () => {
    const indicator = shellIndicator({ run_command_enabled: false });

    expect(indicator?.label).toBe('Shell disabled');
    expect(indicator?.title).toMatch(/disables agent command execution/i);
  });

  it('stays quiet when the shell is enabled', () => {
    expect(shellIndicator({ run_command_enabled: true })).toBeNull();
  });

  it('stays quiet before the capability is known', () => {
    expect(shellIndicator(null)).toBeNull();
    expect(shellIndicator(undefined)).toBeNull();
  });
});

describe('shellPolicy copy truth table', () => {
  it('describes enabled policy truthfully without promising session availability', () => {
    const enabled = { run_command_enabled: true };
    expect(shellPolicyLabel(enabled)).toBe('Shell enabled');
    expect(shellPolicyHelper(enabled)).toBe(
      'Commands run in the isolated runner, subject to session permissions.',
    );
    expect(shellState(enabled, 'build', 'workspace_jail').available).toBe(true);
  });

  it('describes disabled policy truthfully', () => {
    const disabled = { run_command_enabled: false };
    expect(shellPolicyLabel(disabled)).toBe('Shell disabled');
    expect(shellPolicyHelper(disabled)).toBe('Command execution is disabled by deployment policy.');
    expect(shellState(disabled, 'build', 'workspace_jail')).toMatchObject({
      available: false,
      reason: 'deployment',
    });
  });

  it('fails closed for missing or malformed capability data', () => {
    const malformed = { run_command_enabled: 'yes' } as unknown as {
      run_command_enabled: boolean;
    };
    for (const system of [null, undefined, {}, malformed]) {
      expect(shellPolicyLabel(system)).toBe('Shell unavailable');
      expect(shellPolicyHelper(system)).toBe('Shell availability could not be confirmed.');
      expect(shellState(system, 'build', 'workspace_jail')).toMatchObject({
        capability: 'unknown',
        available: false,
        reason: 'unknown',
      });
    }
  });

  it('keeps deployment capability separate from effective session restrictions', () => {
    const enabled = { run_command_enabled: true };
    expect(shellState(enabled, 'plan', 'workspace_jail')).toMatchObject({
      available: false,
      reason: 'mode',
      label: 'Shell off in Plan',
    });
    expect(shellState(enabled, 'ask', 'workspace_jail')).toMatchObject({
      available: false,
      reason: 'mode',
      label: 'Shell off in Ask',
    });
    expect(shellState(enabled, 'build', 'read_only')).toMatchObject({
      available: false,
      reason: 'permission',
      label: 'Shell read-only',
    });
    expect(shellState({ run_command_enabled: false }, 'build', 'workspace_jail')).toMatchObject({
      available: false,
      reason: 'deployment',
    });
  });
});
