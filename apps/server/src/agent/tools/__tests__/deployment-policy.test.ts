import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type * as ChildProcess from 'node:child_process';
import type { SandboxContext } from '../sandbox.js';

/**
 * D2.1: when the deployment disables shell execution, `run_command` must be
 * refused before anything is spawned and before any approval could be requested.
 *
 * The launcher is replaced with a spy so the assertion is direct rather than
 * inferred from the absence of a side effect (the side-effect tests still exist
 * alongside this one).
 */
const { spawnMock } = vi.hoisted(() => ({ spawnMock: vi.fn() }));

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof ChildProcess>();
  return { ...actual, spawn: spawnMock };
});

const { config } = await import('../../../config.js');
const { runTool } = await import('../index.js');
const { deploymentBlockedReason, requiresApproval } = await import('../sandbox.js');
const { pendingApprovalCount } = await import('../../approvals.js');

let workspaceRoot: string;

function ctx(overrides: Partial<SandboxContext> = {}): SandboxContext {
  return { workspaceRoot, mode: 'workspace_jail', ...overrides };
}

beforeAll(async () => {
  workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'd21-policy-'));
});

afterAll(async () => {
  await fs.rm(workspaceRoot, { recursive: true, force: true });
});

afterEach(() => {
  spawnMock.mockClear();
});

describe('disabled shell execution', () => {
  it('never invokes the process launcher and returns the existing blocked result', async () => {
    const original = config.runCommandEnabled;
    config.runCommandEnabled = false;

    try {
      const result = await runTool('run_command', ctx(), { command: 'echo hi' });

      expect(result).toEqual({
        ok: false,
        blocked: 'sandbox_violation',
        output: "Command execution is disabled on this deployment by the server's security policy.",
      });

      // The decisive assertion: no process was launched at all.
      expect(spawnMock).not.toHaveBeenCalled();
    } finally {
      config.runCommandEnabled = original;
    }
  });

  it('creates no approval request, because policy is decided before approval', async () => {
    const original = config.runCommandEnabled;
    config.runCommandEnabled = false;

    try {
      const before = pendingApprovalCount();

      // Even a mode that would normally require approval is refused by policy
      // first, so the approval path is never entered.
      expect(requiresApproval(ctx({ mode: 'extended_path' }), 'run_command')).toBe(true);
      expect(deploymentBlockedReason('run_command')).not.toBeNull();

      const result = await runTool('run_command', ctx({ mode: 'extended_path' }), {
        command: 'echo hi',
      });

      expect(result.blocked).toBe('sandbox_violation');
      expect(pendingApprovalCount()).toBe(before);
      expect(spawnMock).not.toHaveBeenCalled();
    } finally {
      config.runCommandEnabled = original;
    }
  });

  it('leaves the other five tools available', async () => {
    const original = config.runCommandEnabled;
    config.runCommandEnabled = false;

    try {
      for (const tool of ['list_files', 'read_file', 'search_code', 'git_diff'] as const) {
        const result = await runTool(tool, ctx(), tool === 'read_file' ? { path: '.' } : {});
        // Refused for its own reasons at most — never by the shell policy.
        expect(result.output).not.toContain('Command execution is disabled');
      }

      expect(spawnMock).not.toHaveBeenCalled();
    } finally {
      config.runCommandEnabled = original;
    }
  });
});

describe('enabled shell execution', () => {
  it('does not apply the policy block', () => {
    const original = config.runCommandEnabled;
    config.runCommandEnabled = true;

    try {
      expect(deploymentBlockedReason('run_command')).toBeNull();
    } finally {
      config.runCommandEnabled = original;
    }
  });
});
