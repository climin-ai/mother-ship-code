import type { MiddlewareHandler } from 'hono';
import { ApiError } from '@mothership/shared';

/**
 * In-memory fixed-window rate limiting per client IP (docs/API.md §1.4).
 *
 * A single-admin VPS never needs a shared store, so a Map is enough. Expired
 * buckets are swept opportunistically to keep memory flat.
 */
interface Bucket {
  count: number;
  resetAt: number;
}

export interface RateLimitOptions {
  windowMs: number;
  max: number;
}

export function createRateLimiter({ windowMs, max }: RateLimitOptions): MiddlewareHandler {
  const buckets = new Map<string, Bucket>();
  let lastSweep = Date.now();

  const sweep = (now: number): void => {
    if (now - lastSweep < windowMs) return;
    lastSweep = now;
    for (const [key, bucket] of buckets) {
      if (bucket.resetAt <= now) buckets.delete(key);
    }
  };

  return async (c, next) => {
    const now = Date.now();
    sweep(now);

    const forwarded = c.req.header('x-forwarded-for');
    const ip = forwarded?.split(',')[0]?.trim() || c.req.header('x-real-ip') || 'local';
    const key = `${c.req.path}:${ip}`;

    const bucket = buckets.get(key);

    if (!bucket || bucket.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + windowMs });
      await next();
      return;
    }

    if (bucket.count >= max) {
      const retryAfterSeconds = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
      c.header('Retry-After', String(retryAfterSeconds));
      throw new ApiError('RATE_LIMITED', 'Too many requests — try again shortly', {
        retry_after_seconds: retryAfterSeconds,
      });
    }

    bucket.count += 1;
    await next();
  };
}

/** Login: 5 requests / 15 minutes (brute-force protection). */
export const loginRateLimit = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 5 });

/** Chat: 30 requests / minute. */
export const chatRateLimit = createRateLimiter({ windowMs: 60 * 1000, max: 30 });

/** Git clone and PR shipping: 10 requests / minute. */
export const heavyOperationRateLimit = createRateLimiter({ windowMs: 60 * 1000, max: 10 });

/** Everything else: 120 requests / minute. */
export const defaultRateLimit = createRateLimiter({ windowMs: 60 * 1000, max: 120 });
