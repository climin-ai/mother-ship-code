import type { ToolName } from '@mothership/shared';
import { config } from '../../config.js';
import {
  assertNotProtected,
  assertToolAllowed,
  checkCommand as checkCommandCore,
  requiresApproval,
  resolveSandboxPath,
  type CommandCheck,
  type SandboxContext,
} from './sandbox-core.js';

export type { SandboxContext, ToolName } from './sandbox-core.js';
export type { CommandCheck } from './sandbox-core.js';
export {
  allowedRoots,
  assertInsideRoot,
  assertNotProtected,
  assertToolAllowed,
  requiresApproval,
  resolveSandboxPath,
} from './sandbox-core.js';

/**
 * D2.1: deployment policy, checked before permission and before approval.
 *
 * `run_command` is the only capability the deployment can withhold today. It is
 * disabled by default and only enabled in production when the isolated runner
 * is configured; this predicate — not the UI, the prompt or the denylist — is
 * the authoritative gate.
 */
export function deploymentBlockedReason(tool: ToolName): string | null {
  if (tool === 'run_command' && !config.runCommandEnabled) {
    return "Command execution is disabled on this deployment by the server's security policy.";
  }

  return null;
}

/** Server wrapper keeps the configured data/workspaces roots for the denylist. */
export function checkCommand(command: string, ctx?: SandboxContext): CommandCheck {
  return checkCommandCore(command, ctx, {
    dataDir: config.dataDir,
    workspacesDir: config.workspacesDir,
  });
}

export const sandbox = {
  resolveSandboxPath,
  assertNotProtected,
  checkCommand,
  requiresApproval,
  assertToolAllowed,
};
