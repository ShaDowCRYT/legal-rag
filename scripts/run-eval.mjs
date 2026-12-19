// Evaluation runner. Run from the repo root. Examples:
//   node scripts/run-eval.mjs --dry-run                                  (Phase 4 set, fake answer model, free)
//   node scripts/run-eval.mjs --run-id eval-1 --yes                      (FULL run: 5 configurations x 30 questions, paid)
//   node scripts/run-eval.mjs --run-id proof-1 --configs main --only EA-03,MCA-04,UN-01 --yes
//   node scripts/run-eval.mjs --run-id eval-hybrid-1 --configs hybrid --carry-marks-from eval-final-1 --yes
// Options:
//   --run-id <id>      results go to eval/results/<id>/; the SAME id resumes a stopped run
//   --configs <list>   main | injection | hybrid | all | comma list of ids (fixed-k3, fixed-k8,
//                      structure-k3, structure-k8, injection-structure-k3, hybrid-fixed-k3,
//                      hybrid-fixed-k8, hybrid-structure-k3, hybrid-structure-k8).
//                      Without --configs: main + injection (the Phase 4 set, vector search).
//   --carry-marks-from <run-id>  copy your marks from an older run where the result is identical
//                      (same question, strategy, k; exact same answer text and cited labels)
//   --only <ids>       comma list of question ids
//   --dry-run          fake answer model, cost 0 (retrieval is real)
//   --yes              needed before any PAID call (the estimate is printed first)
//   --allow-peak       allow paid calls in DeepSeek peak hours
// Every call goes through the same code as POST /v1/chat (source "eval", this run id)
// and writes a query_logs row. One request at a time; 429 / 5xx / timeouts are retried
// up to 3 times with backoff.

import fs from "node:fs";
import path from "node:path";
import { assertLocalDatabase, importServer, root } from "./lib/server.mjs";

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const value = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const dryRun = flag("--dry-run");
const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
const runId = value("--run-id") ?? `${dryRun ? "dry" : "eval"}-${stamp}`;
if (!/^[A-Za-z0-9._-]{1,60}$/.test(runId)) {
  console.log("FAIL  --run-id may only use letters, digits, . _ -");
  process.exit(1);
}

const banner = (text) => {
  const line = "#".repeat(text.length + 8);
  console.log(`\n${line}\n### ${text} ###\n${line}\n`);
};

const { loadEnv } = await importServer("src/config/env.ts");
const env = loadEnv(process.env);
const { loadQuestions, questionCounts } = await importServer("src/eval/questions.ts");
const runner = await importServer("src/eval/runner.ts");
const { DRAFT_BANNER, isDraft, pendingWork, readRecords, runEval, selectConfigs, writeOutputs } = runner;

// 1. Questions: validate (stop if invalid) and count.
let questions;
try {
  questions = loadQuestions(path.join(root, "eval", "questions.json"));
} catch (error) {
  console.log(`FAIL  ${error.message}`);
  process.exit(1);
}
const counts = questionCounts(questions);
console.log(`Questions file: ${counts.total} questions (answerable ${counts.answerable}, unanswerable ${counts.unanswerable}); verified ${counts.verified}, unverified ${counts.unverified}`);
const only = value("--only");
if (only) {
  const ids = only.split(",").map((s) => s.trim()).filter(Boolean);
  const unknown = ids.filter((id) => !questions.some((q) => q.id === id));
  if (unknown.length) {
    console.log(`FAIL  unknown question id(s): ${unknown.join(", ")}`);
    process.exit(1);
  }
  questions = questions.filter((q) => ids.includes(q.id));
}

// 2. Configurations.
const configArg = value("--configs");
const configs = selectConfigs(configArg);
if (configs.length === 0) {
  console.log(`FAIL  no configuration matches --configs ${configArg}`);
  process.exit(1);
}

// Carried marks: the older run must exist and have a marking.csv (checked before any call).
const carryFrom = value("--carry-marks-from");
if (carryFrom !== undefined) {
  if (!/^[A-Za-z0-9._-]{1,60}$/.test(carryFrom) || carryFrom === runId) {
    console.log("FAIL  --carry-marks-from needs another run id (letters, digits, . _ -)");
    process.exit(1);
  }
  if (!fs.existsSync(path.join(root, "eval", "results", carryFrom, "marking.csv"))) {
    console.log(`FAIL  --carry-marks-from ${carryFrom}: eval/results/${carryFrom}/marking.csv not found`);
    process.exit(1);
  }
}

const outDir = path.join(root, "eval", "results", runId);
const done = readRecords(path.join(outDir, "results.jsonl"));
const work = pendingWork(questions, configs, done);
console.log(`Run id: ${runId}   mode: ${dryRun ? "DRY RUN (fake answer model, cost 0)" : "REAL (DeepSeek)"}`);
console.log(`Configurations: ${configs.map((c) => `${c.id} (${c.retrieval})`).join(", ")}`);
if (carryFrom) console.log(`Carry marks from: ${carryFrom}`);
console.log(`Questions: ${questions.map((q) => q.id).join(", ")}`);
console.log(`To do: ${work.length} (question x configuration); already done in this run: ${questions.length * configs.length - work.length}`);
if (isDraft(questions)) banner(DRAFT_BANNER);

// 3. Paid run: peak check, cost estimate, --yes.
const { isPeakTime } = await importServer("src/config/peakHours.ts");
const { pricesFromEnv } = await importServer("src/query/cost.ts");
const prices = pricesFromEnv(env);
if (!dryRun) {
  if (!prices) {
    console.log("FAIL  prices are not configured (PRICE_* and PRICE_PEAK_HOURS_UTC); cannot estimate or record cost");
    process.exit(1);
  }
  const peakNow = isPeakTime(new Date(), prices.peakWindows);
  console.log(`UTC now: ${new Date().toISOString().slice(0, 16).replace("T", " ")}   peak now: ${peakNow}`);
  if (peakNow && !flag("--allow-peak")) {
    console.log("STOPPED: it is DeepSeek peak time. Run again off-peak, or add --allow-peak.");
    process.exit(1);
  }
  // Estimate: at most one model call per (question, configuration); threshold refusals make none.
  // Assumed tokens per call: k=3 -> 600..1,600 prompt; k=8 -> 1,500..4,000 prompt; 10..400 completion.
  const low = work.reduce((s, w) => s + ((w.config.k <= 3 ? 600 : 1500) * prices.offpeak.cacheHitPerMtok + 10 * prices.offpeak.outputPerMtok) / 1e6, 0);
  const high = work.reduce((s, w) => s + ((w.config.k <= 3 ? 1600 : 4000) * prices.peak.inputPerMtok + 400 * prices.peak.outputPerMtok) / 1e6, 0);
  console.log(`Model calls: at most ${work.length} (fewer if some questions are refused below the similarity threshold)`);
  console.log(`Estimated cost: $${low.toFixed(4)} to $${high.toFixed(4)} (low: all prompt tokens cache hits, off-peak; high: no cache hits, peak prices)`);
  if (work.length > 0 && !flag("--yes")) {
    console.log("Not started. Add --yes to make these paid calls.");
    process.exit(0);
  }
}

// 4. Run.
const url = assertLocalDatabase();
const { createPool } = await importServer("src/db/pool.ts");
const { PgRetriever } = await importServer("src/query/retrieve.ts");
const { TransformersEmbedder } = await importServer("src/ingestion/model.ts");
const { FakeAnswerProvider } = await importServer("src/query/provider.ts");
const { PgQueryLogger } = await importServer("src/query/service.ts");
const { structureChunkBody } = await importServer("src/eval/coverage.ts");
const { realProvider } = await import("./lib/deepseek.mjs");

const pool = createPool(url);
const embedder = await TransformersEmbedder.create(env.EMBEDDING_MODEL, path.resolve(root, env.MODEL_CACHE_DIR ?? ".model-cache"));
const provider = dryRun ? new FakeAnswerProvider("Dry run: fake answer from the first source [1].") : await realProvider();
const zero = { inputPerMtok: 0, cacheHitPerMtok: 0, outputPerMtok: 0 };
const servicePrices = dryRun ? { peak: zero, offpeak: zero, peakWindows: prices?.peakWindows ?? [] } : prices;

const provisionCache = new Map();
async function provisionText(label) {
  if (!provisionCache.has(label)) {
    const { rows } = await pool.query(
      `SELECT c.text FROM chunks c JOIN documents d ON d.id = c.document_id
        WHERE c.strategy = 'structure' AND c.citation_label = $1 AND NOT d.is_test ORDER BY c.ordinal`,
      [label],
    );
    provisionCache.set(label, rows.length ? rows.map((r) => structureChunkBody(r.text)).join("\n") : null);
  }
  return provisionCache.get(label);
}

let outcome;
try {
  outcome = await runEval({
    runId,
    outDir,
    questions,
    configs,
    service: {
      chat: { embedder: async () => embedder, retriever: new PgRetriever(pool), provider, similarityThreshold: env.SIMILARITY_THRESHOLD, warn: () => {} },
      logger: new PgQueryLogger(pool),
      prices: servicePrices,
      logError: (m) => console.log(`  [server] ${m}`),
    },
    provisionText,
    log: (m) => console.log(m),
    shouldStop: () =>
      !dryRun && !flag("--allow-peak") && prices && isPeakTime(new Date(), prices.peakWindows) ? "DeepSeek peak time started" : null,
  });
} finally {
  await pool.end();
}

// 5. Files.
const { summary, records, markingWritten, carried } = writeOutputs(outDir, runId, questions, configs, carryFrom);
console.log("");
console.log(`New results: ${outcome.newRecords}   new ${dryRun ? "FAKE (free) " : ""}model calls: ${outcome.newModelCalls}   skipped (already done): ${outcome.skipped}   failed: ${outcome.failed.length}`);
for (const f of outcome.failed) console.log(`  failed: ${f.id} [${f.config}]: ${f.error}`);
console.log(`Records in this run: ${records.length}   total cost of this run: $${summary.total_cost_usd}`);
console.log(`Files: ${path.relative(root, outDir)}${path.sep}  results.jsonl, summary.json, ${path.basename(markingWritten)}${isDraft(questions) ? ", DRAFT-UNVERIFIED-QUESTIONS.txt" : ""}`);
if (carried) console.log(`Marks carried from ${carried.from}: ${carried.count} of ${records.length} rows (identical answer and cited labels); new (unmarked): ${records.length - carried.count}`);
if (path.basename(markingWritten) !== "marking.csv") console.log("NOTE: marking.csv already has your marks, so the new table was written to marking.new.csv (your marks are untouched).");
if (isDraft(questions)) banner(DRAFT_BANNER);
if (outcome.stoppedReason || outcome.failed.length > 0) {
  console.log(`INCOMPLETE  run again with --run-id ${runId} to continue`);
  process.exitCode = 1;
} else {
  console.log(`PASS  run-eval: ${runId} complete`);
}
