/**
 * In-memory rate limiter keyed by an arbitrary string (typically `${route}:${userId}`).
 *
 * Caveats:
 * - State lives in the Node process, so a serverless cold start resets it.
 * - Two concurrent server instances will not share counters.
 *
 * Sufficient for a single-server deployment or as a first-line abuse brake.
 * Swap for `@upstash/ratelimit` + Redis once the app moves to Vercel/serverless.
 */

type Bucket = { count: number; resetAt: number };

const buckets = new Map<string, Bucket>();

export interface RateLimitResult {
    allowed: boolean;
    remaining: number;
    resetAt: number;
}

export function checkRateLimit(
    key: string,
    max: number,
    windowMs: number
): RateLimitResult {
    const now = Date.now();
    const bucket = buckets.get(key);

    if (!bucket || bucket.resetAt <= now) {
        const fresh: Bucket = { count: 1, resetAt: now + windowMs };
        buckets.set(key, fresh);
        return { allowed: true, remaining: max - 1, resetAt: fresh.resetAt };
    }

    if (bucket.count >= max) {
        return { allowed: false, remaining: 0, resetAt: bucket.resetAt };
    }

    bucket.count += 1;
    return { allowed: true, remaining: max - bucket.count, resetAt: bucket.resetAt };
}

// Periodically prune expired buckets to keep the map bounded.
// Runs in the background; safe to skip in serverless envs (process won't live long).
if (typeof setInterval !== "undefined") {
    setInterval(() => {
        const now = Date.now();
        for (const [key, bucket] of buckets) {
            if (bucket.resetAt <= now) buckets.delete(key);
        }
    }, 5 * 60 * 1000).unref?.();
}
