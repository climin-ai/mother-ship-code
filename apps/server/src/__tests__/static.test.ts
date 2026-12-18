import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { config } from '../config.js';
import { extractClientIp } from '../middleware/rate-limit.js';
import { mountSpa } from '../static.js';

let tempRoot = '';
let originalWebDistDir: string | null = null;

beforeAll(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'mothership-static-'));
  const dist = path.join(tempRoot, 'dist');
  await fs.mkdir(path.join(dist, 'assets'), { recursive: true });
  await fs.writeFile(
    path.join(dist, 'index.html'),
    '<!doctype html><html><body>SPA-SHELL-SENTINEL</body></html>',
  );
  await fs.writeFile(path.join(dist, 'assets', 'app.js'), 'console.log("asset-sentinel");\n');
  await fs.writeFile(path.join(tempRoot, 'outside-secret.txt'), 'OUTSIDE-STATIC-SECRET\n');
  originalWebDistDir = config.webDistDir;
  config.webDistDir = dist;
});

afterAll(async () => {
  config.webDistDir = originalWebDistDir;
  await fs.rm(tempRoot, { recursive: true, force: true });
});

function spaApp(): Hono {
  const app = new Hono();
  app.get('/api/v1/health', (c) => c.json({ status: 'ok' }));
  mountSpa(app);
  return app;
}

describe('@hono/node-server v2 static serving compatibility', () => {
  it('serves assets with immutable caching, client routes with the shell, and leaves API routes alone', async () => {
    const app = spaApp();

    const shell = await app.request('http://mothership.test/session/123');
    expect(shell.status).toBe(200);
    expect(await shell.text()).toContain('SPA-SHELL-SENTINEL');
    expect(shell.headers.get('cache-control')).toBe('no-cache');

    const asset = await app.request('http://mothership.test/assets/app.js');
    expect(asset.status).toBe(200);
    expect(await asset.text()).toContain('asset-sentinel');
    expect(asset.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');

    const api = await app.request('http://mothership.test/api/v1/health');
    expect(api.status).toBe(200);
    await expect(api.json()).resolves.toEqual({ status: 'ok' });
  });

  it('does not serve files outside the static root via encoded traversal', async () => {
    const app = spaApp();
    const response = await app.request('http://mothership.test/assets/%2e%2e/outside-secret.txt');
    const body = await response.text();
    expect(body).not.toContain('OUTSIDE-STATIC-SECRET');
    expect(response.status).toBeLessThan(500);
  });

  it('serves through the Node listener and exposes the socket address to rate limiting', async () => {
    const app = new Hono();
    app.get('/', (c) => c.json({ ip: extractClientIp(c) }));

    const started = await new Promise<{ server: ReturnType<typeof serve>; port: number }>(
      (resolve, reject) => {
        const server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, (info) => {
          resolve({ server, port: info.port });
        });
        server.on('error', reject);
      },
    );

    try {
      const response = await fetch(`http://127.0.0.1:${started.port}/`);
      expect(response.status).toBe(200);
      const body = (await response.json()) as { ip: string };
      expect(body.ip).toMatch(/^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/);
    } finally {
      await new Promise<void>((resolve) => started.server.close(() => resolve()));
    }
  });
});
