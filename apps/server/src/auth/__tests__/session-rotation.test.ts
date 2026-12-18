import { Buffer } from 'node:buffer';
import { Hono } from 'hono';
import { SignJWT, jwtVerify } from 'jose';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@mothership/shared';
import { config, SESSION_COOKIE_NAME } from '../../config.js';
import { issueSessionToken, isSessionTokenValid, requireAdmin } from '../middleware.js';
import { createAuthRoutes } from '../../routes/auth.routes.js';

const NOW = new Date('2026-12-18T12:00:00.000Z');
const NOW_SECONDS = Math.floor(NOW.getTime() / 1000);
const SECRET_KEY = new Uint8Array(Buffer.from(config.jwtSecretHex, 'hex'));

function appWithAuth(): Hono {
  const app = new Hono();
  app.onError((error, c) => {
    if (error instanceof ApiError) return c.json(error.toBody(), error.status as 400);
    return c.json({ error: { code: 'INTERNAL_ERROR', message: 'Unexpected' } }, 500);
  });
  app.route('/api/v1/auth', createAuthRoutes());
  return app;
}

async function signedToken(
  options: {
    sub?: string;
    role?: string;
    expOffsetSeconds?: number;
    includeExp?: boolean;
  } = {},
): Promise<string> {
  const jwt = new SignJWT({ role: options.role ?? 'admin' })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(options.sub ?? 'admin')
    .setIssuedAt(NOW_SECONDS);

  if (options.includeExp !== false) {
    jwt.setExpirationTime(NOW_SECONDS + (options.expOffsetSeconds ?? 24 * 3600));
  }

  return jwt.sign(SECRET_KEY);
}

function authHeaders(token?: string): Headers {
  const headers = new Headers({ host: 'mothership.test' });
  if (token) headers.set('cookie', `${SESSION_COOKIE_NAME}=${token}`);
  return headers;
}

function cookieToken(response: Response): string | null {
  const setCookie = response.headers.get('set-cookie');
  if (!setCookie) return null;
  const match = /mothership_session=([^;]+)/.exec(setCookie);
  return match?.[1] ?? null;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Security B3 sliding session rotation', () => {
  it('rotates a valid admin token with less than 6h remaining on /auth/me', async () => {
    const app = appWithAuth();
    const oldToken = await signedToken({ expOffsetSeconds: 5 * 60 * 60 });
    const response = await app.request('http://mothership.test/api/v1/auth/me', {
      headers: authHeaders(oldToken),
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      authenticated: true,
      role: 'admin',
    });

    const setCookie = response.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('Secure');
    expect(setCookie).toContain('SameSite=Strict');
    expect(setCookie).toContain('Path=/');
    expect(setCookie).toContain('Max-Age=86400');

    const rotated = cookieToken(response);
    expect(rotated).toBeTruthy();
    expect(rotated).not.toBe(oldToken);
    await expect(isSessionTokenValid(rotated!)).resolves.toBe(true);

    const verified = await jwtVerify(rotated!, SECRET_KEY, { algorithms: ['HS256'] });
    expect(verified.payload.sub).toBe('admin');
    expect(verified.payload.role).toBe('admin');
    expect(verified.payload.exp).toBe(NOW_SECONDS + 24 * 60 * 60);
  });

  it('does not rotate at exactly 6h remaining or above', async () => {
    const app = appWithAuth();

    for (const offset of [6 * 60 * 60, 7 * 60 * 60]) {
      const token = await signedToken({ expOffsetSeconds: offset });
      const response = await app.request('http://mothership.test/api/v1/auth/me', {
        headers: authHeaders(token),
      });
      expect(response.status, `offset ${offset}`).toBe(200);
      expect(response.headers.get('set-cookie'), `offset ${offset}`).toBeNull();
    }
  });

  it('rotates on any active protected API call through requireAdmin', async () => {
    const app = new Hono();
    app.onError((error, c) =>
      error instanceof ApiError
        ? c.json(error.toBody(), error.status as 400)
        : c.text('error', 500),
    );
    app.get('/api/v1/active', requireAdmin, (c) => c.json({ ok: true }));

    const token = await signedToken({ expOffsetSeconds: 60 * 60 });
    const response = await app.request('http://mothership.test/api/v1/active', {
      headers: authHeaders(token),
    });
    expect(response.status).toBe(200);
    expect(cookieToken(response)).toBeTruthy();
  });

  it('rejects expired, tampered, wrong-role, no-exp and missing tokens without setting a cookie', async () => {
    const app = appWithAuth();
    const expired = await signedToken({ expOffsetSeconds: -10 });
    const valid = await signedToken({ expOffsetSeconds: 12 * 60 * 60 });
    const last = valid.at(-1) === 'a' ? 'b' : 'a';
    const tampered = `${valid.slice(0, -1)}${last}`;
    const wrongRole = await signedToken({ role: 'user', expOffsetSeconds: 60 * 60 });
    const wrongSub = await signedToken({ sub: 'someone-else', expOffsetSeconds: 60 * 60 });
    const noExp = await signedToken({ includeExp: false });

    for (const [label, token] of [
      ['expired', expired],
      ['tampered', tampered],
      ['wrong role', wrongRole],
      ['wrong subject', wrongSub],
      ['missing exp', noExp],
      ['missing cookie', undefined],
    ] as const) {
      const response = await app.request('http://mothership.test/api/v1/auth/me', {
        headers: authHeaders(token),
      });
      expect(response.status, label).toBe(401);
      expect(((await response.json()) as { error: { code: string } }).error.code, label).toBe(
        'UNAUTHORIZED',
      );
      expect(response.headers.get('set-cookie'), label).toBeNull();
    }
  });

  it('awaits cookie issuance on login with the strict cookie flags and rejects bad passwords', async () => {
    const app = appWithAuth();
    const login = await app.request('http://mothership.test/api/v1/auth/login', {
      method: 'POST',
      headers: { host: 'mothership.test', 'content-type': 'application/json' },
      body: JSON.stringify({ password: config.adminPassword }),
    });
    expect(login.status).toBe(200);
    const setCookie = login.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('Secure');
    expect(setCookie).toContain('SameSite=Strict');
    expect(setCookie).toContain('Path=/');
    expect(cookieToken(login)).toBeTruthy();

    const bad = await app.request('http://mothership.test/api/v1/auth/login', {
      method: 'POST',
      headers: { host: 'mothership.test', 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'not-the-password' }),
    });
    expect(bad.status).toBe(401);
    expect(bad.headers.get('set-cookie')).toBeNull();
  });

  it('clears the cookie on logout even when the token is near expiry (no rotation)', async () => {
    const app = appWithAuth();
    const token = await signedToken({ expOffsetSeconds: 60 * 60 });
    const response = await app.request('http://mothership.test/api/v1/auth/logout', {
      method: 'POST',
      headers: authHeaders(token),
    });
    expect(response.status).toBe(200);
    const setCookie = response.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain('mothership_session=;');
    expect(setCookie).toContain('Max-Age=0');
    expect(setCookie).not.toMatch(/mothership_session=[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\./);
  });

  it('issueSessionToken produces a token accepted by isSessionTokenValid', async () => {
    const token = await issueSessionToken();
    await expect(isSessionTokenValid(token)).resolves.toBe(true);
  });
});
