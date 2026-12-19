// Cost and latency report from query_logs (no model calls). Run from the repo root:
//   node scripts/cost-report.mjs                       (everything)
//   node scripts/cost-report.mjs --source eval         (only "api" or only "eval")
//   node scripts/cost-report.mjs --run-id <run_id>     (one evaluation run)
// Prints: number of questions; answered vs refused (by reason); total cost; average
// cost per answered question; average cost per question overall; median and
// 95th-percentile total latency; projected cost per 1,000 questions at the observed mix.

import { assertLocalDatabase, importServer } from "./lib/server.mjs";

const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const source = arg("--source");
const runId = arg("--run-id");
if (source && !["api", "eval"].includes(source)) {
  console.log('FAIL  --source must be "api" or "eval"');
  process.exit(1);
}

/** Nearest-rank percentile (p in 0..100). */
function percentile(sorted, p) {
  if (sorted.length === 0) return NaN;
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[rank - 1];
}
const usd = (x) => (Number.isFinite(x) ? `$${x.toFixed(6)}` : "n/a");

const url = assertLocalDatabase();
const { createPool } = await importServer("src/db/pool.ts");
const pool = createPool(url);
try {
  const { rows } = await pool.query(
    `SELECT refused, refusal_reason, cost_usd, total_ms, peak, prompt_tokens, completion_tokens,
            prompt_cache_hit_tokens, prompt_cache_miss_tokens
       FROM query_logs
      WHERE ($1::text IS NULL OR source = $1) AND ($2::text IS NULL OR run_id = $2)`,
    [source ?? null, runId ?? null],
  );
  console.log(`Filter: source ${source ?? "any"}, run_id ${runId ?? "any"}`);
  console.log(`Questions: ${rows.length}`);
  if (rows.length === 0) {
    console.log("FAIL  no query_logs rows match this filter");
    process.exitCode = 1;
  } else {
    const answered = rows.filter((r) => !r.refused);
    const byReason = {};
    for (const r of rows.filter((x) => x.refused)) byReason[r.refusal_reason ?? "unknown"] = (byReason[r.refusal_reason ?? "unknown"] ?? 0) + 1;
    const missingCost = rows.filter((r) => r.cost_usd === null).length;
    const cost = (list) => list.reduce((s, r) => s + Number(r.cost_usd ?? 0), 0);
    const total = cost(rows);
    const latencies = rows.map((r) => r.total_ms).sort((a, b) => a - b);
    const sum = (key) => rows.reduce((s, r) => s + r[key], 0);

    console.log(`Answered: ${answered.length}   Refused: ${rows.length - answered.length} ${JSON.stringify(byReason)}`);
    console.log(`Model calls made: ${rows.filter((r) => r.prompt_tokens > 0).length}   peak-time calls: ${rows.filter((r) => r.peak && r.prompt_tokens > 0).length}`);
    console.log(
      `Tokens: prompt ${sum("prompt_tokens")} (cache hit ${sum("prompt_cache_hit_tokens")}, cache miss ${sum("prompt_cache_miss_tokens")}), completion ${sum("completion_tokens")}`,
    );
    console.log(`Total cost: ${usd(total)}${missingCost ? `   (${missingCost} rows have no cost: prices were not configured)` : ""}`);
    console.log(`Average cost per answered question: ${usd(answered.length ? cost(answered) / answered.length : NaN)}`);
    console.log(`Average cost per question (all, including refusals): ${usd(total / rows.length)}`);
    console.log(`Total latency: median ${percentile(latencies, 50)} ms   95th percentile ${percentile(latencies, 95)} ms   (n=${latencies.length})`);
    console.log(`Projected cost per 1,000 questions at this mix: ${usd((total / rows.length) * 1000)}`);
    console.log(`PASS  cost-report: ${rows.length} rows read`);
  }
} finally {
  await pool.end();
}
