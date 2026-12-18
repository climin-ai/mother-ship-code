import { Hono } from 'hono';
import { ApiError, formatZodIssuePath, loginSchema } from '@mothership/shared';
import { verifyAdminPassword } from '../auth/crypto.js';
import {
  clearSessionCookie,
  issueSessionToken,
  requireAdmin,
  setSessionCookie,
} from '../auth/middleware.js';
import { config } from '../config.js';
import { loginRateLimit } from '../middleware/rate-limit.js';

/**
 * Auth resource (docs/API.md §3.1).
 *
 * Stateless by design: the admin password lives in the environment and the
 * session lives in a signed cookie, so there is no `users` table.
 */
export function createAuthRoutes(): Hono {
  const auth = new Hono();

  auth.post('/login', loginRateLimit, async (c) => {
    const raw = await c.req.json().catch(() => null);
    const parsed = loginSchema.safeParse(raw);

    if (!parsed.success) {
      throw new ApiError('VALIDATION_ERROR', 'A password is required', {
        issues: parsed.error.issues.map((issue) => ({
          path: formatZodIssuePath(issue.path),
          message: issue.message,
        })),
      });
    }

    if (!verifyAdminPassword(parsed.data.password)) {
      throw new ApiError('UNAUTHORIZED', 'Invalid password');
    }

    const token = await issueSessionToken();
    await setSessionCookie(c, token);

    return c.json({ authenticated: true, role: 'admin' as const });
  });

  auth.post('/logout', requireAdmin, (c) => {
    clearSessionCookie(c);
    return c.json({ authenticated: false as const });
  });

  auth.get('/me', requireAdmin, (c) =>
    c.json({ authenticated: true as const, role: 'admin' as const, domain: config.domain }),
  );

  return auth;
}
