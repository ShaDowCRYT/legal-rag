import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { DbError, PG_UNIQUE_VIOLATION } from "./errors.js";
import { runMigrations } from "./migrate.js";
import { query } from "./pool.js";
import { resetTables, testPool } from "../test/testDb.js";

const pool = testPool();
afterAll(() => pool.end());
beforeEach(() => resetTables(pool));

describe("schema and migrations (real Postgres)", () => {
  it("running the migrations again applies nothing", async () => {
    const second = await runMigrations(pool);
    expect(second.applied).toEqual([]);
    expect(second.skipped).toEqual(["001_init.sql", "002_rate_limits.sql", "003_query_logs_v2.sql", "004_hybrid_search.sql", "005_smoke_source.sql"]);
  });

  it("creates every table, and an HNSW index with vector_cosine_ops on chunks.embedding", async () => {
    const tables = await pool.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name`,
    );
    expect(tables.rows.map((r) => r.table_name)).toEqual(
      expect.arrayContaining(["chunks", "documents", "embedding_cache", "ingestion_jobs", "query_logs", "schema_migrations"]),
    );
    const index = await pool.query<{ indexdef: string }>(
      `SELECT indexdef FROM pg_indexes WHERE indexname = 'chunks_embedding_hnsw_idx'`,
    );
    expect(index.rows[0]?.indexdef).toMatch(/USING hnsw \(embedding vector_cosine_ops\)/);
    expect(index.rows[0]?.indexdef).toMatch(/m='16'.*ef_construction='64'/);
  });

  it("a duplicate document hash fails with the real Postgres error kept in error.cause", async () => {
    const insert = () =>
      query(pool, "inserting a document", `INSERT INTO documents (title, source_path, content_hash, date, category) VALUES ('t', 'p', 'same-hash', 2011, 'c')`);
    await insert();
    const error = await insert().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DbError);
    expect((error as DbError).message).toBe("Database error while inserting a document");
    expect((error as DbError).pgCode).toBe(PG_UNIQUE_VIOLATION);
    const cause = (error as DbError).cause as { code: string; constraint: string; detail: string };
    expect(cause.code).toBe("23505");
    expect(cause.constraint).toBe("documents_content_hash_key");
  });

  it("chunks reject a token_count above 512 (database-level safety net)", async () => {
    const doc = await pool.query<{ id: string }>(
      `INSERT INTO documents (title, source_path, content_hash, date, category) VALUES ('t', 'p', 'h', 2011, 'c') RETURNING id`,
    );
    const error = await query(
      pool,
      "inserting a chunk",
      `INSERT INTO chunks (document_id, strategy, ordinal, citation_label, text, token_count, content_hash)
       VALUES ($1, 'fixed', 0, 'Evidence Act 2011, s.1', 'x', 513, 'h')`,
      [doc.rows[0]!.id],
    ).catch((e: unknown) => e);
    expect((error as DbError).pgCode).toBe("23514"); // check_violation
  });
});
