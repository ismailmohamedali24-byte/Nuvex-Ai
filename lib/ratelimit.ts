// Fixed-window rate limiter.
// - With UPSTASH_REDIS_REST_URL/TOKEN: shared across every edge instance (recommended).
// - Without: in-memory per instance (best effort).

interface Result {
  ok: boolean;
  retryAfter: number;
}

const memory = new Map<string, { count: number; resetAt: number }>();

function memoryLimit(key: string, limit: number, windowSec: number): Result {
  const now = Date.now();
  if (memory.size > 5000) {
    for (const [k, v] of memory) if (v.resetAt <= now) memory.delete(k);
  }
  const entry = memory.get(key);
  if (!entry || entry.resetAt <= now) {
    memory.set(key, { count: 1, resetAt: now + windowSec * 1000 });
    return { ok: true, retryAfter: 0 };
  }
  entry.count += 1;
  if (entry.count > limit) {
    return { ok: false, retryAfter: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)) };
  }
  return { ok: true, retryAfter: 0 };
}

export async function rateLimit(key: string, limit: number, windowSec: number): Promise<Result> {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;

  if (url && token) {
    try {
      const bucket = Math.floor(Date.now() / (windowSec * 1000));
      const redisKey = `nuvex:rl:${key}:${bucket}`;
      const res = await fetch(`${url.replace(/\/$/, "")}/pipeline`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify([
          ["INCR", redisKey],
          ["EXPIRE", redisKey, String(windowSec)],
        ]),
        cache: "no-store",
        signal: AbortSignal.timeout(2500),
      });
      if (res.ok) {
        const data = (await res.json()) as { result?: unknown }[];
        const count = Number(data?.[0]?.result);
        if (Number.isFinite(count)) {
          if (count > limit) {
            const elapsed = (Date.now() / 1000) % windowSec;
            return { ok: false, retryAfter: Math.max(1, Math.ceil(windowSec - elapsed)) };
          }
          return { ok: true, retryAfter: 0 };
        }
      }
    } catch {
      /* fall through to in-memory */
    }
  }
  return memoryLimit(key, limit, windowSec);
}

export function intEnv(name: string, fallback: number): number {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}
