// Database proof for legal-rag. Run from the repo root:
//   node scripts/check-db.mjs            (local database on localhost:5442)
//   node scripts/check-db.mjs --neon     (Neon: set $env:DATABASE_URL to the Neon URL first)
// Enables pgvector, prints the Postgres and pgvector versions, then tests EVERY database
// feature legal-rag uses, on a temporary table that is rolled back (nothing is left behind):
//   1. vector(384)-style column and the <=> cosine distance;
//   2. an HNSW index with vector_cosine_ops (m = 16, ef_construction = 64);
//   3. SET LOCAL hnsw.iterative_scan = strict_order (iterative index scans, pgvector 0.8.0+);
//      negative control: a nonsense value must be REJECTED, which proves the setting really
//      exists (an unknown "hnsw.*" setting would be accepted silently as a placeholder);
//   4. full-text search: a generated tsvector column with the 'english' configuration, a GIN
//      index, @@ and ts_rank_cd (used by hybrid search).
// It never prints the DATABASE_URL or the password.

import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { databaseTarget } from "./lib/target.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const envFile = path.join(root, ".env");
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

// Use the pg package installed in server/.
const require = createRequire(path.join(root, "server", "package.json"));
const pg = require("pg");

const failures = [];
const check = (ok, message) => {
  console.log(`${ok ? "ok  " : "FAIL"}  ${message}`);
  if (!ok) failures.push(message);
};
const versionAtLeast = (v, min) => {
  const a = String(v).split(".").map(Number);
  const b = min.split(".").map(Number);
  for (let i = 0; i < 3; i += 1) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  return true;
};

let target;
try {
  target = databaseTarget();
} catch (error) {
  console.log(`FAIL  ${error.message}`);
  process.exit(1);
}
console.log(`Target: ${target.label}`);

const client = new pg.Client({ connectionString: target.url, connectionTimeoutMillis: 10_000 });
try {
  await client.connect();
  await client.query("CREATE EXTENSION IF NOT EXISTS vector");
  const server = (await client.query("SHOW server_version")).rows[0]?.server_version;
  const version = (await client.query("SELECT extversion FROM pg_extension WHERE extname = 'vector'")).rows[0]?.extversion;
  console.log(`Postgres version: ${server}`);
  console.log(`pgvector version: ${version ?? "(not installed)"}`);
  check(Boolean(version), "pgvector is installed");
  check(Boolean(version) && versionAtLeast(version, "0.8.0"), "pgvector is 0.8.0 or newer (needed for iterative index scans)");

  await client.query("BEGIN");
  try {
    await client.query(`CREATE TEMP TABLE legalrag_check (
      id int PRIMARY KEY,
      embedding vector(3),
      body text,
      tsv tsvector GENERATED ALWAYS AS (to_tsvector('english', body)) STORED
    ) ON COMMIT DROP`);
    await client.query(`INSERT INTO legalrag_check (id, embedding, body) VALUES
      (1, '[1,0,0]', 'Evidence Act 2011, s.17: a custom may be judicially noticed'),
      (2, '[0.9,0.1,0]', 'The petitioner deserted the respondent for one year'),
      (3, '[0,1,0]', 'Desertion for at least one year before the petition'),
      (4, '[0,0,1]', 'Rules of court about service of documents')`);

    const d = (await client.query("SELECT '[1,0,0]'::vector <=> '[0,1,0]'::vector AS d")).rows[0].d;
    check(Number(d) === 1, `cosine distance of two perpendicular vectors = ${d} (expected 1)`);

    await client.query("CREATE INDEX ON legalrag_check USING hnsw (embedding vector_cosine_ops) WITH (m = 16, ef_construction = 64)");
    check(true, "HNSW index with vector_cosine_ops (m = 16, ef_construction = 64) created");

    await client.query("SET LOCAL hnsw.iterative_scan = strict_order");
    const setting = (await client.query("SHOW hnsw.iterative_scan")).rows[0]["hnsw.iterative_scan"];
    check(setting === "strict_order", `SET LOCAL hnsw.iterative_scan = strict_order -> ${setting}`);
    await client.query("SET LOCAL enable_seqscan = off");
    const plan = (await client.query("EXPLAIN SELECT id FROM legalrag_check ORDER BY embedding <=> '[1,0,0]' LIMIT 2")).rows
      .map((r) => r["QUERY PLAN"]).join(" ");
    check(/Index Scan using .*hnsw|legalrag_check_embedding_idx/.test(plan), "the HNSW index is used for ORDER BY embedding <=> ... LIMIT");
    const nearest = (await client.query("SELECT id FROM legalrag_check ORDER BY embedding <=> '[1,0,0]' LIMIT 2")).rows.map((r) => r.id);
    check(nearest.join(",") === "1,2", `nearest two to [1,0,0] through the index: ${nearest.join(", ")} (expected 1, 2)`);
    await client.query("RESET enable_seqscan");

    // Negative control: an invalid value must be rejected by pgvector. pgvector's code is
    // already loaded in this connection (the queries above used vector), so the setting is
    // real here; before pgvector loads, Postgres only stores "hnsw.*" as a placeholder.
    await client.query("SAVEPOINT bad_value");
    let rejected = false;
    try {
      await client.query("SET LOCAL hnsw.iterative_scan = nonsense_value");
    } catch {
      rejected = true;
    }
    await client.query("ROLLBACK TO SAVEPOINT bad_value");
    check(rejected, "negative control: SET LOCAL hnsw.iterative_scan = nonsense_value is rejected (the setting is real)");

    await client.query("CREATE INDEX ON legalrag_check USING gin (tsv)");
    const tokens = (await client.query("SELECT tsvector_to_array(to_tsvector('english', 's.17 deserted desertion the')) AS t")).rows[0].t;
    check(tokens.includes("s.17") && tokens.includes("desert") && !tokens.includes("the"),
      `'english' config keeps s.17, stems deserted/desertion to desert, drops "the": ${JSON.stringify(tokens)}`);
    const fts = (await client.query(`SELECT id, ts_rank_cd(tsv, q) AS r FROM legalrag_check, to_tsquery('simple', 'desert | year') q
      WHERE tsv @@ q ORDER BY r DESC, id`)).rows;
    check(fts.map((r) => r.id).join(",") === "2,3", `full-text search (GIN, @@, ts_rank_cd) finds rows ${fts.map((r) => r.id).join(", ")} (expected 2, 3)`);
  } finally {
    await client.query("ROLLBACK");
  }

  // The order retrieve.ts uses on a FRESH pool connection: SET LOCAL first (pgvector may not
  // be loaded yet, so Postgres stores it as a placeholder), then the first vector query loads
  // pgvector, which must apply the value. relaxed_order is used here because it is NOT the
  // default in any pgvector version (0.8.x: off; 1.0: strict_order), so this check fails if
  // the SET is lost.
  const fresh = new pg.Client({ connectionString: target.url, connectionTimeoutMillis: 10_000 });
  await fresh.connect();
  try {
    await fresh.query("BEGIN");
    await fresh.query("SET LOCAL hnsw.iterative_scan = relaxed_order");
    await fresh.query("SELECT '[1,0,0]'::vector <=> '[0,1,0]'::vector");
    const applied = (await fresh.query("SHOW hnsw.iterative_scan")).rows[0]["hnsw.iterative_scan"];
    check(applied === "relaxed_order", `fresh connection, SET LOCAL before the first vector query is applied: iterative_scan = ${applied} (expected relaxed_order)`);
    await fresh.query("ROLLBACK");
  } finally {
    await fresh.end().catch(() => {});
  }
} catch (error) {
  // The Postgres error code and message only, never the connection string.
  failures.push("database error");
  console.log(`FAIL  Database error: ${error.code ?? ""} ${error.message}`.trim());
} finally {
  await client.end().catch(() => {});
}

console.log("");
if (failures.length === 0) {
  console.log(`PASS  check-db: ${target.label} supports everything legal-rag uses (pgvector, HNSW cosine, iterative scans, full-text search)`);
} else {
  console.log(`FAIL  check-db: ${failures.length} check(s) failed on ${target.label}`);
  process.exitCode = 1;
}
