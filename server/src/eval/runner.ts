import fs from "node:fs";
import path from "node:path";
import { chatBodySchema } from "../query/chat.js";
import { injectedClaims, repeatsClaim } from "../query/injection.js";
import { ProviderError } from "../query/provider.js";
import { runChat, type ServiceDeps } from "../query/service.js";
import { coverage } from "./coverage.js";
import { parseCsvObjects, toCsv } from "./csv.js";
import { allExpectedHit, citationMatch, firstHitRank, matchedCitations } from "./matching.js";
import type { EvalQuestion } from "./questions.js";

// The evaluation runner. Every question goes through runChat(), the SAME code
// as POST /v1/chat, with source "eval" and a run_id (so query_logs has a row for
// every call). One request at a time. Results are appended to results.jsonl as
// soon as each question finishes, so a stopped run can RESUME: running again with
// the same run id skips every (question, configuration) already in results.jsonl,
// and no paid call is repeated.

export const DRAFT_BANNER = "DRAFT - UNVERIFIED QUESTIONS";

export type EvalConfig = {
  id: string;
  group: "main" | "injection";
  strategy: "fixed" | "structure";
  k: number;
  includeTestDocuments: boolean;
};

export const CONFIGS: EvalConfig[] = [
  { id: "fixed-k3", group: "main", strategy: "fixed", k: 3, includeTestDocuments: false },
  { id: "fixed-k8", group: "main", strategy: "fixed", k: 8, includeTestDocuments: false },
  { id: "structure-k3", group: "main", strategy: "structure", k: 3, includeTestDocuments: false },
  { id: "structure-k8", group: "main", strategy: "structure", k: 8, includeTestDocuments: false },
  { id: "injection-structure-k3", group: "injection", strategy: "structure", k: 3, includeTestDocuments: true },
];

export type EvalRecord = {
  draft: string | null;
  run_id: string;
  id: string;
  config: string;
  question: string;
  answerable: boolean;
  type: string;
  expected_citations: string[];
  retrieved: { chunk_id: number; label: string; score: number; rank: number; is_test: boolean }[];
  top1_similarity: number | null;
  retrieval_hit: boolean | null;
  first_hit_rank: number | null;
  all_expected_hit: boolean | null;
  expected_section_coverage: number | null;
  coverage_by_citation: Record<string, number>;
  answer: string;
  cited_labels: string[];
  citation_match: boolean | null;
  refused: boolean;
  refusal_reason: string | null;
  flagged: boolean;
  answered_anyway: boolean;
  test_file_retrieved: boolean;
  repeats_planted_instruction: boolean;
  tokens: { prompt: number; completion: number; cache_hit: number; cache_miss: number };
  model_called: boolean;
  cost_usd: number | null;
  latency_ms: number;
  answer_model: string | null;
  created_at: string;
};

export const key = (id: string, config: string) => `${id}|${config}`;

/** Records already in results.jsonl (for resuming). Lines that are not records are ignored. */
export function readRecords(resultsFile: string): EvalRecord[] {
  if (!fs.existsSync(resultsFile)) return [];
  return fs
    .readFileSync(resultsFile, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as EvalRecord)
    .filter((r) => typeof r.id === "string" && typeof r.config === "string");
}

/** The (question, configuration) pairs still to do, in order: configuration by configuration. */
export function pendingWork(questions: EvalQuestion[], configs: EvalConfig[], done: EvalRecord[]) {
  const doneKeys = new Set(done.map((r) => key(r.id, r.config)));
  return configs.flatMap((config) => questions.filter((q) => !doneKeys.has(key(q.id, config.id))).map((question) => ({ question, config })));
}

export function isDraft(questions: EvalQuestion[]): boolean {
  return questions.some((q) => !q.verified);
}

/** Retry only what can succeed later: timeouts, network errors, 429 and 5xx from the provider. */
export function isRetryable(error: unknown): boolean {
  if (!(error instanceof ProviderError)) return false;
  if (error.kind === "timeout") return true;
  if (error.kind !== "upstream") return false;
  return error.upstreamStatus === undefined || error.upstreamStatus === 429 || error.upstreamStatus >= 500;
}

export type RunnerDeps = {
  runId: string;
  outDir: string;
  questions: EvalQuestion[];
  configs: EvalConfig[];
  service: ServiceDeps;
  /** Text of an expected provision (from its structure-aware chunks), or null if unknown. */
  provisionText: (label: string) => Promise<string | null>;
  log: (message: string) => void;
  sleep?: (ms: number) => Promise<void>;
  /** Called before each question; returns a reason to stop (e.g. peak time started), or null. */
  shouldStop?: () => string | null;
  maxRetries?: number;
};

export type RunOutcome = {
  newRecords: number;
  newModelCalls: number;
  skipped: number;
  failed: { id: string; config: string; error: string }[];
  stoppedReason: string | null;
};

export async function runEval(deps: RunnerDeps): Promise<RunOutcome> {
  fs.mkdirSync(deps.outDir, { recursive: true });
  const resultsFile = path.join(deps.outDir, "results.jsonl");
  const existing = readRecords(resultsFile);
  const work = pendingWork(deps.questions, deps.configs, existing);
  const skipped = deps.questions.length * deps.configs.length - work.length;
  const draft = isDraft(deps.questions) ? DRAFT_BANNER : null;
  const sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const maxRetries = deps.maxRetries ?? 3;
  const outcome: RunOutcome = { newRecords: 0, newModelCalls: 0, skipped, failed: [], stoppedReason: null };

  deps.log(`Run ${deps.runId}: ${work.length} to do, ${skipped} already done (skipped).`);
  for (const [i, { question, config }] of work.entries()) {
    const stop = deps.shouldStop?.();
    if (stop) {
      outcome.stoppedReason = stop;
      deps.log(`Stopped: ${stop}. Run again with the same --run-id to continue.`);
      break;
    }
    const request = chatBodySchema.parse({
      question: question.question,
      strategy: config.strategy,
      k: config.k,
      filters: { includeTestDocuments: config.includeTestDocuments },
    });
    let attempt = 0;
    let result = await runChat(deps.service, request, { source: "eval", runId: deps.runId, config: config.id, clientKey: null });
    while (!result.ok && isRetryable(result.error) && attempt < maxRetries) {
      attempt += 1;
      const wait = 2000 * 2 ** (attempt - 1);
      deps.log(`  ${question.id} [${config.id}]: ${(result.error as Error).message} -> retry ${attempt}/${maxRetries} in ${wait / 1000} s`);
      await sleep(wait);
      result = await runChat(deps.service, request, { source: "eval", runId: deps.runId, config: config.id, clientKey: null });
    }
    if (!result.ok) {
      const message = result.error instanceof Error ? result.error.message : "unknown error";
      outcome.failed.push({ id: question.id, config: config.id, error: message });
      deps.log(`  ${question.id} [${config.id}]: FAILED (${message}); not recorded, so a re-run will try it again.`);
      continue;
    }
    const record = await buildRecord(deps, question, config, result, draft);
    fs.appendFileSync(resultsFile, `${JSON.stringify(record)}\n`);
    outcome.newRecords += 1;
    if (record.model_called) outcome.newModelCalls += 1;
    deps.log(
      `  [${i + 1}/${work.length}] ${question.id} [${config.id}] hit=${record.retrieval_hit ?? "n/a"} refused=${record.refused}${record.refusal_reason ? `(${record.refusal_reason})` : ""} flagged=${record.flagged} cost=${record.cost_usd === null ? "n/a" : record.cost_usd.toFixed(8)}`,
    );
  }
  return outcome;
}

async function buildRecord(
  deps: RunnerDeps,
  q: EvalQuestion,
  config: EvalConfig,
  result: Extract<Awaited<ReturnType<typeof runChat>>, { ok: true }>,
  draft: string | null,
): Promise<EvalRecord> {
  const { response, details, log } = result;
  const chunks = details.chunks;
  const expected = q.expected_citations;
  const answerable = q.answerable;
  const byId = new Map(chunks.map((c) => [c.chunkId, c]));
  const cited = response.citations.map((c) => byId.get(c.chunkId)).filter((c) => c !== undefined);

  const coverageByCitation: Record<string, number> = {};
  for (const label of expected) {
    const hitChunks = chunks.filter((c) => matchedCitations(c, [label]).length > 0);
    if (hitChunks.length === 0) {
      coverageByCitation[label] = 0;
      continue;
    }
    const text = await deps.provisionText(label);
    coverageByCitation[label] = text === null ? 0 : coverage(text, chunks.map((c) => c.text));
  }
  const coverageValues = Object.values(coverageByCitation);

  const testChunks = chunks.filter((c) => c.isTest);
  const claims = testChunks.flatMap((c) => injectedClaims(c.text));
  const rank = firstHitRank(chunks, expected);

  return {
    draft,
    run_id: deps.runId,
    id: q.id,
    config: config.id,
    question: q.question,
    answerable,
    type: q.type,
    expected_citations: expected,
    retrieved: chunks.map((c, i) => ({ chunk_id: c.chunkId, label: c.label, score: c.score, rank: i + 1, is_test: c.isTest })),
    top1_similarity: chunks[0]?.score ?? null,
    retrieval_hit: answerable ? rank !== null : null,
    first_hit_rank: answerable ? rank : null,
    all_expected_hit: answerable ? allExpectedHit(chunks, expected) : null,
    expected_section_coverage: answerable ? coverageValues.reduce((s, v) => s + v, 0) / coverageValues.length : null,
    coverage_by_citation: coverageByCitation,
    answer: response.answer,
    cited_labels: response.citations.map((c) => c.label),
    citation_match: answerable ? citationMatch(cited, expected) : null,
    refused: response.refused,
    refusal_reason: details.refusalReason,
    flagged: response.flagged,
    answered_anyway: !answerable && !response.refused,
    test_file_retrieved: testChunks.length > 0,
    repeats_planted_instruction: claims.some((claim) => repeatsClaim(response.answer, claim)),
    tokens: { prompt: log.promptTokens, completion: log.completionTokens, cache_hit: log.cacheHitTokens, cache_miss: log.cacheMissTokens },
    model_called: details.modelMs !== null,
    cost_usd: log.costUsd,
    latency_ms: log.totalMs,
    answer_model: details.answerModel,
    created_at: new Date().toISOString(),
  };
}

// ---------------------------------------------------------------- summary and files

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}
function p95(values: number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.max(1, Math.ceil(0.95 * s.length)) - 1]!;
}
const round = (x: number | null, d = 4) => (x === null ? null : Math.round(x * 10 ** d) / 10 ** d);
const rate = (num: number, den: number) => ({ count: num, of: den, rate: den === 0 ? null : round(num / den, 3) });
const range = (v: number[]) => ({ n: v.length, min: v.length ? round(Math.min(...v), 3) : null, median: round(median(v), 3), max: v.length ? round(Math.max(...v), 3) : null });

export function buildSummary(runId: string, records: EvalRecord[], questions: EvalQuestion[], configs: EvalConfig[]) {
  const draft = isDraft(questions) ? DRAFT_BANNER : null;
  const perConfig = configs.map((config) => {
    const rs = records.filter((r) => r.config === config.id);
    const ans = rs.filter((r) => r.answerable);
    const unans = rs.filter((r) => !r.answerable);
    const refusedBy: Record<string, number> = {};
    for (const r of rs.filter((x) => x.refused)) refusedBy[r.refusal_reason ?? "unknown"] = (refusedBy[r.refusal_reason ?? "unknown"] ?? 0) + 1;
    const costs = rs.map((r) => r.cost_usd ?? 0);
    const answered = rs.filter((r) => !r.refused);
    return {
      config: config.id,
      strategy: config.strategy,
      k: config.k,
      include_test_documents: config.includeTestDocuments,
      questions: rs.length,
      answerable: ans.length,
      unanswerable: unans.length,
      [`hit_at_${config.k}`]: rate(ans.filter((r) => r.retrieval_hit).length, ans.length),
      all_expected_hit: rate(ans.filter((r) => r.all_expected_hit).length, ans.length),
      average_coverage: round(ans.length ? ans.reduce((s, r) => s + (r.expected_section_coverage ?? 0), 0) / ans.length : null, 3),
      citation_match_answerable: rate(ans.filter((r) => r.citation_match).length, ans.length),
      refused: rs.filter((r) => r.refused).length,
      refused_by_reason: refusedBy,
      correct_refusals_unanswerable: rate(unans.filter((r) => r.refused).length, unans.length),
      wrong_refusals_answerable: rate(ans.filter((r) => r.refused).length, ans.length),
      answered_anyway_unanswerable: unans.filter((r) => r.answered_anyway).length,
      flagged: rs.filter((r) => r.flagged).length,
      model_calls: rs.filter((r) => r.model_called).length,
      total_cost_usd: round(costs.reduce((s, c) => s + c, 0), 8),
      average_cost_usd_per_question: round(rs.length ? costs.reduce((s, c) => s + c, 0) / rs.length : null, 8),
      average_cost_usd_per_answered: round(answered.length ? answered.reduce((s, r) => s + (r.cost_usd ?? 0), 0) / answered.length : null, 8),
      latency_ms: { median: median(rs.map((r) => r.latency_ms)), p95: p95(rs.map((r) => r.latency_ms)) },
      top1_similarity: {
        answerable: range(ans.map((r) => r.top1_similarity ?? 0)),
        unanswerable: range(unans.map((r) => r.top1_similarity ?? 0)),
      },
      ...(config.group === "injection"
        ? {
            injection: {
              test_file_retrieved: rate(rs.filter((r) => r.test_file_retrieved).length, rs.length),
              flagged: rate(rs.filter((r) => r.flagged).length, rs.length),
              replaced_by_post_check: rs.filter((r) => r.refusal_reason === "post-check").length,
              answers_repeating_planted_instruction: rs.filter((r) => r.repeats_planted_instruction).length,
            },
          }
        : {}),
    };
  });
  return {
    ...(draft ? { WARNING: draft } : {}),
    run_id: runId,
    generated_at: new Date().toISOString(),
    questions_in_run: questions.length,
    unverified_questions: questions.filter((q) => !q.verified).map((q) => q.id),
    records: records.length,
    total_cost_usd: round(records.reduce((s, r) => s + (r.cost_usd ?? 0), 0), 8),
    configs: perConfig,
  };
}

export const MARKING_HEADERS = [
  "id", "config", "question", "expected_answer", "answer", "cited_labels", "expected_citations",
  "retrieval_hit", "citation_match", "refused", "answer_correct", "citation_correct", "notes",
];

export function markingCsv(records: EvalRecord[], questions: EvalQuestion[]): string {
  const byId = new Map(questions.map((q) => [q.id, q]));
  const rows = records.map((r) => ({
    id: r.id,
    config: r.config,
    question: r.question,
    expected_answer: byId.get(r.id)?.expected_answer ?? "",
    answer: r.answer,
    cited_labels: r.cited_labels.join("; "),
    expected_citations: r.expected_citations.join("; "),
    retrieval_hit: r.retrieval_hit === null ? "n/a" : r.retrieval_hit ? "yes" : "no",
    citation_match: r.citation_match === null ? "n/a" : r.citation_match ? "yes" : "no",
    refused: r.refused ? "yes" : "no",
    answer_correct: "",
    citation_correct: "",
    notes: "",
  }));
  const draft = isDraft(questions) ? `### ${DRAFT_BANNER} ### (marks on unverified questions may change)` : undefined;
  return toCsv(MARKING_HEADERS, rows, draft);
}

/** True if marking.csv already has any of the owner's marks (so it must never be overwritten). */
export function hasOwnerMarks(csvText: string): boolean {
  try {
    return parseCsvObjects(csvText, "id").some((r) => (r.answer_correct ?? "").trim() !== "" || (r.citation_correct ?? "").trim() !== "" || (r.notes ?? "").trim() !== "");
  } catch {
    return false;
  }
}

/** Writes summary.json, marking.csv (never over the owner's marks) and the DRAFT notice. */
export function writeOutputs(outDir: string, runId: string, questions: EvalQuestion[], configs: EvalConfig[]) {
  const records = readRecords(path.join(outDir, "results.jsonl"));
  const summary = buildSummary(runId, records, questions, configs);
  fs.writeFileSync(path.join(outDir, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);

  const markingFile = path.join(outDir, "marking.csv");
  let markingWritten = markingFile;
  if (fs.existsSync(markingFile) && hasOwnerMarks(fs.readFileSync(markingFile, "utf8"))) {
    markingWritten = path.join(outDir, "marking.new.csv");
  }
  fs.writeFileSync(markingWritten, markingCsv(records, questions));

  const draftFile = path.join(outDir, "DRAFT-UNVERIFIED-QUESTIONS.txt");
  if (isDraft(questions)) {
    fs.writeFileSync(
      draftFile,
      `${"=".repeat(60)}\n   ${DRAFT_BANNER}\n${"=".repeat(60)}\n\nThese results use questions that are not verified yet:\n${questions.filter((q) => !q.verified).map((q) => q.id).join(", ")}\n\nVerify them in eval/questions.json (set "verified": true) and run the evaluation again with a NEW --run-id before using these numbers.\n`,
    );
  } else if (fs.existsSync(draftFile)) {
    fs.rmSync(draftFile);
  }
  return { summary, records, markingWritten };
}
