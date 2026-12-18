import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { config } from '../../../config.js';
import { executeRunCommand } from '../run-command.js';
import type { SandboxContext } from '../sandbox.js';

let tempRoot = '';
let originalWorkspacesDir = '';

function ctx(): SandboxContext {
  return {
    workspaceRoot: path.join(config.workspacesDir, 'alpha'),
    workspaceSlug: 'alpha',
    mode: 'workspace_jail',
  };
}

beforeAll(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'mothership-error-sanitization-'));
  originalWorkspacesDir = config.workspacesDir;
  config.workspacesDir = path.join(tempRoot, 'workspaces');
  await fs.mkdir(path.join(config.workspacesDir, 'alpha'), { recursive: true });
});

afterAll(async () => {
  config.workspacesDir = originalWorkspacesDir;
  await fs.rm(tempRoot, { recursive: true, force: true });
});

describe('Security B3 runner error sanitization', () => {
  it('returns a fixed runner failure without leaking URL, secret, host path or errno', async () => {
    const originalUrl = config.runnerUrl;
    const originalSecret = config.runnerSharedSecret;
    const secret = 'synthetic-runner-shared-secret-0123456789abcdef';
    const secretToken = 'ghp_SYNTHETICRUNNERSECRET1234567890';
    const internalUrl = 'http://runner:3001/exec';
    config.runnerUrl = internalUrl;
    config.runnerSharedSecret = secret;

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error(
          `connect ECONNREFUSED ${internalUrl} token=${secret} shared=${secret} ghp=${secretToken} path=${config.workspacesDir} data=${config.dataDir}`,
        );
      }),
    );
    const logs: string[] = [];
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(' '));
    });

    try {
      const result = await executeRunCommand(ctx(), { command: 'echo hi' });
      expect(result).toEqual({ ok: false, output: 'Runner request failed' });
      for (const sensitive of [
        internalUrl,
        secret,
        secretToken,
        config.workspacesDir,
        config.dataDir,
        'ECONNREFUSED',
      ]) {
        expect(result.output).not.toContain(sensitive);
      }

      const logText = logs.join('\n');
      expect(logText).toContain('[runner] request failed');
      for (const sensitive of [
        internalUrl,
        secret,
        secretToken,
        config.workspacesDir,
        config.dataDir,
      ]) {
        expect(logText).not.toContain(sensitive);
      }
    } finally {
      config.runnerUrl = originalUrl;
      config.runnerSharedSecret = originalSecret;
      vi.unstubAllGlobals();
      consoleSpy.mockRestore();
    }
  });
});
