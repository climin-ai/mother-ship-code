import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import type { Context, MiddlewareHandler } from 'hono';
import { SignJWT, jwtVerify, type JWTPayload } from 'jose';
import { ApiError } from '@mothership/shared';
import { config, SESSION_COOKIE_NAME } from '../config.js';

/**
 * HTTP-only JWT session cookie (docs/AUTH_SECURITY.md §2).
 *
 * HS256 with an independent 32-byte secret. The token never reaches JavaScript:
 * `HttpOnly` blocks document.cookie, `SameSite=Strict` blocks cross-site sends,
 * and `Secure` keeps it off plain HTTP.
 */
const signingKey = new Uint8Array(Buffer.from(config.jwtSecretHex, 'hex'));

if (signingKey.length !== 32) {
  throw new Error('MOTHERSHIP_JWT_SECRET must decode to exactly 32 bytes');
}

const TOKEN_TTL_SECONDS = 24 * 60 * 60;
const ALGORITHM = 'HS256';

/** Sliding rotation: refresh a valid admin token when less than 6h remain. */
export const SESSION_ROTATION_THRESHOLD_SECONDS = 6 * 60 * 60;

export async function issueSessionToken(): Promise<string> {
  return new SignJWT({ role: 'admin' })
    .setProtectedHeader({ alg: ALGORITHM })
    .setSubject('admin')
    .setIssuedAt()
    .setExpirationTime(`${TOKEN_TTL_SECONDS}s`)
    .sign(signingKey);
}

async function verifySessionToken(token: string): Promise<JWTPayload | null> {
  try {
    const { payload } = await jwtVerify(token, signingKey, { algorithms: [ALGORITHM] });
    if (payload.sub !== 'admin' || payload.role !== 'admin') return null;
    if (typeof payload.exp !== 'number') return null;
    return payload;
  } catch {
    return null;
  }
}

export async function isSessionTokenValid(token: string): Promise<boolean> {
  return (await verifySessionToken(token)) !== null;
}

export async function setSessionCookie(c: Context, token: string): Promise<void> {
  setCookie(c, SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    secure: true,
    sameSite: 'Strict',
    path: '/',
    maxAge: TOKEN_TTL_SECONDS,
  });
}

export function clearSessionCookie(c: Context): void {
  deleteCookie(c, SESSION_COOKIE_NAME, {
    path: '/',
    secure: true,
    sameSite: 'Strict',
  });
}

function isLogoutRequest(c: Context): boolean {
  return c.req.method === 'POST' && c.req.path.endsWith('/auth/logout');
}

/**
 * Gate for every route except `POST /auth/login` and `GET /health`.
 * Missing, malformed, expired, wrong-role or otherwise invalid cookies all
 * collapse to `401 UNAUTHORIZED` so the SPA can redirect to /login without
 * leaking why the token failed. Valid admin tokens with less than 6h remaining
 * receive a fresh 24h cookie (docs/AUTH_SECURITY.md §2 sliding rotation).
 */
export const requireAdmin: MiddlewareHandler = async (c, next) => {
  const token = getCookie(c, SESSION_COOKIE_NAME);
  const payload = token ? await verifySessionToken(token) : null;

  if (!token || !payload) {
    throw new ApiError('UNAUTHORIZED', 'Authentication required');
  }

  const nowSeconds = Math.floor(Date.now() / 1000);
  if (
    !isLogoutRequest(c) &&
    typeof payload.exp === 'number' &&
    payload.exp - nowSeconds < SESSION_ROTATION_THRESHOLD_SECONDS
  ) {
    const rotated = await issueSessionToken();
    await setSessionCookie(c, rotated);
  }

  await next();
};
