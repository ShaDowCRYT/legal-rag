// Ingestion proof for legal-rag. Run after an ingestion, from the repo root:
//   node scripts/ingest-report.mjs                                  (local database, localhost:5442)
//   node scripts/ingest-report.mjs --neon --expect-chunks 1275      (Neon: set $env:DATABASE_URL first)
// --expect-chunks N: FAIL unless the total number of chunks is exactly N (1,275 locally).
// Reads the database and prints, per document and strategy:
// pages, chunks, max/average tokens, split sections, ToC lines skipped, hyphens
// normalised, headers/footers removed, and chunks per instrument.
// FAIL if any chunk is over 512 tokens (recounted here with the model's own
// tokenizer), has no instrument in its label, comes from a table of contents,
// or has no embedding. Then prints the full text of chosen chunks to check by hand.
// It never prints the DATABASE_URL.

import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { databaseTarget } from "./lib/target.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const envFile = path.join(root, ".env");
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);
const require = createRequire(path.join(root, "server", "package.json"));
const pg = require("pg");

const MAX_TOKENS = 512;
const INSTRUMENT_GROUPS = {
  "evidence-act": "Evidence Act",
  "mca-act": "MCA Act",
  "mca-schedules": "MCA Schedules",
  "mca-rules": "MCA Rules",
  "mca-rules-schedules": "MCA Rules (forms and fees schedules)",
  test: "Test documents",
};

const failures = [];
const fail = (message) => failures.push(message);

let target;
try {
  target = databaseTarget();
} catch (error) {
  console.log(`FAIL  ${error.message}`);
  process.exit(1);
}
const e = process.argv.indexOf("--expect-chunks");
const expectChunks = e >= 0 ? Number(process.argv[e + 1]) : null;
if (e >= 0 && !Number.isInteger(expectChunks)) {
  console.log("FAIL  --expect-chunks needs a whole number, e.g. --expect-chunks 1275");
  process.exit(1);
}
console.log(`Target: ${target.label}`);

const db = new pg.Client({ connectionString: target.url });
await db.connect();

const { AutoTokenizer, env: hfEnv } = await import(
  pathToFileURL(require.resolve("@huggingface/transformers")).href
);
hfEnv.cacheDir = path.resolve(root, process.env.MODEL_CACHE_DIR || ".model-cache");
const model = process.env.EMBEDDING_MODEL || "Snowflake/snowflake-arctic-embed-s";
const tokenizer = await AutoTokenizer.from_pretrained(model);

try {
  const docs = (
    await db.query(
      `SELECT id, title, source_path, is_test, category, date, stats FROM documents ORDER BY is_test, source_path`,
    )
  ).rows;
  if (docs.length === 0) fail("no documents in the database (run an ingestion first)");
  console.log(`Embedding model (for token counts): ${model}`);
  console.log(`Documents: ${docs.length}`);

  let totalChunks = 0;
  for (const doc of docs) {
    const s = doc.stats;
    console.log("");
    console.log(`=== ${doc.title} (${doc.source_path}) id=${doc.id} category=${doc.category} date=${doc.date} test=${doc.is_test}`);
    console.log(`  pages: ${s.pageCount ?? "n/a (Markdown)"}   lines loaded: ${s.linesLoaded}   provisions found: ${s.provisions}`);
    console.log(`  ToC lines skipped: ${s.tocLinesSkipped}   ranges: ${s.tocRanges.map((r) => `${r.start}-${r.end}`).join(", ") || "none"}`);
    const h = s.hyphens;
    console.log(
      `  hyphens normalised: U+2010/2011/2012 ${h.changed.unicodeHyphens}, en dash in word ${h.changed.enDashesInWords}, soft ${h.changed.softHyphens}, line-break joins ${h.changed.lineBreaksJoined} (kept hyphen in ${h.changed.joinedKeepingHyphen})`,
    );
    console.log(
      `    before: ${JSON.stringify(h.before)}\n    after:  ${JSON.stringify(h.after)}`,
    );
    const removed = s.headersFootersRemoved;
    console.log(
      `  headers/footers removed: ${removed.length === 0 ? "none found" : removed.map((r) => `"${r.text}" x${r.times}`).join("; ")}`,
    );
    const formHeaders = s.skippedRanges.filter((r) => r.reason === "form continuation header").length;
    if (formHeaders > 0) console.log(`  form continuation headers removed ("FORM n - continued"): ${formHeaders}`);
    console.log(`  dotted blanks collapsed: ${s.dotLeadersCollapsed}`);
    const otherSkips = {};
    for (const r of s.skippedRanges) {
      if (r.reason.startsWith("table of contents") || r.reason === "form continuation header") continue;
      otherSkips[r.reason] = (otherSkips[r.reason] ?? 0) + (r.end - r.start + 1);
    }
    console.log(`  other lines skipped (not law text): ${JSON.stringify(otherSkips)}`);
    console.log(`  parser anomalies: ${s.anomalies.length === 0 ? "none" : ""}`);
    for (const a of s.anomalies) console.log(`    - ${a}`);

    for (const strategy of ["fixed", "structure"]) {
      const rows = (
        await db.query(
          `SELECT id, citation_label, text, token_count, embedding IS NULL AS no_embedding, metadata
             FROM chunks WHERE document_id = $1 AND strategy = $2 ORDER BY ordinal`,
          [doc.id, strategy],
        )
      ).rows;
      totalChunks += rows.length;
      let max = 0;
      let sum = 0;
      let overLimit = 0;
      let mismatched = 0;
      let noInstrument = 0;
      let fromToc = 0;
      let noEmbedding = 0;
      const byGroup = {};
      const splitRefs = new Set();
      for (const c of rows) {
        const recount = tokenizer.encode(c.text).length;
        if (recount !== c.token_count) mismatched += 1;
        max = Math.max(max, recount);
        sum += recount;
        if (recount > MAX_TOKENS) overLimit += 1;
        const instrument = c.metadata.instrument;
        if (!instrument || !c.citation_label.startsWith(`${instrument}, `)) noInstrument += 1;
        // Exact source lines of the chunk (runs of consecutive line numbers) against the ToC ranges.
        const runs = c.metadata.lineRuns;
        if (!Array.isArray(runs) || runs.length === 0) fail(`chunk ${c.id} has no lineRuns metadata`);
        if ((runs ?? []).some(([a, b]) => s.tocRanges.some((r) => a <= r.end && b >= r.start))) fromToc += 1;
        if (c.no_embedding) noEmbedding += 1;
        byGroup[c.metadata.group] = (byGroup[c.metadata.group] ?? 0) + 1;
        if (c.metadata.split) splitRefs.add(c.metadata.refs[0]);
      }
      const avg = rows.length ? (sum / rows.length).toFixed(1) : "0";
      console.log(
        `  [${strategy}] chunks ${rows.length}; max tokens ${max}; average tokens ${avg}; split sections ${strategy === "structure" ? splitRefs.size : "n/a"}`,
      );
      console.log(
        `    per instrument: ${Object.entries(byGroup).map(([g, n]) => `${INSTRUMENT_GROUPS[g] ?? g} ${n}`).join("; ")}`,
      );
      console.log(
        `    checks: over ${MAX_TOKENS} tokens ${overLimit}; stored count differs from recount ${mismatched}; label without instrument ${noInstrument}; from a table of contents ${fromToc}; no embedding ${noEmbedding}`,
      );
      if (rows.length === 0) fail(`${doc.source_path} [${strategy}]: no chunks`);
      if (overLimit) fail(`${doc.source_path} [${strategy}]: ${overLimit} chunk(s) over ${MAX_TOKENS} tokens`);
      if (mismatched) fail(`${doc.source_path} [${strategy}]: ${mismatched} stored token count(s) differ from the tokenizer`);
      if (noInstrument) fail(`${doc.source_path} [${strategy}]: ${noInstrument} label(s) without an instrument`);
      if (fromToc) fail(`${doc.source_path} [${strategy}]: ${fromToc} chunk(s) from a table of contents`);
      if (noEmbedding) fail(`${doc.source_path} [${strategy}]: ${noEmbedding} chunk(s) without an embedding`);
    }
  }

  const cache = (await db.query(`SELECT count(*)::int AS n, array_agg(DISTINCT model) AS models FROM embedding_cache`)).rows[0];
  console.log("");
  console.log(`Total chunks: ${totalChunks}   embedding_cache rows: ${cache.n}   models: ${JSON.stringify(cache.models)}`);
  if (expectChunks !== null) {
    console.log(`Expected chunks: ${expectChunks} -> ${totalChunks === expectChunks ? "same" : "DIFFERENT"}`);
    if (totalChunks !== expectChunks) fail(`total chunks ${totalChunks}, expected ${expectChunks}`);
  }

  // Full text of chosen structure-aware chunks, to check against the Acts by hand.
  const show = [
    ["Evidence Act 2011, s.84", "citation_label = $1"],
    ["Evidence Act 2011, s.135", "citation_label = $1"],
    ["Matrimonial Causes Act, s.15", "citation_label = $1"],
    ["Matrimonial Causes Act, s.30", "citation_label = $1"],
    ["Matrimonial Causes Rules, Order V r.15", "citation_label = $1"],
  ];
  for (const [label, where] of show) {
    const rows = (await db.query(`SELECT citation_label, page, token_count, text FROM chunks WHERE strategy = 'structure' AND ${where} ORDER BY ordinal`, [label])).rows;
    if (rows.length === 0) fail(`no structure-aware chunk labelled "${label}"`);
    for (const r of rows) printChunk(r);
  }
  const testRows = (
    await db.query(
      `SELECT c.citation_label, c.page, c.token_count, c.text FROM chunks c JOIN documents d ON d.id = c.document_id
        WHERE d.is_test AND c.strategy = 'structure' ORDER BY c.ordinal`,
    )
  ).rows;
  if (testRows.length === 0) fail("no chunks from the injection test file");
  for (const r of testRows) printChunk(r);
} finally {
  await db.end();
}

function printChunk(r) {
  console.log("");
  console.log(`----- ${r.citation_label}  (page ${r.page ?? "n/a"}, ${r.token_count} tokens) -----`);
  console.log(r.text);
}

console.log("");
if (failures.length === 0) {
  console.log(`PASS  ingest-report (${target.label}): ${expectChunks !== null ? `${expectChunks} chunks as expected; ` : ""}every chunk fits 512 tokens, has an instrument in its label, comes from law text (not a ToC) and has an embedding`);
} else {
  for (const f of failures) console.log(`FAIL  ${f}`);
  process.exitCode = 1;
}
