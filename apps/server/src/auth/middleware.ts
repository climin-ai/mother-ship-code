import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import type { Context, MiddlewareHandler } from 'hono';
import { SignJWT, jwtVerify } from 'jose';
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

export async function issueSessionToken(): Promise<string> {
  return new SignJWT({ role: 'admin' })
    .setProtectedHeader({ alg: ALGORITHM })
    .setSubject('admin')
    .setIssuedAt()
    .setExpirationTime(`${TOKEN_TTL_SECONDS}s`)
    .sign(signingKey);
}

export async function isSessionTokenValid(token: string): Promise<boolean> {
  try {
    const { payload } = await jwtVerify(token, signingKey, { algorithms: [ALGORITHM] });
    return payload.sub === 'admin' && payload.role === 'admin';
  } catch {
    return false;
  }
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

/**
 * Gate for every route except `POST /auth/login` and `GET /health`.
 * Missing, malformed or expired cookies all collapse to `401 UNAUTHORIZED` so
 * the SPA can redirect to /login without leaking why the token failed.
 */
export const requireAdmin: MiddlewareHandler = async (c, next) => {
  const token = getCookie(c, SESSION_COOKIE_NAME);

  if (!token || !(await isSessionTokenValid(token))) {
    throw new ApiError('UNAUTHORIZED', 'Authentication required');
  }

  await next();
};
