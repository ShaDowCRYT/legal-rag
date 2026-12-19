import { describe, expect, it } from "vitest";
import { DbError } from "../db/errors.js";
import { ProviderError } from "../query/provider.js";
import { errorCode } from "../query/service.js";
import { isRetryable } from "./runner.js";

// Regression test for the full evaluation run eval-final-1 (18 December 2026):
// the scripts load server modules through tsx, and the DeepSeek provider was a
// SEPARATE copy of provider.ts. Its errors were not `instanceof` this copy's
// ProviderError, so timeouts and network errors were never retried and were
// logged as "internal". These errors are built the way a separate copy builds them.

function foreignProviderError(kind: string, message: string, upstreamStatus?: number): Error {
  const e = new Error(message);
  e.name = "ProviderError";
  return Object.assign(e, { kind, upstreamStatus });
}

function foreignDbError(pgCode: string): Error {
  const e = new Error("Database error while writing the query log", { cause: { code: pgCode, message: "x" } });
  e.name = "DbError";
  return e;
}

describe("errors from a separate copy of a module", () => {
  it("a timeout from a separate copy is retried and logged as provider_timeout", () => {
    const e = foreignProviderError("timeout", "The answer model did not respond in time.");
    expect(e instanceof ProviderError).toBe(false); // the situation that caused the bug
    expect(isRetryable(e)).toBe(true);
    expect(errorCode(e)).toBe("provider_timeout");
  });

  it("a network failure (no HTTP status) is retried; a 401 is not", () => {
    expect(isRetryable(foreignProviderError("upstream", "Could not reach the answer model (TypeError)."))).toBe(true);
    expect(isRetryable(foreignProviderError("upstream", "HTTP 503", 503))).toBe(true);
    expect(isRetryable(foreignProviderError("upstream", "HTTP 429", 429))).toBe(true);
    expect(isRetryable(foreignProviderError("upstream", "HTTP 401", 401))).toBe(false);
    expect(errorCode(foreignProviderError("upstream", "HTTP 503", 503))).toBe("provider_upstream_503");
  });

  it("a database error from a separate copy keeps its Postgres code", () => {
    expect(errorCode(foreignDbError("53300"))).toBe("db_53300");
  });

  it("ordinary errors are still not retried", () => {
    expect(isRetryable(new Error("boom"))).toBe(false);
    expect(isRetryable(new TypeError("x"))).toBe(false);
    expect(errorCode(new Error("boom"))).toBe("internal");
  });

  it("errors from this copy still work", () => {
    expect(isRetryable(new ProviderError("timeout", "slow"))).toBe(true);
    expect(errorCode(new DbError("x", { cause: { code: "42P01" } }))).toBe("db_42P01");
  });
});
