import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { ApiError } from '@mothership/shared';
import { sameOriginGuard } from '../same-origin.js';

function appWithGuard(): Hono {
  const app = new Hono();
  app.onError((error, c) => {
    if (error instanceof ApiError) return c.json(error.toBody(), error.status as 400);
    return c.json({ error: { code: 'INTERNAL_ERROR', message: 'Unexpected' } }, 500);
  });
  app.use('/api/v1/*', sameOriginGuard);
  app.post('/api/v1/action', (c) => c.json({ ok: true }));
  app.get('/api/v1/action', (c) => c.json({ ok: true }));
  return app;
}

describe('Security B3 same-origin sanitization', () => {
  it('rejects cross-origin state changes without echoing untrusted Origin/Host values', async () => {
    const app = appWithGuard();
    const origin = 'https://evil.example/?token=SYNTHETIC-SECRET-VALUE';
    const host = 'attacker-controlled-host.example';
    const response = await app.request('http://mothership.test/api/v1/action', {
      method: 'POST',
      headers: { origin, host },
    });

    expect(response.status).toBe(403);
    const body = (await response.json()) as {
      error: { code: string; message: string; details?: Record<string, unknown> };
    };
    expect(body.error.code).toBe('SANDBOX_VIOLATION');
    expect(body.error.message).toBe('Cross-origin request rejected');
    expect(body.error.details).toEqual({ reason: 'origin_host_mismatch' });
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain('evil.example');
    expect(serialized).not.toContain('SYNTHETIC-SECRET-VALUE');
    expect(serialized).not.toContain(host);
  });

  it('rejects an invalid Origin without echoing its raw value', async () => {
    const app = appWithGuard();
    const origin = 'not a url SYNTHETIC-ORIGIN-SECRET';
    const response = await app.request('http://mothership.test/api/v1/action', {
      method: 'POST',
      headers: { origin, host: 'mothership.test' },
    });

    expect(response.status).toBe(403);
    const body = (await response.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe('SANDBOX_VIOLATION');
    expect(body.error.message).toBe('Invalid Origin header');
    expect(JSON.stringify(body)).not.toContain('SYNTHETIC-ORIGIN-SECRET');
  });

  it('preserves matching-origin, missing-origin and safe-method behavior', async () => {
    const app = appWithGuard();
    const same = await app.request('http://mothership.test/api/v1/action', {
      method: 'POST',
      headers: { origin: 'http://mothership.test', host: 'mothership.test' },
    });
    expect(same.status).toBe(200);

    const noOrigin = await app.request('http://mothership.test/api/v1/action', {
      method: 'POST',
      headers: { host: 'mothership.test' },
    });
    expect(noOrigin.status).toBe(200);

    const safeMethod = await app.request('http://mothership.test/api/v1/action', {
      method: 'GET',
      headers: { origin: 'http://evil.example', host: 'mothership.test' },
    });
    expect(safeMethod.status).toBe(200);
  });
});
