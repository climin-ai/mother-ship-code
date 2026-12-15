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
