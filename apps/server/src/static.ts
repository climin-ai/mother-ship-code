import fs from 'node:fs';
import path from 'node:path';
import { serveStatic } from '@hono/node-server/serve-static';
import type { Context, Hono, Next } from 'hono';
import { config } from './config.js';

/**
 * Single-origin SPA serving (ARCHITECTURE.md §2, §6).
 *
 * In production Hono serves the compiled Vite bundle from `WEB_DIST_DIR`, so the
 * browser only ever talks to one origin behind Caddy: no CORS, no second server,
 * and the `default-src 'self'` CSP keeps working.
 *
 * Ordering matters. `/api/*` is never intercepted — the static layer skips it
 * explicitly, so an unknown API route still returns the standardized JSON 404
 * rather than the SPA shell.
 *
 * `serveStatic` *returns* its Response instead of mutating the context, so every
 * branch returns it. Awaiting without returning leaves the context unfinalised
 * and Hono answers 500.
 */
export function mountSpa(app: Hono): void {
  const root = config.webDistDir;

  if (!root) return;

  if (!fs.existsSync(path.join(root, 'index.html'))) {
    console.warn(`  WEB_DIST_DIR has no index.html (${root}) — SPA serving disabled`);
    return;
  }

  const serveAsset = serveStatic({ root });
  const serveFile = serveStatic({ root });
  const serveIndex = serveStatic({ path: 'index.html', root });

  /** Run a static handler, treating "not found" as `undefined`. */
  const tryServe = async (
    handler: (c: Context, next: Next) => Promise<Response | void>,
    c: Context,
  ): Promise<Response | undefined> => {
    const result = await handler(c, async () => undefined);
    return result instanceof Response ? result : undefined;
  };

  app.use('*', async (c, next) => {
    const requestPath = c.req.path;

    // API and its JSON 404s belong to the routes layer.
    if (requestPath.startsWith('/api/')) {
      await next();
      return;
    }

    // Vite emits content-hashed filenames under /assets, so they are immutable.
    if (requestPath.startsWith('/assets/')) {
      c.header('Cache-Control', 'public, max-age=31536000, immutable');
      const asset = await tryServe(serveAsset, c);
      if (asset) return asset;
      await next();
      return;
    }

    // Everything else is revalidated: a stale index.html would keep referencing
    // chunk filenames that no longer exist after a deploy.
    c.header('Cache-Control', 'no-cache');

    const file = await tryServe(serveFile, c);
    if (file) return file;

    // Client-side routes fall back to the shell.
    const shell = await tryServe(serveIndex, c);
    if (shell) return shell;

    await next();
  });
}
