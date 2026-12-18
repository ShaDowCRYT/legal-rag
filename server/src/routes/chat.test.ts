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
    similarityThreshold: 0.5,
  };
  const server = createApp({ chat, rateLimiter: limiter, chunks: new FakeChunks(), logError: (m) => errors.push(m) }).listen(0);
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
