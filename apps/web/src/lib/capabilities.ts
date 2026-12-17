/**
 * D2.1: what the deployment actually allows, shown honestly.
 *
 * The flag comes from the authenticated system endpoint. It is a display of
 * server policy — never a control, and never a way to change it.
 */
export interface ShellIndicator {
  label: string;
  title: string;
}

export type ShellCapability = 'enabled' | 'disabled' | 'unknown';

export type ShellBlockReason = 'deployment' | 'unknown' | 'permission' | 'mode' | null;

export interface ShellState {
  capability: ShellCapability;
  available: boolean;
  reason: ShellBlockReason;
  label: string;
  title: string;
  /** Short hint for the composer helper strip. */
  hint: string;
}

export function shellCapability(
  system: { run_command_enabled?: boolean } | null | undefined,
): ShellCapability {
  if (!system || typeof system.run_command_enabled !== 'boolean') return 'unknown';
  return system.run_command_enabled ? 'enabled' : 'disabled';
}

/** Effective shell state from an explicit capability (deployment + session). */
export function shellStateFromCapability(
  capability: ShellCapability,
  mode: string | null | undefined,
  permissionMode: string | null | undefined,
): ShellState {
  if (capability === 'disabled') {
    return {
      capability,
      available: false,
      reason: 'deployment',
      label: 'Shell disabled',
      title:
        'This deployment disables agent command execution by security policy. File tools, diff review and pull requests still work.',
      hint: 'shell (disabled)',
    };
  }

  if (capability === 'unknown') {
    return {
      capability,
      available: false,
      reason: 'unknown',
      label: 'Shell unavailable',
      title:
        'Shell availability could not be read from the server. Shell commands are blocked until it is confirmed.',
      hint: 'shell (unavailable)',
    };
  }

  if (permissionMode === 'read_only') {
    return {
      capability,
      available: false,
      reason: 'permission',
      label: 'Shell read-only',
      title: 'Shell tools are blocked by the read-only permission.',
      hint: 'shell (read-only)',
    };
  }

  if (mode === 'plan') {
    return {
      capability,
      available: false,
      reason: 'mode',
      label: 'Shell off in Plan',
      title: 'Plan mode is read-only; shell tools are blocked.',
      hint: 'shell (blocked in Plan)',
    };
  }

  if (mode === 'ask') {
    return {
      capability,
      available: false,
      reason: 'mode',
      label: 'Shell off in Ask',
      title: 'Ask mode is read-only; shell tools are blocked.',
      hint: 'shell (blocked in Ask)',
    };
  }

  return {
    capability,
    available: true,
    reason: null,
    label: 'Shell enabled',
    title: 'Shell execution is available in this session.',
    hint: 'shell',
  };
}

/** Effective shell state from the system info object. */
export function shellState(
  system: { run_command_enabled?: boolean } | null | undefined,
  mode: string | null | undefined,
  permissionMode: string | null | undefined,
): ShellState {
  return shellStateFromCapability(shellCapability(system), mode, permissionMode);
}

/**
 * Whether shell execution is actually usable for this session: deployment
 * policy must be enabled, and Ask/Plan/read-only modes still block shell tools.
 */
export function shellAvailableForSession(
  system: { run_command_enabled?: boolean } | null | undefined,
  mode: string | null | undefined,
  permissionMode: string | null | undefined,
): boolean {
  return shellState(system, mode, permissionMode).available;
}

export function shellIndicator(
  system: { run_command_enabled: boolean } | null | undefined,
): ShellIndicator | null {
  if (!system || system.run_command_enabled) return null;

  return {
    label: 'Shell disabled',
    title:
      'This deployment disables agent command execution by security policy. File tools, diff review and pull requests still work.',
  };
}

export function shellPolicyLabel(
  system: { run_command_enabled?: boolean } | null | undefined,
): string {
  const capability = shellCapability(system);
  if (capability === 'unknown') return 'Shell unavailable';
  return capability === 'enabled' ? 'Shell enabled' : 'Shell disabled';
}

/**
 * Deployment-level shell policy helper for Settings. This describes the
 * deployment capability only; effective session restrictions (Ask/Plan/
 * Read-Only SSD) are applied separately by shellState().
 */
export function shellPolicyHelper(
  system: { run_command_enabled?: boolean } | null | undefined,
): string {
  const capability = shellCapability(system);
  if (capability === 'enabled') {
    return 'Commands run in the isolated runner, subject to session permissions.';
  }
  if (capability === 'disabled') {
    return 'Command execution is disabled by deployment policy.';
  }
  return 'Shell availability could not be confirmed.';
}
