import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { DbError } from "../db/errors.js";
import { toVectorLiteral } from "../db/pool.js";
import { resetTables, testPool } from "../test/testDb.js";
import { PgRateLimiter } from "./rateLimit.js";
import { FakeEmbedder } from "../ingestion/model.js";
import { chatBodySchema } from "./chat.js";
import { PgQueryLogger, runChat } from "./service.js";
import { filtersSchema, PgRetriever, RETRIEVAL_SQL, retrievalParams, retrieve } from "./retrieve.js";

// Real Postgres (legalrag_test) with made-up vectors; no model.

const pool = testPool();
afterAll(() => pool.end());
beforeEach(async () => {
  await resetTables(pool);
  await pool.query("TRUNCATE rate_limits");
});

const DIM = 384;
/** A unit vector pointing mostly along axis `axis`, with a little of axis `axis + 1`. */
function vec(axis: number, tilt = 0): number[] {
  const v = new Array<number>(DIM).fill(0);
  v[axis] = 1;
  v[(axis + 1) % DIM] = tilt;
  const n = Math.hypot(1, tilt);
  return v.map((x) => x / n);
}

async function addDocument(title: string, category: string, date: number, isTest = false): Promise<number> {
  const r = await pool.query<{ id: string }>(
    `INSERT INTO documents (title, source_path, content_hash, date, category, is_test) VALUES ($1, $1, md5($1), $2, $3, $4) RETURNING id`,
    [title, date, category, isTest],
  );
  return Number(r.rows[0]!.id);
}

async function addChunks(documentId: number, label: string, vectors: number[][], strategy = "structure") {
  for (const [i, v] of vectors.entries()) {
    await pool.query(
      `INSERT INTO chunks (document_id, strategy, ordinal, citation_label, text, token_count, content_hash, embedding, metadata)
       VALUES ($1, $2, $3, $4, $5, 10, md5($5), $6::vector, $7)`,
      [documentId, strategy, i, `${label} ${i}`, `${label} text ${i} ${documentId}`, toVectorLiteral(v), JSON.stringify({ refs: [`s.${i}`], instrument: label })],
    );
  }
}

const noFilters = filtersSchema.parse({});

describe("retrieval: one SQL query with every filter", () => {
  it("excludes test documents by default and includes them only when asked", async () => {
    const law = await addDocument("Law", "family", 1970);
    const test = await addDocument("Injection test", "test", 2026, true);
    await addChunks(law, "Law", [vec(0, 0.5)]);
    await addChunks(test, "Test", [vec(0, 0)]); // the test chunk is the closest one
    const q = vec(0);

    const byDefault = await retrieve(pool, { embedding: q, strategy: "structure", k: 5, filters: noFilters });
    expect(byDefault.map((c) => c.documentTitle)).toEqual(["Law"]);

    const included = await retrieve(pool, { embedding: q, strategy: "structure", k: 5, filters: filtersSchema.parse({ includeTestDocuments: true }) });
    expect(included.map((c) => c.documentTitle)).toEqual(["Injection test", "Law"]);
  });

  it("filters by category, document id, date range and strategy", async () => {
    const a = await addDocument("Evidence", "evidence", 2011);
    const b = await addDocument("Family", "family", 1970);
    await addChunks(a, "EA", [vec(0), vec(0, 0.1)]);
    await addChunks(b, "MCA", [vec(0, 0.2)]);
    await addChunks(b, "MCA-fixed", [vec(0, 0.05)], "fixed");
    const q = vec(0);
    const run = (filters: object) =>
      retrieve(pool, { embedding: q, strategy: "structure", k: 10, filters: filtersSchema.parse(filters) }).then((r) => r.map((c) => c.documentTitle));

    expect(await run({ categories: ["family"] })).toEqual(["Family"]);
    expect(await run({ documentIds: [a] })).toEqual(["Evidence", "Evidence"]);
    expect(await run({ dateFrom: 2000 })).toEqual(["Evidence", "Evidence"]);
    expect(await run({ dateTo: 1999 })).toEqual(["Family"]);
    expect(await run({ dateFrom: 1971, dateTo: 2010 })).toEqual([]);
    const fixed = await retrieve(pool, { embedding: q, strategy: "fixed", k: 10, filters: noFilters });
    expect(fixed.map((c) => c.label)).toEqual(["MCA-fixed 0"]);
  });

  // Fails if the distance were returned as the score: identical vectors have
  // distance 0 but similarity 1; perpendicular vectors have distance 1, similarity 0.
  it("scores are SIMILARITY (1 - cosine distance), highest first", async () => {
    const d = await addDocument("Law", "family", 1970);
    await addChunks(d, "Law", [vec(0), vec(5)]);
    const r = await retrieve(pool, { embedding: vec(0), strategy: "structure", k: 2, filters: noFilters });
    expect(r[0]!.score).toBeCloseTo(1, 5);
    expect(r[1]!.score).toBeCloseTo(0, 5);
    expect(r[0]!.score).toBeGreaterThan(r[1]!.score);
  });
});

describe("filtered HNSW search (pgvector 1.0.0 iterative index scans)", () => {
  // 300 "other" chunks sit right next to the question; 20 "family" chunks are further away,
  // so the first 40 HNSW candidates (ef_search) are all "other".
  async function setUp() {
    const other = await addDocument("Other", "other", 2000);
    const family = await addDocument("Family", "family", 1970);
    await addChunks(other, "Other", Array.from({ length: 300 }, (_, i) => vec(0, (i + 1) / 1000)));
    // Same general direction as the question (so the HNSW graph links them), just further away.
    await addChunks(family, "Family", Array.from({ length: 20 }, (_, i) => vec(0, 1 + i / 20)));
  }
  const args = { embedding: vec(0), strategy: "structure" as const, k: 8, filters: filtersSchema.parse({ categories: ["family"] }) };

  it("our query (iterative scans on) returns 8 rows for the family filter and k = 8", async () => {
    await setUp();
    const rows = await retrieve(pool, args);
    expect(rows).toHaveLength(8);
    expect(rows.every((r) => r.documentTitle === "Family")).toBe(true);
  });

  /**
   * Runs the real retrieval SQL in a transaction where the B-tree index on
   * (document_id, strategy) is dropped (then rolled back), so Postgres must use
   * the HNSW index and filter AFTER finding nearest neighbours.
   */
  async function viaHnswOnly(mode: "strict_order" | "off") {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("DROP INDEX chunks_document_strategy_idx");
      await client.query("ALTER TABLE chunks DROP CONSTRAINT chunks_document_id_strategy_content_hash_key");
      await client.query("SET LOCAL enable_seqscan = off");
      await client.query(`SET LOCAL hnsw.iterative_scan = ${mode}`);
      const params = retrievalParams(args.embedding, args.strategy, args.k, args.filters);
      const plan = await client.query(`EXPLAIN ${RETRIEVAL_SQL}`, params);
      const rows = await client.query(RETRIEVAL_SQL, params);
      return { plan: plan.rows.map((r) => r["QUERY PLAN"] as string).join("\n"), count: rows.rowCount };
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  }

  it("when Postgres uses the HNSW index, iterative scans still return 8 rows", async () => {
    await setUp();
    const r = await viaHnswOnly("strict_order");
    expect(r.plan).toMatch(/Index Scan using chunks_embedding_hnsw_idx/);
    expect(r.count).toBe(8);
  });

  // Negative control: the same HNSW plan with iterative scans OFF returns fewer than 8 rows.
  it("with iterative scans OFF, the same HNSW query returns fewer than 8 rows", async () => {
    await setUp();
    const r = await viaHnswOnly("off");
    expect(r.plan).toMatch(/Index Scan using chunks_embedding_hnsw_idx/);
    expect(r.count).toBeLessThan(8);
  });
});

describe("Postgres rate limiter", () => {
  it("allows `limit` requests in a window, then refuses with a Retry-After in seconds", async () => {
    const limiter = new PgRateLimiter(pool, 3, 60);
    const results = [];
    for (let i = 0; i < 5; i += 1) results.push(await limiter.check("client-a"));
    expect(results.slice(0, 3)).toEqual([{ allowed: true }, { allowed: true }, { allowed: true }]);
    for (const r of results.slice(3)) {
      expect(r.allowed).toBe(false);
      if (!r.allowed) {
        expect(r.retryAfterSeconds).toBeGreaterThanOrEqual(1);
        expect(r.retryAfterSeconds).toBeLessThanOrEqual(60);
      }
    }
    // Another client has its own count.
    expect(await limiter.check("client-b")).toEqual({ allowed: true });
  });

  it("concurrent requests are counted exactly (atomic upsert)", async () => {
    const limiter = new PgRateLimiter(pool, 10, 60);
    const results = await Promise.all(Array.from({ length: 15 }, () => limiter.check("burst")));
    expect(results.filter((r) => r.allowed)).toHaveLength(10);
    const row = await pool.query<{ count: number }>("SELECT count FROM rate_limits WHERE client_key = 'burst'");
    expect(row.rows[0]!.count).toBe(15);
  });

  it("when the table is missing, the check throws a DbError with the real Postgres error in error.cause", async () => {
    const client = await pool.connect();
    try {
      await client.query("ALTER TABLE rate_limits RENAME TO rate_limits_hidden");
      const error = await new PgRateLimiter(pool, 3, 60).check("x").catch((e: unknown) => e);
      expect(error).toBeInstanceOf(DbError);
      expect((error as DbError).pgCode).toBe("42P01"); // undefined_table
      expect(((error as DbError).cause as { message: string }).message).toMatch(/rate_limits/);
    } finally {
      await client.query("ALTER TABLE rate_limits_hidden RENAME TO rate_limits");
      client.release();
    }
  });
});

describe("query logs in Postgres (Phase 3)", () => {
  const chatDeps = (threshold: number) => ({
    embedder: async () => new FakeEmbedder(),
    retriever: { retrieve: async () => [] as Awaited<ReturnType<typeof retrieve>> },
    provider: null,
    similarityThreshold: threshold,
  });

  it("writes one row per question (threshold refusal: no model, 0 tokens, cost 0)", async () => {
    await pool.query("TRUNCATE query_logs");
    const prices = { offpeak: { inputPerMtok: 0.15, cacheHitPerMtok: 0.003, outputPerMtok: 0.6 }, peak: { inputPerMtok: 0.3, cacheHitPerMtok: 0.006, outputPerMtok: 1.2 }, peakWindows: [] };
    const result = await runChat(
      { chat: chatDeps(0.5), logger: new PgQueryLogger(pool), prices },
      chatBodySchema.parse({ question: "Anything?" }),
      { source: "eval", runId: "test-run", config: "structure-k3", clientKey: null },
    );
    expect(result.ok).toBe(true);
    const rows = await pool.query("SELECT source, run_id, config, refused, refusal_reason, prompt_tokens, cost_usd, peak FROM query_logs");
    expect(rows.rows).toEqual([
      { source: "eval", run_id: "test-run", config: "structure-k3", refused: true, refusal_reason: "threshold", prompt_tokens: 0, cost_usd: "0.00000000", peak: false },
    ]);
  });

  it("an invalid row is refused by Postgres with the real error in error.cause (check_violation)", async () => {
    const logger = new PgQueryLogger(pool);
    const error = await logger
      .write({ source: "api", runId: null, config: null, question: "q", retrieval: "vector", strategy: "structure", k: 3, filters: { includeTestDocuments: false }, retrieved: [], citedChunkIds: [], answer: null, refused: true, refusalReason: "nonsense" as never, flagged: false, answerModel: null, retrievalMs: null, modelMs: null, totalMs: 1, promptTokens: 0, completionTokens: 0, cacheHitTokens: 0, cacheMissTokens: 0, peak: false, costUsd: 0, errorCode: null, clientKey: null })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DbError);
    expect((error as DbError).pgCode).toBe("23514");
  });

  it("when the table is missing, the answer is still returned and only the Postgres code is reported", async () => {
    const messages: string[] = [];
    const client = await pool.connect();
    try {
      await client.query("ALTER TABLE query_logs RENAME TO query_logs_hidden");
      const result = await runChat(
        { chat: chatDeps(0.5), logger: new PgQueryLogger(pool), prices: null, logError: (m) => messages.push(m) },
        chatBodySchema.parse({ question: "A private question" }),
        { source: "api", runId: null, config: null, clientKey: null },
      );
      expect(result.ok).toBe(true);
      expect(messages).toEqual(["Query log not written (Postgres error code: 42P01)"]);
    } finally {
      await client.query("ALTER TABLE query_logs_hidden RENAME TO query_logs");
      client.release();
    }
  });
});

describe("hybrid search (real Postgres, Phase 5A)", () => {
  async function addChunk(documentId: number, c: { label: string; refs: string[]; instrument: string; text: string; vector: number[]; strategy?: string }) {
    await pool.query(
      `INSERT INTO chunks (document_id, strategy, ordinal, citation_label, text, token_count, content_hash, embedding, metadata)
       VALUES ($1, $2, 0, $3, $4, 10, md5($3 || $4), $5::vector, $6)`,
      [documentId, c.strategy ?? "structure", c.label, c.text, toVectorLiteral(c.vector), JSON.stringify({ refs: c.refs, instrument: c.instrument, heading: `Heading of ${c.label}` })],
    );
  }
  const EA = "Evidence Act 2011";
  const RULES = "Matrimonial Causes Rules";

  async function setUp() {
    const ea = await addDocument("Evidence Act 2011", "evidence", 2011);
    for (let n = 1; n <= 20; n += 1) {
      // s.17 is the FURTHEST from the question vector, so vector search ranks it last.
      const v = n === 17 ? vec(0, 0.9) : vec(0, n / 100);
      await addChunk(ea, { label: `${EA}, s.${n}`, refs: [`s.${n}`], instrument: EA, text: `Provision number ${n} about judicial matters.`, vector: v });
    }
    const rules = await addDocument("Matrimonial Causes Act", "family", 1970);
    await addChunk(rules, { label: `${RULES}, Order V r.15`, refs: ["Order V r.15"], instrument: RULES, text: "Petition contents.", vector: vec(0, 0.95) });
    await addChunk(rules, { label: `${RULES}, Order VI r.15`, refs: ["Order VI r.15"], instrument: RULES, text: "Service of documents.", vector: vec(0, 0.3) });
    await addChunk(rules, { label: `${RULES}, Order V r.16`, refs: ["Order V r.16"], instrument: RULES, text: "Petition grounds.", vector: vec(0, 0.2) });
    const test = await addDocument("Injection test (fictional)", "test", 2026, true);
    await addChunk(test, { label: "Injection test (fictional), Note", refs: ["s.17"], instrument: EA, text: "Fictional note.", vector: vec(0, 0.001) });
  }
  const run = (question: string, mode: "vector" | "hybrid", filters: object = {}, k = 3) =>
    new PgRetriever(pool).retrieve({ embedding: vec(0), strategy: "structure", k, filters: filtersSchema.parse(filters), mode, queryText: question });

  it("the generated search_tsv column and its GIN index exist", async () => {
    const col = await pool.query(`SELECT is_generated FROM information_schema.columns WHERE table_name = 'chunks' AND column_name = 'search_tsv'`);
    expect(col.rows[0]?.is_generated).toBe("ALWAYS");
    const idx = await pool.query(`SELECT indexdef FROM pg_indexes WHERE indexname = 'chunks_search_tsv_idx'`);
    expect(idx.rows[0]?.indexdef).toMatch(/USING gin \(search_tsv\)/);
  });

  it('"section 17 of the Evidence Act": s.17 is rank 1 in hybrid mode', async () => {
    await setUp();
    const rows = await run("What does section 17 of the Evidence Act say?", "hybrid");
    expect(rows[0]!.label).toBe(`${EA}, s.17`);
    expect(rows[0]!.hybrid).toMatchObject({ refMatch: true });
  });

  // Negative control: the same question in vector mode does not find s.17 first.
  it('"section 17 of the Evidence Act": vector mode does NOT put s.17 first', async () => {
    await setUp();
    const rows = await run("What does section 17 of the Evidence Act say?", "vector");
    expect(rows[0]!.label).not.toBe(`${EA}, s.17`);
    expect(rows.map((r) => r.label)).not.toContain(`${EA}, s.17`);
  });

  it('"rule 15 of Order V" retrieves Order V r.15 first (not Order VI r.15 or Order V r.16)', async () => {
    await setUp();
    const rows = await run("What does rule 15 of Order V require?", "hybrid");
    expect(rows[0]!.label).toBe(`${RULES}, Order V r.15`);
    expect(rows.filter((r) => r.hybrid?.refMatch).map((r) => r.label)).toEqual([`${RULES}, Order V r.15`]);
  });

  it('"rule 15" without an Order matches rule 15 in every Order', async () => {
    await setUp();
    const rows = await run("What does rule 15 say?", "hybrid");
    expect(rows.filter((r) => r.hybrid?.refMatch).map((r) => r.label).sort()).toEqual([`${RULES}, Order V r.15`, `${RULES}, Order VI r.15`]);
  });

  it("a question with no reference: k chunks, none pinned, the nearest chunk still included", async () => {
    await setUp();
    const rows = await run("Which provisions deal with judicial matters?", "hybrid");
    expect(rows).toHaveLength(3);
    expect(rows.every((r) => r.hybrid?.refMatch === false)).toBe(true);
    expect(rows.map((r) => r.label)).toContain(`${EA}, s.1`); // vector rank 1
    expect(rows.every((r) => r.score > 0)).toBe(true); // every chunk keeps its vector similarity
  });

  it("filters apply to the keyword leg too: a category filter removes the Evidence Act s.17 match", async () => {
    await setUp();
    const rows = await run("What does section 17 of the Evidence Act say?", "hybrid", { categories: ["family"] });
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.documentTitle === "Matrimonial Causes Act")).toBe(true);
  });

  it("test documents are excluded from the keyword leg unless asked for", async () => {
    await setUp();
    const byDefault = await run("What does section 17 of the Evidence Act say?", "hybrid", {}, 5);
    expect(byDefault.some((r) => r.isTest)).toBe(false);
    const included = await run("What does section 17 of the Evidence Act say?", "hybrid", { includeTestDocuments: true }, 5);
    expect(included.some((r) => r.isTest && r.hybrid?.refMatch)).toBe(true);
  });

  it("chunks found only by keyword still carry their real vector similarity", async () => {
    await setUp();
    const rows = await run("What does section 17 of the Evidence Act say?", "hybrid");
    const s17 = rows.find((r) => r.label === `${EA}, s.17`)!;
    expect(s17.hybrid?.vecRank === null || s17.hybrid!.vecRank! > 3).toBe(true);
    expect(s17.score).toBeCloseTo(1 / Math.hypot(1, 0.9), 5); // cosine similarity of vec(0, 0.9) with vec(0)
  });
});
