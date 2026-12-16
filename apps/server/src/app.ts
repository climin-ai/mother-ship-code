import { Hono } from 'hono';
import { ApiError } from '@mothership/shared';
import { config } from './config.js';
import { redactForLog } from './lib/redact.js';
import { defaultRateLimit } from './middleware/rate-limit.js';
import { sameOriginGuard } from './middleware/same-origin.js';
import { createAuthRoutes } from './routes/auth.routes.js';
import { createApprovalRoutes, createChatRoutes } from './routes/chat.routes.js';
import { createAttachmentRoutes } from './routes/attachments.routes.js';
import { createProviderRoutes, type ProviderRouteOptions } from './routes/providers.routes.js';
import { createSessionRoutes, type SessionRouteOptions } from './routes/sessions.routes.js';
import { createSystemRoutes } from './routes/system.routes.js';
import { createWorkspaceRoutes } from './routes/workspaces.routes.js';
import { mountSpa } from './static.js';

/**
 * The Hono application, separated from the listener so tests can exercise it
 * without binding a port.
 *
 * Every error leaves through `onError` in the standardized envelope from
 * docs/API.md §1.3.
 */
export type AppOptions = SessionRouteOptions & ProviderRouteOptions;

export function createApp(options: AppOptions = {}): Hono {
  const app = new Hono();

  // Hardening headers (docs/AUTH_SECURITY.md §4). Fonts and assets are
  // same-origin, so no external hosts are ever allowlisted.
  app.use('*', async (c, next) => {
    await next();
    // F2: a route may set a stricter policy than the application default — the
    // attachment `/raw` endpoint serves untrusted bytes under
    // `default-src 'none'; sandbox`. Only fill in the default when the route has
    // not already decided.
    if (!c.res.headers.has('Content-Security-Policy')) {
      c.header(
        'Content-Security-Policy',
        "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
      );
    }
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('X-Frame-Options', 'DENY');
    c.header('Referrer-Policy', 'no-referrer');
  });

  app.use('/api/v1/*', sameOriginGuard);
  app.use('/api/v1/*', defaultRateLimit);

  app.onError((error, c) => {
    if (error instanceof ApiError) {
      return c.json(error.toBody(), error.status as 400);
    }

    // F7: never log attachment contents, image payloads or absolute paths.
    console.error('[unhandled]', redactForLog(error));
    return c.json(
      {
        error: {
          code: 'INTERNAL_ERROR',
          message: config.isProduction ? 'Unexpected server error' : error.message,
        },
      },
      500,
    );
  });

  app.notFound((c) => c.json({ error: { code: 'NOT_FOUND', message: 'Route not found' } }, 404));

  // Public liveness — no SQLite query, no host metadata (docs/API.md §3.7).
  app.get('/api/v1/health', (c) => c.json({ status: 'ok' }));

  app.route('/api/v1/auth', createAuthRoutes());
  app.route('/api/v1/system', createSystemRoutes());
  app.route('/api/v1/workspaces', createWorkspaceRoutes());
  app.route('/api/v1/providers', createProviderRoutes(options));
  app.route('/api/v1/sessions', createSessionRoutes(options));
  app.route('/api/v1/chat', createChatRoutes());
  app.route('/api/v1/runs', createApprovalRoutes());
  app.route('/api/v1', createAttachmentRoutes());

  // Mounted last so the JSON API always wins; it skips /api/* itself.
  mountSpa(app);

  return app;
}
