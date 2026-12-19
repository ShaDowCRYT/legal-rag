import { describe, expect, it } from "vitest";
import { loadEnv } from "./env.js";

const goodUrl = "postgres://legalrag@localhost:5442/legalrag";

describe("loadEnv", () => {
  it("accepts a minimal valid environment and applies PORT 3300", () => {
    const env = loadEnv({ DATABASE_URL: goodUrl });
    expect(env.PORT).toBe(3300);
    expect(env.ANSWER_MODEL).toBeUndefined();
  });

  it("parses peak and off-peak prices as numbers", () => {
    const env = loadEnv({
      DATABASE_URL: goodUrl,
      PRICE_OUTPUT_PER_MTOK_PEAK: "1.2",
      PRICE_OUTPUT_PER_MTOK_OFFPEAK: "0.6",
      PRICE_CACHE_HIT_PER_MTOK_OFFPEAK: "0.003",
    });
    expect(env.PRICE_OUTPUT_PER_MTOK_PEAK).toBe(1.2);
    expect(env.PRICE_OUTPUT_PER_MTOK_OFFPEAK).toBe(0.6);
    expect(env.PRICE_CACHE_HIT_PER_MTOK_OFFPEAK).toBe(0.003);
  });

  it("parses PRICE_PEAK_HOURS_UTC into windows", () => {
    const env = loadEnv({ DATABASE_URL: goodUrl, PRICE_PEAK_HOURS_UTC: "01:00-04:00,06:00-10:00" });
    expect(env.PRICE_PEAK_HOURS_UTC).toEqual([
      { startMinute: 60, endMinute: 240 },
      { startMinute: 360, endMinute: 600 },
    ]);
  });

  it("treats empty values as not set", () => {
    const env = loadEnv({ DATABASE_URL: goodUrl, ANSWER_MODEL: "", PORT: "" });
    expect(env.ANSWER_MODEL).toBeUndefined();
    expect(env.PORT).toBe(3300);
  });

  it("applies chunk-size defaults that fit the 512-token model limit", () => {
    const env = loadEnv({ DATABASE_URL: goodUrl });
    expect(env.CHUNK_SIZE_TOKENS + env.CHUNK_OVERLAP_TOKENS + 2).toBeLessThanOrEqual(512);
    expect(env.EMBEDDING_MODEL).toBe("Snowflake/snowflake-arctic-embed-s");
  });

  it("accepts CHUNK_SIZE_TOKENS + CHUNK_OVERLAP_TOKENS + 2 = 512 exactly", () => {
    const env = loadEnv({ DATABASE_URL: goodUrl, CHUNK_SIZE_TOKENS: "460", CHUNK_OVERLAP_TOKENS: "50" });
    expect(env.CHUNK_SIZE_TOKENS).toBe(460);
  });

  it("fails when CHUNK_SIZE_TOKENS + CHUNK_OVERLAP_TOKENS does not fit (511 + 2 > 512)", () => {
    expect(() =>
      loadEnv({ DATABASE_URL: goodUrl, CHUNK_SIZE_TOKENS: "461", CHUNK_OVERLAP_TOKENS: "50" }),
    ).toThrow(/CHUNK_SIZE_TOKENS/);
  });

  it("fails when the overlap is not smaller than the chunk size", () => {
    expect(() =>
      loadEnv({ DATABASE_URL: goodUrl, CHUNK_SIZE_TOKENS: "100", CHUNK_OVERLAP_TOKENS: "100" }),
    ).toThrow(/CHUNK_OVERLAP_TOKENS/);
  });

  it("chat settings: provisional threshold 0.6 and rate-limit defaults", () => {
    const env = loadEnv({ DATABASE_URL: goodUrl });
    expect(env.SIMILARITY_THRESHOLD).toBe(0.6);
    expect(env.RATE_LIMIT_MAX).toBe(20);
    expect(env.RATE_LIMIT_WINDOW_SECONDS).toBe(600);
    expect(env.TRUST_PROXY_HOPS).toBe(0);
    expect(loadEnv({ DATABASE_URL: goodUrl, SIMILARITY_THRESHOLD: "0" }).SIMILARITY_THRESHOLD).toBe(0);
  });

  it.each([
    ["SIMILARITY_THRESHOLD", "1.5"],
    ["SIMILARITY_THRESHOLD", "-0.1"],
    ["SIMILARITY_THRESHOLD", "high"],
    ["RATE_LIMIT_MAX", "0"],
    ["RATE_LIMIT_WINDOW_SECONDS", "0"],
    ["TRUST_PROXY_HOPS", "-1"],
  ])("fails when %s is %j", (name, value) => {
    expect(() => loadEnv({ DATABASE_URL: goodUrl, [name]: value })).toThrow(new RegExp(name));
  });

  it("fails when INGESTION_WORKER is not on/off", () => {
    expect(() => loadEnv({ DATABASE_URL: goodUrl, INGESTION_WORKER: "yes" })).toThrow(/INGESTION_WORKER/);
  });

  // Negative controls.
  it("fails when DATABASE_URL is missing", () => {
    expect(() => loadEnv({})).toThrow(/DATABASE_URL/);
  });

  it("fails when DATABASE_URL is not a postgres URL", () => {
    expect(() => loadEnv({ DATABASE_URL: "http://localhost:5442" })).toThrow(/DATABASE_URL/);
  });

  it("fails when a price is negative", () => {
    expect(() => loadEnv({ DATABASE_URL: goodUrl, PRICE_INPUT_PER_MTOK_PEAK: "-1" })).toThrow(
      /PRICE_INPUT_PER_MTOK_PEAK/,
    );
  });

  it("fails when a price is not a number", () => {
    expect(() => loadEnv({ DATABASE_URL: goodUrl, PRICE_OUTPUT_PER_MTOK_OFFPEAK: "cheap" })).toThrow(
      /PRICE_OUTPUT_PER_MTOK_OFFPEAK/,
    );
  });

  it("fails when PRICE_PEAK_HOURS_UTC has a bad format", () => {
    expect(() => loadEnv({ DATABASE_URL: goodUrl, PRICE_PEAK_HOURS_UTC: "1am-4am" })).toThrow(
      /PRICE_PEAK_HOURS_UTC/,
    );
  });

  it.each(["PRICE_INPUT_PER_MTOK", "PRICE_CACHE_HIT_PER_MTOK", "PRICE_OUTPUT_PER_MTOK"])(
    "fails with a rename hint when the old name %s is set",
    (name) => {
      expect(() => loadEnv({ DATABASE_URL: goodUrl, [name]: "0.5" })).toThrow(
        new RegExp(`${name} -> ${name}_PEAK and ${name}_OFFPEAK`),
      );
    },
  );

  it("ignores an old name left empty in .env", () => {
    expect(() => loadEnv({ DATABASE_URL: goodUrl, PRICE_INPUT_PER_MTOK: "" })).not.toThrow();
  });

  it("runs the startup guard first", () => {
    expect(() =>
      loadEnv({ DATABASE_URL: "postgres://legalrag@localhost:5432/legalrag" }),
    ).toThrow(/Startup guard/);
  });

  it("never puts a value in the error message", () => {
    const secret = "sk-not-a-real-key";
    expect(() => loadEnv({ DEEPSEEK_API_KEY: secret })).toThrow(
      expect.objectContaining({ message: expect.not.stringContaining(secret) }),
    );
  });
  it("RETRIEVAL_MODE defaults to hybrid (also when empty) and accepts vector", () => {
    expect(loadEnv({ DATABASE_URL: goodUrl }).RETRIEVAL_MODE).toBe("hybrid");
    expect(loadEnv({ DATABASE_URL: goodUrl, RETRIEVAL_MODE: "" }).RETRIEVAL_MODE).toBe("hybrid");
    expect(loadEnv({ DATABASE_URL: goodUrl, RETRIEVAL_MODE: "vector" }).RETRIEVAL_MODE).toBe("vector");
  });

  it("rejects an unknown RETRIEVAL_MODE and names the variable", () => {
    expect(() => loadEnv({ DATABASE_URL: goodUrl, RETRIEVAL_MODE: "bm25" })).toThrow(/RETRIEVAL_MODE/);
  });

  it("in production a remote DATABASE_URL needs sslmode=require", () => {
    const neon = "postgres://u" + ":" + "x@ep-a-1.eu-central-1.aws.neon.tech/neondb";
    expect(loadEnv({ NODE_ENV: "production", DATABASE_URL: neon + "?sslmode=require" }).DATABASE_URL).toContain("sslmode=require");
    expect(loadEnv({ NODE_ENV: "production", DATABASE_URL: neon + "?sslmode=verify-full" }).NODE_ENV).toBe("production");
    expect(loadEnv({ DATABASE_URL: neon }).NODE_ENV).toBe("development"); // not production: no rule
    expect(loadEnv({ NODE_ENV: "production", DATABASE_URL: goodUrl }).NODE_ENV).toBe("production"); // local: no TLS needed
    // the local database seen from a local Docker container: no TLS needed either
    expect(loadEnv({ NODE_ENV: "production", DATABASE_URL: "postgres://legalrag@host.docker.internal:5442/legalrag" }).NODE_ENV).toBe("production");
  });

  // Negative control: the same Neon URL without sslmode, or with sslmode=disable, stops the app.
  it.each(["", "?sslmode=disable", "?sslmode=prefer"])("production + remote URL with %j is refused (value never printed)", (suffix) => {
    const neon = "postgres://u" + ":" + "secret-pw@ep-a-1.eu-central-1.aws.neon.tech/neondb" + suffix;
    expect(() => loadEnv({ NODE_ENV: "production", DATABASE_URL: neon })).toThrow(/DATABASE_URL must include sslmode=require/);
    expect(() => loadEnv({ NODE_ENV: "production", DATABASE_URL: neon })).toThrow(expect.objectContaining({ message: expect.not.stringContaining("secret-pw") }));
  });

  it("MODEL_ALLOW_DOWNLOAD defaults to true; the Docker image sets false", () => {
    expect(loadEnv({ DATABASE_URL: goodUrl }).MODEL_ALLOW_DOWNLOAD).toBe("true");
    expect(loadEnv({ DATABASE_URL: goodUrl, MODEL_ALLOW_DOWNLOAD: "false" }).MODEL_ALLOW_DOWNLOAD).toBe("false");
    expect(() => loadEnv({ DATABASE_URL: goodUrl, MODEL_ALLOW_DOWNLOAD: "no" })).toThrow(/MODEL_ALLOW_DOWNLOAD/);
  });
});
