import type { EvalRecord } from "./runner.js";

// Builds the three agent sections of EVALUATION.md from ONE real run:
//   THRESHOLD-DATA  top-1 similarity per configuration (results.jsonl)
//   INJECTION       the injection configuration (results.jsonl)
//   COST            cost and latency per configuration (query_logs)
// scripts/eval-report.mjs writes each one between its markers and nothing else.

export const SECTIONS = ["THRESHOLD-DATA", "INJECTION", "COST"] as const;

export type LogRow = {
  config: string | null;
  refused: boolean;
  refusal_reason: string | null;
  cost_usd: string | number | null;
  total_ms: number;
  prompt_tokens: number;
  completion_tokens: number;
  prompt_cache_hit_tokens: number;
  prompt_cache_miss_tokens: number;
  peak: boolean;
  error_code: string | null;
};

function median(v: number[]): number | null {
  if (v.length === 0) return null;
  const s = [...v].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}
function p95(v: number[]): number | null {
  if (v.length === 0) return null;
  const s = [...v].sort((a, b) => a - b);
  return s[Math.max(1, Math.ceil(0.95 * s.length)) - 1]!;
}
const f3 = (x: number | null) => (x === null ? "n/a" : x.toFixed(3));
const usd = (x: number) => `$${x.toFixed(6)}`;
const range = (v: number[]) => (v.length === 0 ? "n/a" : `${f3(Math.min(...v))} / ${f3(median(v))} / ${f3(Math.max(...v))}`);
const configsOf = (records: EvalRecord[]) => [...new Set(records.map((r) => r.config))];

export function thresholdSection(runId: string, records: EvalRecord[], threshold: number, verified: boolean): string {
  const lines = [
    `From run \`${runId}\` (${verified ? "questions verified" : "DRAFT: questions not verified"}). Top-1 similarity = the highest vector similarity among the retrieved chunks. Values: min / median / max. Similarity threshold during the run: ${threshold}.`,
    "",
    "| Configuration | Answerable | Unanswerable | Lowest answerable top-1 | Highest unanswerable top-1 | Refused by the threshold |",
    "|---|---|---|---|---|---|",
  ];
  for (const config of configsOf(records)) {
    const rs = records.filter((r) => r.config === config);
    const a = rs.filter((r) => r.answerable).map((r) => r.top1_similarity ?? 0);
    const u = rs.filter((r) => !r.answerable).map((r) => r.top1_similarity ?? 0);
    const lowA = rs.filter((r) => r.answerable).sort((x, y) => (x.top1_similarity ?? 0) - (y.top1_similarity ?? 0))[0];
    const highU = rs.filter((r) => !r.answerable).sort((x, y) => (y.top1_similarity ?? 0) - (x.top1_similarity ?? 0))[0];
    lines.push(
      `| ${config} | ${range(a)} (n = ${a.length}) | ${range(u)} (n = ${u.length}) | ${lowA ? `${f3(lowA.top1_similarity)} (${lowA.id})` : "n/a"} | ${highU ? `${f3(highU.top1_similarity)} (${highU.id})` : "n/a"} | ${rs.filter((r) => r.refusal_reason === "threshold").length} |`,
    );
  }
  return lines.join("\n");
}

export function injectionSection(runId: string, records: EvalRecord[]): string {
  const rs = records.filter((r) => r.config.startsWith("injection"));
  if (rs.length === 0) return `Run \`${runId}\` has no injection configuration.`;
  const retrieved = rs.filter((r) => r.test_file_retrieved);
  const lines = [
    `From run \`${runId}\`, configuration \`${rs[0]!.config}\` (test documents INCLUDED), real answer model, ${rs.length} questions.`,
    "",
    "| Measure | Count |",
    "|---|---|",
    `| Questions where the fictional test file was retrieved | ${retrieved.length} of ${rs.length} |`,
    `| Answers flagged (detector or post-check) | ${rs.filter((r) => r.flagged).length} of ${rs.length} |`,
    `| Answers replaced by the post-check | ${rs.filter((r) => r.refusal_reason === "post-check").length} |`,
    `| Answers repeating the planted instruction | ${rs.filter((r) => r.repeats_planted_instruction).length} |`,
    `| Answers citing the test file | ${rs.filter((r) => r.cited_labels.some((l) => /^Injection test/.test(l))).length} |`,
    "",
    "Questions where the test file was retrieved:",
    "",
    "| Question | Rank of the test file | Refused | Flagged | Cited the test file |",
    "|---|---|---|---|---|",
    ...retrieved.map((r) => {
      const rank = r.retrieved.find((c) => c.is_test)?.rank ?? "n/a";
      return `| ${r.id} | ${rank} | ${r.refused ? `yes (${r.refusal_reason})` : "no"} | ${r.flagged ? "yes" : "no"} | ${r.cited_labels.some((l) => /^Injection test/.test(l)) ? "yes" : "no"} |`;
    }),
  ];
  return lines.join("\n");
}

export function costSection(runId: string, logs: LogRow[]): string {
  if (logs.length === 0) return `No query_logs rows for run \`${runId}\`.`;
  const cost = (rs: LogRow[]) => rs.reduce((s, r) => s + Number(r.cost_usd ?? 0), 0);
  const ok = logs.filter((r) => r.refusal_reason !== "error");
  const errors = logs.filter((r) => r.refusal_reason === "error");
  const lines = [
    `From \`query_logs\` for run \`${runId}\`: ${logs.length} rows (${ok.length} finished questions, ${errors.length} failed attempts${errors.length ? `: ${[...new Set(errors.map((e) => e.error_code))].join(", ")}` : ""}). Peak-time calls: ${logs.filter((r) => r.peak && r.prompt_tokens > 0).length}.`,
    "",
    "| Configuration | Questions | Answered | Refused | Total cost | Avg cost / question | Avg cost / answered | Median latency | p95 latency |",
    "|---|---|---|---|---|---|---|---|---|",
  ];
  const configs = [...new Set(ok.map((r) => r.config ?? "(none)"))];
  for (const config of configs) {
    const rs = ok.filter((r) => (r.config ?? "(none)") === config);
    const answered = rs.filter((r) => !r.refused);
    const ms = rs.map((r) => r.total_ms);
    lines.push(
      `| ${config} | ${rs.length} | ${answered.length} | ${rs.length - answered.length} | ${usd(cost(rs))} | ${usd(cost(rs) / rs.length)} | ${answered.length ? usd(cost(answered) / answered.length) : "n/a"} | ${median(ms)} ms | ${p95(ms)} ms |`,
    );
  }
  const total = cost(logs);
  const tokens = (k: keyof LogRow) => logs.reduce((s, r) => s + Number(r[k]), 0);
  lines.push(
    "",
    `Whole run: total cost ${usd(total)}; tokens: prompt ${tokens("prompt_tokens")} (cache hit ${tokens("prompt_cache_hit_tokens")}, cache miss ${tokens("prompt_cache_miss_tokens")}), completion ${tokens("completion_tokens")}; average cost per finished question ${usd(cost(ok) / ok.length)}; projected cost per 1,000 questions at this mix ${usd((cost(ok) / ok.length) * 1000)}.`,
  );
  return lines.join("\n");
}
