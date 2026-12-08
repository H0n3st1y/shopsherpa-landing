/**
 * Rate limiter for the public API, independent of Supabase.
 *
 * Uses Upstash Redis when UPSTASH_REDIS_REST_URL/TOKEN are set (shared across
 * instances). Otherwise, or if Upstash errors, falls back to an in-memory
 * sliding window per server instance. It never fails fully open, and a
 * database outage can't take the API down.
 */

type Result = { allowed: boolean; resetAt: number };
type Limiter = { limit: (key: string) => Promise<{ success: boolean; reset: number }> };

const limiters = new Map<string, Limiter | null>();

async function upstash(prefix: string, limit: number, windowSeconds: number): Promise<Limiter | null> {
  const id = `${prefix}:${limit}:${windowSeconds}`;
  if (limiters.has(id)) return limiters.get(id)!;
  let limiter: Limiter | null = null;
  if (process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN) {
    try {
      const { Ratelimit } = await import('@upstash/ratelimit');
      const { Redis } = await import('@upstash/redis');
      limiter = new Ratelimit({
        redis: Redis.fromEnv(),
        limiter: Ratelimit.slidingWindow(limit, `${windowSeconds} s`),
        prefix: `rl:${prefix}`,
      });
    } catch {
      limiter = null;
    }
  }
  limiters.set(id, limiter);
  return limiter;
}

const memory = new Map<string, number[]>();
const MEMORY_MAX_KEYS = 10_000;

function memoryLimit(key: string, limit: number, windowSeconds: number): Result {
  const now = Date.now();
  const windowMs = windowSeconds * 1000;
  const hits = (memory.get(key) ?? []).filter(t => t > now - windowMs);
  const allowed = hits.length < limit;
  if (allowed) hits.push(now);
  if (!memory.has(key) && memory.size >= MEMORY_MAX_KEYS) {
    const oldest = memory.keys().next().value;
    if (oldest !== undefined) memory.delete(oldest);
  }
  memory.set(key, hits);
  return { allowed, resetAt: (hits[0] ?? now) + windowMs };
}

export async function apiRateLimit(
  prefix: string,
  key: string,
  limit: number,
  windowSeconds: number,
): Promise<Result> {
  const limiter = await upstash(prefix, limit, windowSeconds);
  if (limiter) {
    try {
      const { success, reset } = await limiter.limit(key);
      return { allowed: success, resetAt: reset };
    } catch {
      // Upstash unreachable: fall through to the per-instance limiter.
    }
  }
  return memoryLimit(`${prefix}:${key}`, limit, windowSeconds);
}
