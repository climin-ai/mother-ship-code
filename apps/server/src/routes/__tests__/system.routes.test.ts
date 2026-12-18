import fs from 'node:fs/promises';
import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@mothership/shared';
import { issueSessionToken } from '../../auth/middleware.js';
import { config, SESSION_COOKIE_NAME } from '../../config.js';
import { createSystemRoutes } from '../system.routes.js';

function systemApp(): Hono {
  const app = new Hono();
  app.onError((error, c) => {
    if (error instanceof ApiError) return c.json(error.toBody(), error.status as 400);
    return c.json({ error: { code: 'INTERNAL_ERROR', message: 'Unexpected' } }, 500);
  });
  app.route('/api/v1/system', createSystemRoutes());
  return app;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Security B3 system metrics error sanitization', () => {
  it('does not expose statfs host paths, errno details, tokens or URLs in the 500 response or log', async () => {
    const app = systemApp();
    const token = await issueSessionToken();
    const secretToken = 'ghp_SYNTHETICMETRICSSECRET1234567890';
    const internalUrl = 'http://runner:3001/exec';
    const rawError = new Error(
      `ENOENT: statfs '${config.workspacesDir}' at ${config.dataDir} failed via ${internalUrl} token=${secretToken}`,
    );
    const statfsSpy = vi.spyOn(fs, 'statfs').mockRejectedValueOnce(rawError);
    const logs: string[] = [];
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(' '));
    });

    const response = await app.request('http://mothership.test/api/v1/system', {
      headers: {
        cookie: `${SESSION_COOKIE_NAME}=${token}`,
        host: 'mothership.test',
      },
    });

    expect(statfsSpy).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(500);
    const body = (await response.json()) as {
      error: { code: string; message: string; details?: Record<string, unknown> };
    };
    expect(body.error.code).toBe('INTERNAL_ERROR');
    expect(body.error.message).toBe('Server metrics are unavailable');
    expect(body.error.details).toEqual({ cause: 'statfs_failed' });

    const serialized = JSON.stringify(body);
    for (const sensitive of [
      config.workspacesDir,
      config.dataDir,
      secretToken,
      internalUrl,
      'ENOENT',
      "statfs '",
    ]) {
      expect(serialized).not.toContain(sensitive);
    }

    const logText = logs.join('\n');
    expect(logText).toContain('[system] VPS metrics unavailable');
    expect(logText).not.toContain(config.workspacesDir);
    expect(logText).not.toContain(config.dataDir);
    expect(logText).not.toContain(secretToken);
    expect(logText).not.toContain(internalUrl);
    consoleSpy.mockRestore();
  });
});
