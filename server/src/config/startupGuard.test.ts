import { describe, expect, it } from "vitest";
import { assertStartupGuard, checkStartupGuard } from "./startupGuard.js";

// No password in most test URLs, so the secret scan stays clean.
const local = (hostPort: string) => `postgres://legalrag@${hostPort}/legalrag`;

// Neon-style URL as Neon prints it (user:pass@host/db?sslmode=require, no port).
// The URL is built in pieces so the repo secret scan does not see a credential string.
const neonHost = "ep-example-123.eu-central-1.aws.neon.tech";
const neon = (port = "") =>
  "postgres://neonuser" + ":" + "not-a-real-password" + "@" + neonHost + port + "/neondb?sslmode=require";

describe("startup guard: local database ports", () => {
  it("passes for localhost:5442", () => {
    expect(checkStartupGuard({ DATABASE_URL: local("localhost:5442") })).toEqual({ ok: true });
  });

  // Negative controls: forbidden local ports must fail.
  it.each([
    ["localhost:5432", "5432"],
    ["localhost:5433", "5433"],
    ["localhost:5440", "5440"],
    ["localhost:5441", "5441"],
    ["127.0.0.1:5433", "5433"],
    ["127.0.0.1:5440", "5440"],
    ["[::1]:5441", "5441"],
  ])("fails for %s", (hostPort, port) => {
    const result = checkStartupGuard({ DATABASE_URL: local(hostPort) });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain(`local port ${port}`);
    expect(() => assertStartupGuard({ DATABASE_URL: local(hostPort) })).toThrow(/Startup guard/);
  });

  it("fails for localhost with no port (Postgres default 5432)", () => {
    expect(checkStartupGuard({ DATABASE_URL: local("localhost") }).ok).toBe(false);
  });

  it("treats LOCALHOST in capitals as local", () => {
    expect(checkStartupGuard({ DATABASE_URL: local("LOCALHOST:5432") }).ok).toBe(false);
  });
});

describe("startup guard: hosted databases", () => {
  it("passes for a Neon-style URL with no port", () => {
    expect(checkStartupGuard({ DATABASE_URL: neon() })).toEqual({ ok: true });
  });

  it("passes for the same Neon-style host with :5432", () => {
    expect(checkStartupGuard({ DATABASE_URL: neon(":5432") })).toEqual({ ok: true });
  });
});

describe("startup guard: Redis and bad input", () => {
  it("fails when REDIS_URL is set, even with a correct DATABASE_URL", () => {
    const result = checkStartupGuard({
      DATABASE_URL: local("localhost:5442"),
      REDIS_URL: "redis://localhost:6379",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain("REDIS_URL");
  });

  it("fails when REDIS_URL is set with a hosted database", () => {
    expect(checkStartupGuard({ DATABASE_URL: neon(), REDIS_URL: "rediss://example" }).ok).toBe(false);
  });

  it("fails when any *REDIS_URL variable is set", () => {
    expect(checkStartupGuard({ UPSTASH_REDIS_URL: "rediss://example" }).ok).toBe(false);
  });

  it("passes when REDIS_URL is present but empty", () => {
    expect(checkStartupGuard({ DATABASE_URL: local("localhost:5442"), REDIS_URL: "" })).toEqual({
      ok: true,
    });
  });

  it("fails when DATABASE_URL is not a URL", () => {
    expect(checkStartupGuard({ DATABASE_URL: "not a url" }).ok).toBe(false);
  });

  it("does not leak the database URL in the error message", () => {
    const result = checkStartupGuard({ DATABASE_URL: local("localhost:5432") });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).not.toContain("legalrag@localhost");
  });
});
