import crypto from "node:crypto";
import type pg from "pg";
import { query } from "../db/pool.js";

// Rate limiting for POST /v1/chat, stored in Postgres (no memory, no Redis), so
// it works across restarts and across several server processes.
// Fixed window: each client gets `limit` requests per window of `windowSeconds`.
// One atomic INSERT ... ON CONFLICT DO UPDATE counts the request and returns the
// new count, so two requests at the same moment cannot both slip through.
// The client is identified by a SHA-256 hash of its IP address; the IP itself
// is never stored.

export type RateDecision = { allowed: true } | { allowed: false; retryAfterSeconds: number };

export interface RateLimiter {
  /** Throws (for example a DbError) if the check itself fails: callers must fail CLOSED. */
  check(clientKey: string): Promise<RateDecision>;
}

export function clientKeyFromIp(ip: string): string {
  return crypto.createHash("sha256").update(`legal-rag:${ip}`).digest("hex");
}

export class PgRateLimiter implements RateLimiter {
  constructor(
    private readonly pool: pg.Pool,
    private readonly limit: number,
    private readonly windowSeconds: number,
  ) {}

  async check(clientKey: string): Promise<RateDecision> {
    const res = await query<{ count: number; retry_after: number }>(
      this.pool,
      "checking the rate limit",
      `WITH w AS (
         SELECT to_timestamp(floor(extract(epoch FROM now()) / $2) * $2) AS start
       )
       INSERT INTO rate_limits (client_key, window_start, count)
       SELECT $1, w.start, 1 FROM w
       ON CONFLICT (client_key, window_start) DO UPDATE SET count = rate_limits.count + 1
       RETURNING count,
                 ceil(extract(epoch FROM (window_start + make_interval(secs => $2)) - now()))::int AS retry_after`,
      [clientKey, this.windowSeconds],
    );
    const row = res.rows[0]!;
    if (row.count > this.limit) return { allowed: false, retryAfterSeconds: Math.max(1, row.retry_after) };
    return { allowed: true };
  }
}
