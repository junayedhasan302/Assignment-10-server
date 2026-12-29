import { sendError } from '../utils/response.js';

const stores = new Map();

/**
 * Creates a lightweight sliding-window rate limiter (per-process memory).
 * For multi-instance horizontal scaling, replace backing store with Redis.
 */
export function createRateLimiter({
  name = 'default',
  windowMs = 60_000,
  max = 120,
  message = 'Too many requests. Please try again shortly.',
  skip = null,
} = {}) {
  const hits = new Map();
  stores.set(name, hits);

  const timer = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of hits.entries()) {
      if (now > entry.resetAt) {
        hits.delete(key);
      }
    }
  }, Math.max(windowMs, 60_000));
  if (typeof timer.unref === 'function') {
    timer.unref();
  }

  return (req, res, next) => {
    if (typeof skip === 'function' && skip(req)) {
      return next();
    }

    const now = Date.now();
    const key = req.ip || req.socket?.remoteAddress || 'unknown';
    let entry = hits.get(key);

    if (!entry || now > entry.resetAt) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(key, entry);
    }

    entry.count += 1;

    const remaining = Math.max(0, max - entry.count);
    res.setHeader('X-RateLimit-Limit', String(max));
    res.setHeader('X-RateLimit-Remaining', String(remaining));

    if (entry.count > max) {
      const retryAfterSec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      return sendError(res, {
        statusCode: 429,
        message,
      });
    }

    return next();
  };
}

export function resetRateLimiters() {
  for (const hits of stores.values()) {
    hits.clear();
  }
}
