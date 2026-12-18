import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { resetTables, testPool } from "../test/testDb.js";
import { claimNextJob, PgJobStore, runJob, type IngestionDeps } from "./jobs.js";
import { FakeEmbedder, FakeTokenCounter } from "./model.js";
import { prepareDocument } from "./prepare.js";
import { storeDocument } from "./store.js";
import type { ReadyEntry } from "./manifest.js";

// Real Postgres (legalrag_test), fake tokenizer and fake embedder.

const pool = testPool();
afterAll(() => pool.end());
beforeEach(() => resetTables(pool));

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "legalrag-test-"));
const OPTIONS = { chunkSizeTokens: 60, chunkOverlapTokens: 10 };

const SMALL_DOC = `FICTIONAL TEST FILE. Not law.
## First topic
${"Alpha words about the first topic. ".repeat(8)}
## Second topic
${"Beta words about the second topic. ".repeat(8)}
## Third topic
${"Gamma words about the third topic. ".repeat(8)}`;

function writeDoc(name: string, text: string): ReadyEntry {
  const file = path.join(dir, name);
  fs.writeFileSync(file, text);
  return { file, title: "Small test doc", category: "test", date: 2026, is_test: true, structure: "markdown" };
}

async function counts() {
  const r = await pool.query<{ documents: string; chunks: string; cache: string }>(
    `SELECT (SELECT count(*) FROM documents) AS documents, (SELECT count(*) FROM chunks) AS chunks,
            (SELECT count(*) FROM embedding_cache) AS cache`,
  );
  const row = r.rows[0]!;
  return { documents: Number(row.documents), chunks: Number(row.chunks), cache: Number(row.cache) };
}

describe("no duplicates and the embedding cache", () => {
  it("re-ingesting an unchanged document creates no new rows and embeds nothing", async () => {
    const entry = writeDoc("unchanged.md", SMALL_DOC);
    const counter = new FakeTokenCounter();
    const embedder = new FakeEmbedder();

    const first = await storeDocument(pool, await prepareDocument(entry, counter, OPTIONS), embedder);
    expect(first.status).toBe("new");
    expect(first.newEmbeddings).toBe(first.chunks);
    const afterFirst = await counts();
    expect(afterFirst).toEqual({ documents: 1, chunks: first.chunks, cache: first.chunks });

    const second = await storeDocument(pool, await prepareDocument(entry, counter, OPTIONS), embedder);
    expect(second).toMatchObject({ status: "unchanged", newChunks: 0, newEmbeddings: 0, cacheHits: first.chunks });
    expect(await counts()).toEqual(afterFirst);
    expect(embedder.embeddedTexts).toBe(first.chunks); // nothing embedded the second time
  });

  // Negative control: one changed character must be noticed.
  it("changing one character creates a new document row and new embeddings only for the changed chunks", async () => {
    const counter = new FakeTokenCounter();
    const embedder = new FakeEmbedder();
    const entry = writeDoc("changing.md", SMALL_DOC);
    const original = await prepareDocument(entry, counter, OPTIONS);
    const first = await storeDocument(pool, original, embedder);

    writeDoc("changing.md", SMALL_DOC.replace("Gamma words about the third topic.", "Gamma words about the third topik."));
    const changed = await prepareDocument(entry, counter, OPTIONS);
    const oldTexts = new Set(original.chunks.map((c) => c.text));
    const changedChunks = changed.chunks.filter((c) => !oldTexts.has(c.text)).length;
    expect(changedChunks).toBeGreaterThan(0);
    expect(changedChunks).toBeLessThan(changed.chunks.length);

    const second = await storeDocument(pool, changed, embedder);
    expect(second.status).toBe("new");
    expect(second.documentId).not.toBe(first.documentId);
    expect(second.newEmbeddings).toBe(changedChunks);
    expect(second.cacheHits).toBe(changed.chunks.length - changedChunks);
    expect(second.replacedDocuments).toBe(1); // the old version of the same file is removed
    const docs = await pool.query<{ id: string }>("SELECT id FROM documents");
    expect(docs.rows.map((r) => Number(r.id))).toEqual([second.documentId]);
  });

  it("re-ingesting fills a chunk whose embedding went missing (SQL cache key matches the code's)", async () => {
    const entry = writeDoc("repair.md", SMALL_DOC);
    const counter = new FakeTokenCounter();
    const embedder = new FakeEmbedder();
    await storeDocument(pool, await prepareDocument(entry, counter, OPTIONS), embedder);
    await pool.query("UPDATE chunks SET embedding = NULL WHERE ordinal = 0");
    expect((await pool.query("SELECT 1 FROM chunks WHERE embedding IS NULL")).rowCount).toBeGreaterThan(0);
    const again = await storeDocument(pool, await prepareDocument(entry, counter, OPTIONS), embedder);
    expect(again.status).toBe("unchanged");
    expect((await pool.query("SELECT 1 FROM chunks WHERE embedding IS NULL")).rowCount).toBe(0);
  });

  it("same file with a new title: chunks are replaced (rechunked), unchanged texts come from the cache", async () => {
    const counter = new FakeTokenCounter();
    const embedder = new FakeEmbedder();
    const entry = writeDoc("retitle.md", SMALL_DOC);
    const first = await storeDocument(pool, await prepareDocument(entry, counter, OPTIONS), embedder);
    const renamed = await prepareDocument({ ...entry, title: "Renamed test doc" }, counter, OPTIONS);
    const second = await storeDocument(pool, renamed, embedder);
    expect(second.status).toBe("rechunked");
    expect(second.documentId).toBe(first.documentId);
    const labels = await pool.query<{ citation_label: string }>("SELECT DISTINCT citation_label FROM chunks");
    expect(labels.rows.every((r) => r.citation_label.startsWith("Renamed test doc, "))).toBe(true);
    // Fixed-size chunk texts do not contain the title, so they are cache hits.
    expect(second.cacheHits).toBeGreaterThan(0);
    expect((await counts()).documents).toBe(1);
  });

  it("stores documents without the query prefix, with the model name in the cache", async () => {
    const entry = writeDoc("prefix.md", SMALL_DOC);
    await storeDocument(pool, await prepareDocument(entry, new FakeTokenCounter(), OPTIONS), new FakeEmbedder());
    const r = await pool.query<{ n: string; models: string[] }>(
      `SELECT count(*) AS n, array_agg(DISTINCT model) AS models FROM embedding_cache`,
    );
    expect(r.rows[0]!.models).toEqual(["fake-embedder"]);
    const prefixed = await pool.query(`SELECT 1 FROM chunks WHERE text LIKE 'Represent this sentence%'`);
    expect(prefixed.rowCount).toBe(0);
    const missing = await pool.query(`SELECT 1 FROM chunks WHERE embedding IS NULL`);
    expect(missing.rowCount).toBe(0);
  });
});

describe("background ingestion jobs", () => {
  function deps(manifest: object): IngestionDeps {
    const manifestPath = path.join(dir, `manifest-${Math.random().toString(36).slice(2)}.json`);
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    const counter = new FakeTokenCounter();
    const embedder = new FakeEmbedder();
    return {
      manifestPath,
      ...OPTIONS,
      getTokenCounter: async () => counter,
      getEmbedder: async () => embedder,
    };
  }

  it("two workers claiming at the same time never get the same job (FOR UPDATE SKIP LOCKED)", async () => {
    const store = new PgJobStore(pool);
    const id = await store.create();
    const claims = await Promise.all([claimNextJob(pool), claimNextJob(pool), claimNextJob(pool)]);
    expect(claims.filter((c) => c === id)).toHaveLength(1);
    expect(claims.filter((c) => c === null)).toHaveLength(2);
    expect((await store.get(id))!.status).toBe("running");
  });

  it("a job runs to 'succeeded' and done reaches total", async () => {
    const entry = writeDoc("job.md", SMALL_DOC);
    const store = new PgJobStore(pool);
    const id = await store.create();
    expect(await claimNextJob(pool)).toBe(id);
    const job = await runJob(pool, id, deps({ documents: [{ ...entry, structure: "markdown" }] }));
    expect(job.status).toBe("succeeded");
    expect(job.total).toBeGreaterThan(0);
    expect(job.done).toBe(job.total);
    expect(job.error).toBeNull();
  });

  // Negative control: a manifest with TODO values must fail the job with a clear error.
  it("a job with TODO values in the manifest fails and stores its error", async () => {
    const entry = writeDoc("todo.md", SMALL_DOC);
    const store = new PgJobStore(pool);
    const id = await store.create();
    await claimNextJob(pool);
    const job = await runJob(pool, id, deps({ documents: [{ ...entry, title: "TODO" }] }));
    expect(job.status).toBe("failed");
    expect(job.error).toMatch(/still "TODO"/);
    expect(await counts()).toEqual({ documents: 0, chunks: 0, cache: 0 });
  });
});
