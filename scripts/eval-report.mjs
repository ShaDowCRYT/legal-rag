// Fills the agent sections of EVALUATION.md from one real run. Run from the repo root:
//   node scripts/eval-report.mjs --run-id <run_id>
// Writes ONLY between these markers (nothing else in the file changes):
//   <!-- THRESHOLD-DATA:START/END -->  top-1 similarity per configuration (results.jsonl)
//   <!-- INJECTION:START/END -->       the injection configuration (results.jsonl)
//   <!-- COST:START/END -->            cost and latency per configuration (query_logs)
// The owner's sections (threshold decision, failures, changes, results after changes,
// limitations) have no markers and are never touched. Add --no-write to only print.

import fs from "node:fs";
import path from "node:path";
import { assertLocalDatabase, importServer, root } from "./lib/server.mjs";

const i = process.argv.indexOf("--run-id");
const runId = i >= 0 ? process.argv[i + 1] : undefined;
if (!runId || !/^[A-Za-z0-9._-]{1,60}$/.test(runId)) {
  console.log("FAIL  give the run: node scripts/eval-report.mjs --run-id <run_id>");
  process.exit(1);
}
const dir = path.join(root, "eval", "results", runId);
if (!fs.existsSync(path.join(dir, "results.jsonl"))) {
  console.log(`FAIL  eval/results/${runId}/results.jsonl not found`);
  process.exit(1);
}

const { readRecords } = await importServer("src/eval/runner.ts");
const { thresholdSection, injectionSection, costSection } = await importServer("src/eval/report.ts");
const { replaceBetweenMarkers } = await importServer("src/eval/summary.ts");
const { loadEnv } = await importServer("src/config/env.ts");
const { createPool } = await importServer("src/db/pool.ts");

const env = loadEnv(process.env);
const records = readRecords(path.join(dir, "results.jsonl"));
const summary = JSON.parse(fs.readFileSync(path.join(dir, "summary.json"), "utf8"));
const verified = summary.draft === false;

const pool = createPool(assertLocalDatabase());
let logs;
try {
  ({ rows: logs } = await pool.query(
    `SELECT config, refused, refusal_reason, cost_usd, total_ms, prompt_tokens, completion_tokens,
            prompt_cache_hit_tokens, prompt_cache_miss_tokens, peak, error_code
       FROM query_logs WHERE run_id = $1 ORDER BY created_at`,
    [runId],
  ));
} finally {
  await pool.end();
}

const sections = {
  "THRESHOLD-DATA": thresholdSection(runId, records, env.SIMILARITY_THRESHOLD, verified),
  INJECTION: injectionSection(runId, records),
  COST: costSection(runId, logs),
};
for (const [name, text] of Object.entries(sections)) {
  console.log(`\n===== ${name} =====\n${text}`);
}

if (!process.argv.includes("--no-write")) {
  const file = path.join(root, "EVALUATION.md");
  let md = fs.readFileSync(file, "utf8");
  for (const [name, text] of Object.entries(sections)) md = replaceBetweenMarkers(md, text, name);
  fs.writeFileSync(file, md);
  console.log("\nEVALUATION.md updated between the THRESHOLD-DATA, INJECTION and COST markers (nothing else changed).");
}
console.log(`PASS  eval-report: ${records.length} results and ${logs.length} query_logs rows read for ${runId}`);
