import { parseCsvObjects } from "./csv.js";
import { DRAFT_BANNER, key, type EvalRecord } from "./runner.js";

// eval-summary: joins the owner's marks (marking.csv) with results.jsonl and
// builds the results table. A row the owner has not marked is NOT counted; it
// is listed instead. The table goes into EVALUATION.md between the markers
// <!-- RESULTS:START --> and <!-- RESULTS:END -->; nothing else in the file changes.

export const START = "<!-- RESULTS:START -->";
export const END = "<!-- RESULTS:END -->";

const ANSWER_MARKS = ["yes", "partly", "no"] as const;
const CITATION_MARKS = ["yes", "no"] as const;

export type MarkedRow = {
  record: EvalRecord;
  answerCorrect: (typeof ANSWER_MARKS)[number];
  citationCorrect: (typeof CITATION_MARKS)[number] | null;
};

export type MarkCheck = {
  marked: MarkedRow[];
  unmarked: string[]; // "EA-03 [fixed-k3]"
  invalid: string[]; // "EA-03 [fixed-k3]: answer_correct must be yes, partly or no"
  missingFromResults: string[];
  /** Counted rows whose marks were carried from another run (mark_source "carried from <run>"). */
  carried: number;
  /** Counted rows marked by the owner in this run (mark_source "new", or no mark_source column). */
  newMarks: number;
  /** The run(s) marks were carried from. */
  carriedFrom: string[];
};

export function checkMarks(csvText: string, records: EvalRecord[]): MarkCheck {
  const rows = parseCsvObjects(csvText, "id");
  const byKey = new Map(records.map((r) => [key(r.id, r.config), r]));
  const out: MarkCheck = { marked: [], unmarked: [], invalid: [], missingFromResults: [], carried: 0, newMarks: 0, carriedFrom: [] };
  for (const row of rows) {
    const name = `${row.id} [${row.config}]`;
    const record = byKey.get(key(row.id ?? "", row.config ?? ""));
    if (!record) {
      out.missingFromResults.push(name);
      continue;
    }
    const answer = (row.answer_correct ?? "").trim().toLowerCase();
    const citation = (row.citation_correct ?? "").trim().toLowerCase();
    if (answer === "") {
      out.unmarked.push(name);
      continue;
    }
    if (!(ANSWER_MARKS as readonly string[]).includes(answer)) {
      out.invalid.push(`${name}: answer_correct must be yes, partly or no (found "${row.answer_correct}")`);
      continue;
    }
    // citation_correct is needed when the answer cites something; optional for refusals and uncited answers.
    const needsCitationMark = !record.refused && record.cited_labels.length > 0;
    if (citation === "" && needsCitationMark) {
      out.unmarked.push(`${name} (citation_correct is empty)`);
      continue;
    }
    if (citation !== "" && !(CITATION_MARKS as readonly string[]).includes(citation)) {
      out.invalid.push(`${name}: citation_correct must be yes or no (found "${row.citation_correct}")`);
      continue;
    }
    const source = (row.mark_source ?? "").trim();
    const from = /^carried from (.+)$/.exec(source)?.[1];
    if (from) {
      out.carried += 1;
      if (!out.carriedFrom.includes(from)) out.carriedFrom.push(from);
    } else {
      out.newMarks += 1;
    }
    out.marked.push({
      record,
      answerCorrect: answer as MarkedRow["answerCorrect"],
      citationCorrect: citation === "" ? null : (citation as MarkedRow["citationCorrect"]),
    });
  }
  // A result with NO row in marking.csv is not marked either: list it, never count it.
  const rowKeys = new Set(rows.map((r) => key(r.id ?? "", r.config ?? "")));
  for (const record of records) {
    if (!rowKeys.has(key(record.id, record.config))) out.unmarked.push(`${record.id} [${record.config}] (no row in marking.csv)`);
  }
  return out;
}

const pct = (n: number, d: number) => (d === 0 ? "n/a" : `${n}/${d} (${Math.round((n / d) * 100)}%)`);
const avg = (v: number[]) => (v.length === 0 ? null : v.reduce((s, x) => s + x, 0) / v.length);

export type ConfigRow = {
  config: string;
  counted: number;
  total: number;
  hitAtK: string;
  coverage: string;
  answers: string;
  citations: string;
  correctRefusals: string;
  wrongRefusals: string;
  flagged: number;
  avgCost: string;
  avgLatency: string;
};

export function summarise(check: MarkCheck, records: EvalRecord[], configOrder: string[]): ConfigRow[] {
  return configOrder
    .filter((c) => records.some((r) => r.config === c))
    .map((config) => {
      const rows = check.marked.filter((m) => m.record.config === config);
      const rs = rows.map((m) => m.record);
      const ans = rows.filter((m) => m.record.answerable);
      const unans = rows.filter((m) => !m.record.answerable);
      const k = /k(\d+)$/.exec(config)?.[1] ?? "k";
      const count = (mark: string) => rows.filter((m) => m.answerCorrect === mark).length;
      const cit = rows.filter((m) => m.citationCorrect !== null);
      const cost = avg(rs.map((r) => r.cost_usd ?? 0));
      const latency = avg(rs.map((r) => r.latency_ms));
      const coverage = avg(ans.map((m) => m.record.expected_section_coverage ?? 0));
      return {
        config,
        counted: rows.length,
        total: records.filter((r) => r.config === config).length,
        hitAtK: `${pct(ans.filter((m) => m.record.retrieval_hit).length, ans.length)} @${k}`,
        coverage: coverage === null ? "n/a" : coverage.toFixed(2),
        answers: `${count("yes")} yes / ${count("partly")} partly / ${count("no")} no`,
        citations: `${cit.filter((m) => m.citationCorrect === "yes").length} yes / ${cit.filter((m) => m.citationCorrect === "no").length} no`,
        correctRefusals: pct(unans.filter((m) => m.record.refused).length, unans.length),
        wrongRefusals: pct(ans.filter((m) => m.record.refused).length, ans.length),
        flagged: rs.filter((r) => r.flagged).length,
        avgCost: cost === null ? "n/a" : `$${cost.toFixed(6)}`,
        avgLatency: latency === null ? "n/a" : `${Math.round(latency)} ms`,
      };
    });
}

export function resultsMarkdown(runId: string, rows: ConfigRow[], check: MarkCheck, draft: boolean): string {
  const lines = [
    ...(draft ? [`> **${DRAFT_BANNER}.** These numbers use questions that were not all verified.`, ""] : []),
    `Run: \`${runId}\`. Generated by \`scripts/eval-summary.mjs\` from \`eval/results/${runId}/\` (results.jsonl + the owner's marks in marking.csv). Only marked rows are counted.`,
    "",
    "| Configuration | Rows counted | hit@k (answerable) | Avg coverage | Answer correct (owner) | Citation correct (owner) | Correct refusals (unanswerable) | Wrong refusals (answerable) | Flagged | Avg cost | Avg latency |",
    "|---|---|---|---|---|---|---|---|---|---|---|",
    ...rows.map((r) => `| ${r.config} | ${r.counted} of ${r.total} | ${r.hitAtK} | ${r.coverage} | ${r.answers} | ${r.citations} | ${r.correctRefusals} | ${r.wrongRefusals} | ${r.flagged} | ${r.avgCost} | ${r.avgLatency} |`),
  ];
  if (check.carried > 0) lines.push("", `Marks: ${check.carried} carried from ${check.carriedFrom.join(", ")} (identical answer and citations), ${check.newMarks} new.`);
  if (check.unmarked.length > 0) lines.push("", `Not counted (not marked yet): ${check.unmarked.length} row(s).`);
  return lines.join("\n");
}

/**
 * Replaces the text between <!-- NAME:START --> and <!-- NAME:END --> (default NAME: RESULTS);
 * refuses if the markers are missing, repeated or in the wrong order. Nothing outside changes.
 */
export function replaceBetweenMarkers(markdown: string, content: string, name = "RESULTS"): string {
  const start = `<!-- ${name}:START -->`;
  const end = `<!-- ${name}:END -->`;
  const starts = markdown.split(start).length - 1;
  const ends = markdown.split(end).length - 1;
  const s = markdown.indexOf(start);
  const e = markdown.indexOf(end);
  if (starts !== 1 || ends !== 1 || e < s) {
    throw new Error(`EVALUATION.md must contain ${start} and ${end} exactly once each, in that order.`);
  }
  return `${markdown.slice(0, s + start.length)}\n${content}\n${markdown.slice(e)}`;
}
