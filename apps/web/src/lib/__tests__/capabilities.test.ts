import { describe, expect, it } from 'vitest';
import { shellIndicator } from '../capabilities';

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
