import type { MiddlewareHandler } from 'hono';
import { ApiError } from '@mothership/shared';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * CSRF defence for state-mutating requests (docs/AUTH_SECURITY.md §4).
 *
 * `SameSite=Strict` already stops the browser from attaching the session cookie
 * to cross-site requests. This adds a second, independent check: when an
 * `Origin` header is present it must match the `Host` we were reached on.
 *
 * Browsers always send `Origin` on cross-origin form and fetch submissions, so
 * a forged request is rejected even if a cookie policy is ever weakened.
 * Non-browser clients (curl, health probes) send no `Origin` and pass through.
 */
export const sameOriginGuard: MiddlewareHandler = async (c, next) => {
  if (SAFE_METHODS.has(c.req.method)) {
    await next();
    return;
  }

  const origin = c.req.header('origin');
  if (!origin) {
    await next();
    return;
  }

  let originHost: string;
  try {
    originHost = new URL(origin).host;
  } catch {
    throw new ApiError('SANDBOX_VIOLATION', 'Invalid Origin header');
  }

  const host = c.req.header('host');

  if (!host || originHost !== host) {
    // Never echo untrusted Origin/Host header values back in the response.
    throw new ApiError('SANDBOX_VIOLATION', 'Cross-origin request rejected', {
      reason: 'origin_host_mismatch',
    });
  }

  await next();
};
