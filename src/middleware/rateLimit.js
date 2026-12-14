/**
 * Small in-memory fixed-window rate limiter middleware.
 * Returns standard RateLimit-* headers and 429 with Retry-After when exceeded.
 */
export function createRateLimiter({ windowMs = 60_000, max = 120, now = Date.now } = {}) {
  const hits = new Map();

  const cleanupTimer = setInterval(() => {
    const currentTime = now();
    for (const [key, entry] of hits) {
      if (entry.resetAt <= currentTime) hits.delete(key);
    }
  }, Math.min(windowMs, 60_000));
  cleanupTimer.unref?.();

  function middleware(req, res, next) {
    const key = req.ip || req.socket?.remoteAddress || 'unknown';
    const currentTime = now();
    let entry = hits.get(key);
    if (!entry || entry.resetAt <= currentTime) {
      entry = { count: 0, resetAt: currentTime + windowMs };
      hits.set(key, entry);
    }
    entry.count++;

    const remaining = Math.max(0, max - entry.count);
    const resetSeconds = Math.max(1, Math.ceil((entry.resetAt - currentTime) / 1000));

    res.setHeader('RateLimit-Limit', String(max));
    res.setHeader('RateLimit-Remaining', String(remaining));
    res.setHeader('RateLimit-Reset', String(resetSeconds));

    if (entry.count > max) {
      res.setHeader('Retry-After', String(resetSeconds));
      return res.status(429).json({
        error: 'Too many requests. Please slow down.',
        code: 'RATE_LIMITED'
      });
    }

    return next();
  }

  middleware.stop = () => clearInterval(cleanupTimer);
  middleware.reset = () => hits.clear();

  return middleware;
}
