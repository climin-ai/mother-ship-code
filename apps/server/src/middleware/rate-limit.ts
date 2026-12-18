import type { Context, MiddlewareHandler } from 'hono';
import { ApiError } from '@mothership/shared';

/**
 * In-memory fixed-window rate limiting per client IP (docs/API.md §1.4).
 *
 * A single-admin VPS never needs a shared store, so a Map is enough. Expired
 * buckets are swept opportunistically and the map has a hard ceiling with
 * expired-first, then oldest-entry eviction so a spoofed or distributed flood
 * cannot grow memory without bound.
 */
interface Bucket {
  count: number;
  resetAt: number;
}

export interface RateLimitOptions {
  windowMs: number;
  max: number;
  /** Hard ceiling on distinct path+IP buckets kept in memory. */
  maxBuckets?: number;
}

/** Default per-limiter bucket ceiling; bounded well below a memory-exhaustion risk. */
export const DEFAULT_MAX_RATE_LIMIT_BUCKETS = 10_000;

const MAX_KEY_PART_LENGTH = 256;

interface RequestEnvironment {
  incoming?: {
    socket?: {
      remoteAddress?: unknown;
    };
  };
}

/**
 * Resolve the client address without trusting a client-controlled leftmost XFF
 * chain. Caddy overwrites X-Forwarded-For with the connecting peer, and any
 * upstream proxy appends its observed peer on the right, so the rightmost
 * non-empty hop is the only entry the server may use. A single-header test or
 * direct request resolves to that sole value.
 */
function rightmostNonEmpty(header: string | undefined): string | undefined {
  if (!header) return undefined;
  const hops = header
    .split(',')
    .map((hop) => hop.trim())
    .filter((hop) => hop.length > 0);
  return hops.at(-1);
}

export function extractClientIp(c: Context): string {
  const forwarded = rightmostNonEmpty(c.req.header('x-forwarded-for'));
  if (forwarded) return forwarded.slice(0, MAX_KEY_PART_LENGTH);

  const realIp = rightmostNonEmpty(c.req.header('x-real-ip'));
  if (realIp) return realIp.slice(0, MAX_KEY_PART_LENGTH);

  const env = c.env as RequestEnvironment | undefined;
  const remoteAddress = env?.incoming?.socket?.remoteAddress;
  if (typeof remoteAddress === 'string' && remoteAddress.trim().length > 0) {
    return remoteAddress.trim().slice(0, MAX_KEY_PART_LENGTH);
  }

  return 'local';
}

export function createRateLimiter({
  windowMs,
  max,
  maxBuckets = DEFAULT_MAX_RATE_LIMIT_BUCKETS,
}: RateLimitOptions): MiddlewareHandler {
  const buckets = new Map<string, Bucket>();
  const bucketLimit = Number.isFinite(maxBuckets)
    ? Math.max(1, Math.floor(maxBuckets))
    : DEFAULT_MAX_RATE_LIMIT_BUCKETS;
  let lastSweep = Date.now();

  const sweep = (now: number): void => {
    if (now - lastSweep < windowMs) return;
    lastSweep = now;
    for (const [key, bucket] of buckets) {
      if (bucket.resetAt <= now) buckets.delete(key);
    }
  };

  /** At capacity: drop every expired bucket first, then the oldest entry. */
  const evictForCapacity = (now: number): void => {
    for (const [key, bucket] of buckets) {
      if (bucket.resetAt <= now) buckets.delete(key);
    }

    while (buckets.size >= bucketLimit) {
      const oldestKey = buckets.keys().next().value;
      if (oldestKey === undefined) break;
      buckets.delete(oldestKey);
    }
  };

  const setBucket = (key: string, bucket: Bucket, now: number): void => {
    if (!buckets.has(key) && buckets.size >= bucketLimit) {
      evictForCapacity(now);
    }
    buckets.set(key, bucket);
  };

  return async (c, next) => {
    const now = Date.now();
    sweep(now);

    const ip = extractClientIp(c);
    const key = `${c.req.path.slice(0, MAX_KEY_PART_LENGTH)}:${ip}`;

    const bucket = buckets.get(key);

    if (!bucket || bucket.resetAt <= now) {
      setBucket(key, { count: 1, resetAt: now + windowMs }, now);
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
