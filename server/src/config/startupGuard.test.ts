import { describe, expect, it } from "vitest";
import { assertStartupGuard, checkStartupGuard } from "./startupGuard.js";

// No password in test URLs, so the secret scan stays clean.
const url = (port: string) => `postgres://legalrag@localhost:${port}/legalrag`;

describe("startup guard", () => {
  it("passes when DATABASE_URL uses port 5442", () => {
    expect(checkStartupGuard({ DATABASE_URL: url("5442") })).toEqual({ ok: true });
  });

  // Negative controls: each forbidden port must fail.
  it.each(["5432", "5433", "5440", "5441"])("fails when DATABASE_URL uses port %s", (port) => {
    const result = checkStartupGuard({ DATABASE_URL: url(port) });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain(`port ${port}`);
    expect(() => assertStartupGuard({ DATABASE_URL: url(port) })).toThrow(/Startup guard/);
  });

  it("fails when DATABASE_URL has no port (Postgres default 5432)", () => {
    const result = checkStartupGuard({ DATABASE_URL: "postgres://legalrag@localhost/legalrag" });
    expect(result.ok).toBe(false);
  });

  it("fails when REDIS_URL is set, even with a correct DATABASE_URL", () => {
    const result = checkStartupGuard({
      DATABASE_URL: url("5442"),
      REDIS_URL: "redis://localhost:6379",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain("REDIS_URL");
  });

  it("fails when any *REDIS_URL variable is set", () => {
    expect(checkStartupGuard({ UPSTASH_REDIS_URL: "rediss://example" }).ok).toBe(false);
  });

  it("passes when REDIS_URL is present but empty", () => {
    expect(checkStartupGuard({ DATABASE_URL: url("5442"), REDIS_URL: "" })).toEqual({ ok: true });
  });

  it("does not leak the database URL in the error message", () => {
    const result = checkStartupGuard({ DATABASE_URL: url("5432") });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).not.toContain("legalrag@localhost");
  });
});
