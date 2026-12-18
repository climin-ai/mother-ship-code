import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { ApiError } from '@mothership/shared';
import { createAuthRoutes } from '../../routes/auth.routes.js';
import {
  createRateLimiter,
  extractClientIp,
  DEFAULT_MAX_RATE_LIMIT_BUCKETS,
} from '../rate-limit.js';

function withErrors(app: Hono): Hono {
  app.onError((error, c) => {
    if (error instanceof ApiError) return c.json(error.toBody(), error.status as 400);
    return c.json({ error: { code: 'INTERNAL_ERROR', message: 'Unexpected' } }, 500);
  });
  return app;
}

function loginApp(): Hono {
  const app = withErrors(new Hono());
  app.route('/api/v1/auth', createAuthRoutes());
  return app;
}

function limitedApp(options: Parameters<typeof createRateLimiter>[0], path = '/limited'): Hono {
  const app = withErrors(new Hono());
  app.get(path, createRateLimiter(options), (c) => c.json({ ok: true }));
  return app;
}

async function loginRequest(app: Hono, xff: string): Promise<Response> {
  return await app.request('http://mothership.test/api/v1/auth/login', {
    method: 'POST',
    headers: {
      host: 'mothership.test',
      'content-type': 'application/json',
      'x-forwarded-for': xff,
    },
    body: JSON.stringify({ password: 'wrong-password' }),
  });
}

describe('Security B3 rate-limit IP extraction', () => {
  it('shares the rightmost proxy hop when the leftmost XFF entry is spoofed', async () => {
    const app = loginApp();
    const rightmost = '198.51.100.10';
    let last: Response | null = null;

    for (let attempt = 1; attempt <= 6; attempt += 1) {
      last = await loginRequest(app, `${attempt}.${attempt}.${attempt}.${attempt}, ${rightmost}`);
      if (attempt <= 5) {
        expect(last.status, `attempt ${attempt}`).toBe(401);
        expect(((await last.json()) as { error: { code: string } }).error.code).toBe(
          'UNAUTHORIZED',
        );
      }
    }

    expect(last?.status).toBe(429);
    expect(((await last!.json()) as { error: { code: string } }).error.code).toBe('RATE_LIMITED');
    const retryAfter = Number(last!.headers.get('retry-after'));
    expect(Number.isInteger(retryAfter)).toBe(true);
    expect(retryAfter).toBeGreaterThan(0);
  });

  it('uses a single XFF value (unit-test/Caddy-overwritten shape) as the client', async () => {
    const app = limitedApp({ windowMs: 60_000, max: 2 });
    const xff = '203.0.113.5';

    expect(
      (await app.request('http://mothership.test/limited', { headers: { 'x-forwarded-for': xff } }))
        .status,
    ).toBe(200);
    expect(
      (await app.request('http://mothership.test/limited', { headers: { 'x-forwarded-for': xff } }))
        .status,
    ).toBe(200);
    expect(
      (await app.request('http://mothership.test/limited', { headers: { 'x-forwarded-for': xff } }))
        .status,
    ).toBe(429);
  });

  it('falls back to X-Real-IP and then local when XFF is absent or empty', async () => {
    const realIpApp = limitedApp({ windowMs: 60_000, max: 1 }, '/real');
    const realIp = '203.0.113.9';
    expect(
      (await realIpApp.request('http://mothership.test/real', { headers: { 'x-real-ip': realIp } }))
        .status,
    ).toBe(200);
    expect(
      (await realIpApp.request('http://mothership.test/real', { headers: { 'x-real-ip': realIp } }))
        .status,
    ).toBe(429);

    const localApp = limitedApp({ windowMs: 60_000, max: 1 }, '/local');
    expect(
      (
        await localApp.request('http://mothership.test/local', {
          headers: { 'x-forwarded-for': ' , ' },
        })
      ).status,
    ).toBe(200);
    expect((await localApp.request('http://mothership.test/local')).status).toBe(429);
  });

  it('ignores empty hops and keeps the rightmost non-empty XFF hop', async () => {
    const app = limitedApp({ windowMs: 60_000, max: 1 }, '/empty-hops');
    expect(
      (
        await app.request('http://mothership.test/empty-hops', {
          headers: { 'x-forwarded-for': '1.1.1.1, 198.51.100.44, , ' },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request('http://mothership.test/empty-hops', {
          headers: { 'x-forwarded-for': '9.9.9.9, 198.51.100.44' },
        })
      ).status,
    ).toBe(429);
  });

  it('bounds bucket memory with oldest-entry eviction', async () => {
    const app = limitedApp({ windowMs: 60_000, max: 1, maxBuckets: 2 }, '/cap');
    const request = (ip: string) =>
      app.request('http://mothership.test/cap', { headers: { 'x-forwarded-for': ip } });

    expect((await request('10.0.0.1')).status).toBe(200);
    expect((await request('10.0.0.1')).status).toBe(429);

    expect((await request('10.0.0.2')).status).toBe(200);
    expect((await request('10.0.0.3')).status).toBe(200); // evicts oldest: 10.0.0.1
    expect((await request('10.0.0.2')).status).toBe(429);

    // The evicted bucket is gone, so a fresh bucket is created for it again.
    expect((await request('10.0.0.1')).status).toBe(200);
  });

  it('exposes a finite default bucket ceiling', () => {
    expect(DEFAULT_MAX_RATE_LIMIT_BUCKETS).toBeGreaterThan(0);
    expect(Number.isFinite(DEFAULT_MAX_RATE_LIMIT_BUCKETS)).toBe(true);
  });

  it('exposes extractClientIp for direct unit assertions', async () => {
    const app = new Hono();
    let captured = '';
    app.get('/', (c) => {
      captured = extractClientIp(c);
      return c.text('ok');
    });

    await app.request('http://mothership.test/', {
      headers: { 'x-forwarded-for': '1.1.1.1, 2.2.2.2' },
    });
    expect(captured).toBe('2.2.2.2');
  });
});
