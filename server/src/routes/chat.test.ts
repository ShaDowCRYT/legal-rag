import type { AddressInfo } from "node:net";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../app.js";
import { DbError } from "../db/errors.js";
import { FakeEmbedder } from "../ingestion/model.js";
import type { ChatDeps } from "../query/chat.js";
import type { ChunkStore, ChunkView } from "../query/chunks.js";
import { FakeAnswerProvider, ProviderError, type AnswerProvider } from "../query/provider.js";
import type { RateDecision, RateLimiter } from "../query/rateLimit.js";
import type { QueryLogger, QueryLogRow } from "../query/service.js";
import type { Prices } from "../query/cost.js";
import { parsePeakHours } from "../config/peakHours.js";
import { chunk, FakeRetriever } from "../query/testHelpers.js";

// Route tests: no database, no model. Fakes for the rate limiter, provider and chunk store.

/** A real pg DatabaseError, shaped as Postgres sends it (here: the server is shutting down). */
function realPgError(): pg.DatabaseError {
  const e = new pg.DatabaseError("terminating connection due to administrator command", 116, "error");
  e.code = "57P01";
  e.severity = "FATAL";
  return e;
}

class FakeLimiter implements RateLimiter {
  constructor(public decision: RateDecision | "throw") {}
  calls = 0;
  async check(): Promise<RateDecision> {
    this.calls += 1;
    if (this.decision === "throw") throw new DbError("Database error while checking the rate limit", { cause: realPgError() });
    return this.decision;
  }
}

class FakeChunks implements ChunkStore {
  async get(id: number): Promise<ChunkView | null> {
    return id === 42 ? { id: 42, label: "Evidence Act 2011, s.84", page: 56, text: "(1) In any proceedings ...", strategy: "structure", document: { id: 1, title: "Evidence Act 2011", isTest: false } } : null;
  }
}

/** Records log rows, or throws a real-shaped Postgres error when `fail` is set. */
class FakeLogger implements QueryLogger {
  rows: QueryLogRow[] = [];
  fail = false;
  async write(row: QueryLogRow): Promise<void> {
    if (this.fail) {
      const e = new pg.DatabaseError("sorry, too many clients already", 90, "error");
      e.code = "53300";
      throw new DbError("Database error while writing the query log", { cause: e });
    }
    this.rows.push(row);
  }
}

// Prices for tests (USD per 1M tokens) and a fixed clock: Saturday 12:00 UTC is off-peak.
const prices: Prices = {
  offpeak: { inputPerMtok: 0.15, cacheHitPerMtok: 0.003, outputPerMtok: 0.6 },
  peak: { inputPerMtok: 0.3, cacheHitPerMtok: 0.006, outputPerMtok: 1.2 },
  peakWindows: parsePeakHours("01:00-04:00,06:00-10:00")!,
};
const logger = new FakeLogger();
let threshold = 0.5;

const limiter = new FakeLimiter({ allowed: true });
let provider: AnswerProvider = new FakeAnswerProvider("Leave is needed [1].");
const errors: string[] = [];
let base = "";
let close = () => {};

beforeAll(() => {
  const chat: ChatDeps = {
    embedder: async () => new FakeEmbedder(),
    retriever: new FakeRetriever([chunk({ chunkId: 30, score: 0.8 })]),
    get provider() {
      return provider;
    },
    get similarityThreshold() {
      return threshold;
    },
  };
  const service = { chat, logger, prices, now: () => new Date("2026-12-19T12:00:00Z"), logError: (m: string) => errors.push(m) };
  const server = createApp({ service, rateLimiter: limiter, chunks: new FakeChunks(), logError: (m) => errors.push(m) }).listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => server.close();
});
afterAll(() => close());

const postChat = (body: unknown) =>
  fetch(`${base}/v1/chat`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

describe("POST /v1/chat", () => {
  it("answers with the documented response shape", async () => {
    limiter.decision = { allowed: true };
    provider = new FakeAnswerProvider("Leave is needed [1].");
    const res = await postChat({ question: "Can I divorce in year one?" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { citations: unknown[] } & Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(["answer", "citations", "flagged", "refused", "retrieved", "usage", "warnings"]);
    expect(body.citations[0]).toEqual({ n: 1, chunkId: 30, label: "Matrimonial Causes Act, s.30", document: "Matrimonial Causes Act", page: 13, score: 0.8 });
  });

  it("rejects an invalid body with 400", async () => {
    limiter.decision = { allowed: true };
    expect((await postChat({ question: "" })).status).toBe(400);
    expect((await postChat({ question: "Q", k: 50 })).status).toBe(400);
  });

  it("over the limit: 429 with Retry-After, and the model is not called", async () => {
    limiter.decision = { allowed: false, retryAfterSeconds: 37 };
    const fake = new FakeAnswerProvider();
    provider = fake;
    const res = await postChat({ question: "Q?" });
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("37");
    expect(fake.calls).toHaveLength(0);
  });

  it("rate-limit check fails (database error): refuses with 503 (fails closed)", async () => {
    limiter.decision = "throw";
    const fake = new FakeAnswerProvider();
    provider = fake;
    const res = await postChat({ question: "Q?" });
    expect(res.status).toBe(503);
    expect(fake.calls).toHaveLength(0);
    expect(errors.at(-1)).toMatch(/Rate-limit check failed/);
  });

  it("the DbError keeps the real Postgres error in error.cause", async () => {
    const error = await new FakeLimiter("throw").check().catch((e: unknown) => e);
    expect((error as DbError).pgCode).toBe("57P01");
    expect((error as DbError).cause).toBeInstanceOf(pg.DatabaseError);
  });

  it.each([
    ["timeout", 504],
    ["upstream", 502],
  ] as const)("provider %s -> HTTP %i with a safe message", async (kind, status) => {
    limiter.decision = { allowed: true };
    provider = { model: "x", complete: async () => { throw new ProviderError(kind, "secret details"); } };
    const res = await postChat({ question: "Q?" });
    expect(res.status).toBe(status);
    expect(JSON.stringify(await res.json())).not.toContain("secret details");
  });
});

describe("GET /v1/chunks/:id", () => {
  it("returns the chunk text, label, page, document title and is_test", async () => {
    const res = await fetch(`${base}/v1/chunks/42`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ label: "Evidence Act 2011, s.84", page: 56, document: { title: "Evidence Act 2011", isTest: false } });
  });

  it.each(["0", "-1", "abc", "1.5", "99999999999999999"])("rejects id %j with 400", async (id) => {
    expect((await fetch(`${base}/v1/chunks/${id}`)).status).toBe(400);
  });

  it("returns 404 for an unknown id", async () => {
    expect((await fetch(`${base}/v1/chunks/7`)).status).toBe(404);
  });
});

describe("query logs (Phase 3)", () => {
  it("an answered request writes one row with retrieval, citations, tokens and the off-peak cost", async () => {
    limiter.decision = { allowed: true };
    provider = new FakeAnswerProvider("Leave is needed [1].");
    logger.rows = [];
    await postChat({ question: "Can I divorce in year one?", k: 1 });
    expect(logger.rows).toHaveLength(1);
    const row = logger.rows[0]!;
    expect(row).toMatchObject({
      source: "api", runId: null, question: "Can I divorce in year one?", strategy: "structure", k: 1,
      retrieved: [{ chunkId: 30, score: 0.8, rank: 1 }], citedChunkIds: [30], refused: false, refusalReason: null,
      flagged: false, promptTokens: 100, completionTokens: 20, cacheHitTokens: 0, cacheMissTokens: 100, peak: false, errorCode: null,
    });
    // Fake provider usage: 100 cache-miss input tokens, 20 output tokens, off-peak:
    // (100 x 0.15 + 0 x 0.003 + 20 x 0.6) / 1,000,000 = 27 / 1,000,000 = 0.000027
    expect(row.costUsd).toBeCloseTo(0.000027, 12);
    expect(row.clientKey).toMatch(/^[0-9a-f]{64}$/);
    expect(row.totalMs).toBeGreaterThanOrEqual(0);
    expect(row.modelMs).not.toBeNull();
  });

  it("a threshold refusal makes no model call: 0 tokens and cost 0", async () => {
    limiter.decision = { allowed: true };
    const fake = new FakeAnswerProvider();
    provider = fake;
    threshold = 0.95;
    logger.rows = [];
    try {
      const res = await postChat({ question: "Q?" });
      expect((await res.json()) as { refused: boolean }).toMatchObject({ refused: true });
    } finally {
      threshold = 0.5;
    }
    expect(fake.calls).toHaveLength(0);
    expect(logger.rows[0]).toMatchObject({ refused: true, refusalReason: "threshold", promptTokens: 0, completionTokens: 0, costUsd: 0, modelMs: null });
  });

  it("a provider error is logged with refusal_reason 'error' and an error code", async () => {
    limiter.decision = { allowed: true };
    provider = { model: "x", complete: async () => { throw new ProviderError("timeout", "slow"); } };
    logger.rows = [];
    expect((await postChat({ question: "Q?" })).status).toBe(504);
    expect(logger.rows[0]).toMatchObject({ refusalReason: "error", errorCode: "provider_timeout", costUsd: 0, answer: null });
  });

  it("if writing the log fails, the user still gets the answer; the server log has the Postgres code only", async () => {
    limiter.decision = { allowed: true };
    provider = new FakeAnswerProvider("Leave is needed [1].");
    logger.fail = true;
    try {
      const res = await postChat({ question: "A private question" });
      expect(res.status).toBe(200);
      expect(((await res.json()) as { answer: string }).answer).toBe("Leave is needed [1].");
    } finally {
      logger.fail = false;
    }
    expect(errors.at(-1)).toBe("Query log not written (Postgres error code: 53300)");
    expect(errors.at(-1)).not.toContain("A private question");
  });
});

describe("smoke test source (Phase 5B)", () => {
  const postWithSource = (value: string) =>
    fetch(`${base}/v1/chat`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-query-source": value },
      body: JSON.stringify({ question: "Can I divorce in year one?", k: 1 }),
    });

  it('the header X-Query-Source: smoke logs the row with source "smoke"', async () => {
    limiter.decision = { allowed: true };
    provider = new FakeAnswerProvider("Leave is needed [1].");
    logger.rows = [];
    expect((await postWithSource("smoke")).status).toBe(200);
    expect(logger.rows.map((r) => r.source)).toEqual(["smoke"]);
  });

  // Negative controls: no other label is accepted, so a caller cannot pose as the evaluation.
  it.each(["eval", "SMOKE ", "api"])('X-Query-Source: %j is logged as "api"', async (value) => {
    limiter.decision = { allowed: true };
    provider = new FakeAnswerProvider("Leave is needed [1].");
    logger.rows = [];
    await postWithSource(value);
    expect(logger.rows.map((r) => r.source)).toEqual(["api"]);
  });

  it("the rate limit applies to smoke tests too", async () => {
    limiter.decision = { allowed: false, retryAfterSeconds: 5 };
    expect((await postWithSource("smoke")).status).toBe(429);
    limiter.decision = { allowed: true };
  });
});
