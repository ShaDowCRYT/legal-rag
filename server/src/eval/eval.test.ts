import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { FakeEmbedder } from "../ingestion/model.js";
import { FakeAnswerProvider } from "../query/provider.js";
import type { QueryLogger, QueryLogRow } from "../query/service.js";
import { chunk, FakeRetriever } from "../query/testHelpers.js";
import { coverage, structureChunkBody } from "./coverage.js";
import { BOM, csvCell, parseCsv, parseCsvObjects, toCsv } from "./csv.js";
import { allExpectedHit, citationMatch, firstHitRank, matchedCitations } from "./matching.js";
import { parseQuestions, questionCounts, type EvalQuestion } from "./questions.js";
import { CONFIGS, DRAFT_BANNER, markingCsv, readRecords, runEval, writeOutputs, type EvalRecord } from "./runner.js";
import { checkMarks, END, replaceBetweenMarkers, START, summarise } from "./summary.js";

const q = (over: Partial<EvalQuestion> & { id: string }): EvalQuestion => ({
  question: `Question ${over.id}?`,
  answerable: true,
  type: "direct",
  expected_answer: "An answer.",
  expected_citations: ["Matrimonial Causes Act, s.30"],
  notes: "",
  verified: true,
  ...over,
});

describe("questions file (Zod)", () => {
  it("accepts a valid file and counts it", () => {
    const qs = parseQuestions({ about: "x", questions: [q({ id: "MCA-04" }), q({ id: "UN-01", answerable: false, expected_citations: [], verified: false })] });
    expect(questionCounts(qs)).toEqual({ total: 2, answerable: 1, unanswerable: 1, verified: 1, unverified: 1 });
  });

  it.each([
    ["a missing field", { questions: [{ id: "EA-01", question: "Q" }] }],
    ["a duplicate id", { questions: [q({ id: "EA-01" }), q({ id: "EA-01" })] }],
    ["an answerable question with no citation", { questions: [q({ id: "EA-01", expected_citations: [] })] }],
    ["a bad id", { questions: [q({ id: "ea one" })] }],
  ])("rejects %s with a clear error", (_name, json) => {
    expect(() => parseQuestions(json)).toThrow(/eval\/questions.json is not valid/);
  });
});

describe("matching rule", () => {
  const fixed = { instrument: "Evidence Act 2011", refs: ["s.83", "s.84"] };
  const structure = { instrument: "Evidence Act 2011", refs: ["s.84"] };
  const other = { instrument: "Matrimonial Causes Act", refs: ["s.84"] };

  it("a chunk matches when instrument + one of its provisions equals an expected citation", () => {
    expect(matchedCitations(structure, ["Evidence Act 2011, s.84"])).toEqual(["Evidence Act 2011, s.84"]);
    expect(matchedCitations(fixed, ["Evidence Act 2011, s.84"])).toEqual(["Evidence Act 2011, s.84"]); // "s.83 to s.84"
    expect(firstHitRank([other, structure], ["Evidence Act 2011, s.84"])).toBe(2);
  });

  // Negative control: a wrong expected label gives a miss.
  it("a wrong expected label (or the right number in the wrong instrument) is a miss", () => {
    expect(firstHitRank([fixed, structure], ["Evidence Act 2011, s.85"])).toBeNull();
    expect(firstHitRank([other], ["Evidence Act 2011, s.84"])).toBeNull();
    expect(citationMatch([other], ["Evidence Act 2011, s.84"])).toBe(false);
  });

  it("all_expected_hit needs every expected citation (MCA-05 style)", () => {
    const s30 = { instrument: "Matrimonial Causes Act", refs: ["s.30"] };
    const s15 = { instrument: "Matrimonial Causes Act", refs: ["s.15"] };
    const expected = ["Matrimonial Causes Act, s.30", "Matrimonial Causes Act, s.15", "Matrimonial Causes Act, s.16"];
    expect(allExpectedHit([s30, s15], expected)).toBe(false);
    expect(allExpectedHit([s30, s15, { instrument: "Matrimonial Causes Act", refs: ["s.16"] }], expected)).toBe(true);
  });
});

describe("expected section coverage", () => {
  const provision = "(1) A statement in a document produced by a computer shall be admissible as evidence of any fact stated in it. (2) The conditions are that the computer was operating properly.";

  it("is 1 when the whole provision is in the retrieved text, 0 when none of it is", () => {
    expect(coverage(provision, [`Header line\n${provision}\nmore text`])).toBe(1);
    expect(coverage(provision, ["Something about marriage and divorce only."])).toBe(0);
  });

  it("counts only the part that was retrieved (a fixed chunk holding only the first lines)", () => {
    const firstHalf = "(1) A statement in a document produced by a computer shall be admissible as evidence";
    const c = coverage(provision, [firstHalf]);
    expect(c).toBeGreaterThan(0.3);
    expect(c).toBeLessThan(0.6);
  });

  it("common single words do not count (runs of 5 words must match)", () => {
    expect(coverage(provision, ["the computer a document evidence fact stated court"])).toBe(0);
  });

  it("removes the label and context lines from a structure-aware chunk", () => {
    expect(structureChunkBody("Evidence Act 2011, s.84: Heading.\n[PART V]\n(1) Body text.")).toBe("(1) Body text.");
    expect(structureChunkBody("Label: Heading\n(1) Body.")).toBe("(1) Body.");
  });
});

describe("marking.csv (Excel-safe CSV)", () => {
  it("starts with a UTF-8 BOM and uses CRLF line endings", () => {
    const text = toCsv(["a"], [{ a: "x" }]);
    expect(text.startsWith(BOM)).toBe(true);
    expect(text).toBe(`${BOM}a\r\nx\r\n`);
  });

  it("keeps answers with commas, quotes and line breaks in ONE cell", () => {
    const answer = 'Yes, but "leave" is needed,\nsee s.30 [1].\r\nSecond line, too.';
    expect(csvCell(answer)).toBe('"Yes, but ""leave"" is needed,\nsee s.30 [1].\r\nSecond line, too."');
    const text = toCsv(["id", "answer", "notes"], [{ id: "MCA-04", answer, notes: "" }, { id: "UN-01", answer: "plain", notes: "" }]);
    const rows = parseCsv(text);
    expect(rows).toEqual([["id", "answer", "notes"], ["MCA-04", answer, ""], ["UN-01", "plain", ""]]);
  });

  it("the parser skips a banner line before the header", () => {
    const text = toCsv(["id", "x"], [{ id: "A-1", x: "1" }], `### ${DRAFT_BANNER} ###`);
    expect(parseCsvObjects(text, "id")).toEqual([{ id: "A-1", x: "1" }]);
  });
});

// ---------------------------------------------------------------- runner (resume, DRAFT)

class MemoryLogger implements QueryLogger {
  rows: QueryLogRow[] = [];
  async write(row: QueryLogRow) {
    this.rows.push(row);
  }
}

function runnerDeps(outDir: string, questions: EvalQuestion[], provider = new FakeAnswerProvider("Leave is needed [1].")) {
  const logger = new MemoryLogger();
  return {
    provider,
    logger,
    deps: {
      runId: "test-run",
      outDir,
      questions,
      configs: CONFIGS.filter((c) => c.group === "main"),
      service: {
        chat: {
          embedder: async () => new FakeEmbedder(),
          retriever: new FakeRetriever([chunk({ chunkId: 30, refs: ["s.30"], score: 0.8 }), chunk({ chunkId: 15, refs: ["s.15"], score: 0.7 })]),
          provider,
          similarityThreshold: 0.5,
        },
        logger,
        prices: null,
      },
      provisionText: async () => "Proceedings for a decree of dissolution of marriage shall not be instituted within two years after the date of the marriage except by leave of the court.",
      log: () => {},
      sleep: async () => {},
    },
  };
}

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "legalrag-eval-"));

describe("eval runner", () => {
  it("records the fields for each question and configuration", async () => {
    const dir = tmp();
    const { deps, logger } = runnerDeps(dir, [q({ id: "MCA-04" })]);
    const out = await runEval(deps);
    expect(out).toMatchObject({ newRecords: 4, newModelCalls: 4, skipped: 0 });
    expect(logger.rows.every((r) => r.source === "eval" && r.runId === "test-run")).toBe(true);
    const [first] = readRecords(path.join(dir, "results.jsonl"));
    expect(first).toMatchObject({
      id: "MCA-04", config: "fixed-k3", retrieval_hit: true, first_hit_rank: 1, all_expected_hit: true,
      expected_section_coverage: 1, cited_labels: ["Matrimonial Causes Act, s.30"], citation_match: true,
      refused: false, refusal_reason: null, answered_anyway: false, draft: null,
    });
  });

  it("RESUME: a finished question is not run again (0 new model calls)", async () => {
    const dir = tmp();
    const first = runnerDeps(dir, [q({ id: "MCA-04" }), q({ id: "UN-01", answerable: false, expected_citations: [] })]);
    expect((await runEval(first.deps)).newModelCalls).toBe(8);

    const again = runnerDeps(dir, [q({ id: "MCA-04" }), q({ id: "UN-01", answerable: false, expected_citations: [] })]);
    const out = await runEval(again.deps);
    expect(out).toMatchObject({ newRecords: 0, newModelCalls: 0, skipped: 8 });
    expect(again.provider.calls).toHaveLength(0);
    expect(readRecords(path.join(dir, "results.jsonl"))).toHaveLength(8);
  });

  it("RESUME after a stop halfway: only the missing questions are run", async () => {
    const dir = tmp();
    const qs = [q({ id: "MCA-04" }), q({ id: "MCA-05" })];
    const stopped = runnerDeps(dir, qs);
    let calls = 0;
    const out1 = await runEval({ ...stopped.deps, shouldStop: () => (calls++ >= 3 ? "test stop" : null) });
    expect(out1).toMatchObject({ newRecords: 3, stoppedReason: "test stop" });
    const rest = runnerDeps(dir, qs);
    const out2 = await runEval(rest.deps);
    expect(out2).toMatchObject({ newRecords: 5, skipped: 3 });
    expect(rest.provider.calls).toHaveLength(5);
  });

  it("an unanswerable question that is answered is 'answered_anyway'", async () => {
    const dir = tmp();
    const { deps } = runnerDeps(dir, [q({ id: "UN-01", answerable: false, expected_citations: [] })]);
    await runEval(deps);
    const [r] = readRecords(path.join(dir, "results.jsonl"));
    expect(r).toMatchObject({ answered_anyway: true, retrieval_hit: null, citation_match: null, expected_section_coverage: null });
  });

  it("DRAFT: with an unverified question, every output is marked", async () => {
    const dir = tmp();
    const qs = [q({ id: "MCA-04", verified: false })];
    const { deps } = runnerDeps(dir, qs);
    await runEval(deps);
    const { summary } = writeOutputs(dir, "test-run", qs, deps.configs);
    expect(summary.WARNING).toBe(DRAFT_BANNER);
    expect(readRecords(path.join(dir, "results.jsonl")).every((r) => r.draft === DRAFT_BANNER)).toBe(true);
    expect(fs.readFileSync(path.join(dir, "marking.csv"), "utf8")).toContain(`### ${DRAFT_BANNER} ###`);
    expect(fs.readFileSync(path.join(dir, "DRAFT-UNVERIFIED-QUESTIONS.txt"), "utf8")).toContain(DRAFT_BANNER);
    expect(fs.readFileSync(path.join(dir, "summary.json"), "utf8")).toContain(DRAFT_BANNER);
  });

  // Negative control for DRAFT: all verified -> no banner anywhere.
  it("DRAFT: with every question verified, no output is marked", async () => {
    const dir = tmp();
    const qs = [q({ id: "MCA-04", verified: true })];
    const { deps } = runnerDeps(dir, qs);
    await runEval(deps);
    const { summary } = writeOutputs(dir, "test-run", qs, deps.configs);
    expect(summary).not.toHaveProperty("WARNING");
    expect(fs.readFileSync(path.join(dir, "marking.csv"), "utf8")).not.toContain(DRAFT_BANNER);
    expect(fs.existsSync(path.join(dir, "DRAFT-UNVERIFIED-QUESTIONS.txt"))).toBe(false);
  });

  it("never overwrites marking.csv once the owner has marked it", async () => {
    const dir = tmp();
    const qs = [q({ id: "MCA-04" })];
    const { deps } = runnerDeps(dir, qs);
    await runEval(deps);
    writeOutputs(dir, "test-run", qs, deps.configs);
    const file = path.join(dir, "marking.csv");
    const marked = fs.readFileSync(file, "utf8").replace(/,,,\r\n/, ",yes,yes,\r\n");
    fs.writeFileSync(file, marked);
    const { markingWritten } = writeOutputs(dir, "test-run", qs, deps.configs);
    expect(path.basename(markingWritten)).toBe("marking.new.csv");
    expect(fs.readFileSync(file, "utf8")).toBe(marked);
  });
});

// ---------------------------------------------------------------- eval-summary

function record(over: Partial<EvalRecord> & { id: string; config: string }): EvalRecord {
  return {
    draft: null, run_id: "r", question: "Q", answerable: true, type: "direct", expected_citations: ["X, s.1"], retrieved: [],
    top1_similarity: 0.7, retrieval_hit: true, first_hit_rank: 1, all_expected_hit: true, expected_section_coverage: 0.5,
    coverage_by_citation: {}, answer: "A [1].", cited_labels: ["X, s.1"], citation_match: true, refused: false, refusal_reason: null,
    flagged: false, answered_anyway: false, test_file_retrieved: false, repeats_planted_instruction: false,
    tokens: { prompt: 0, completion: 0, cache_hit: 0, cache_miss: 0 }, model_called: true, cost_usd: 0.0001, latency_ms: 900,
    answer_model: "m", created_at: "", ...over,
  };
}

describe("eval-summary", () => {
  const records = [
    record({ id: "EA-01", config: "fixed-k3" }),
    record({ id: "EA-02", config: "fixed-k3" }),
    record({ id: "UN-01", config: "fixed-k3", answerable: false, expected_citations: [], retrieval_hit: null, citation_match: null, refused: true, refusal_reason: "model", cited_labels: [], answer: "I do not know based on these documents." }),
  ];
  const csv = (rows: Record<string, string>[]) =>
    toCsv(["id", "config", "answer_correct", "citation_correct", "notes"], rows, `### ${DRAFT_BANNER} ###`);

  it("refuses to count rows that are not marked, and lists them", () => {
    const check = checkMarks(
      csv([
        { id: "EA-01", config: "fixed-k3", answer_correct: "yes", citation_correct: "yes", notes: "" },
        { id: "EA-02", config: "fixed-k3", answer_correct: "", citation_correct: "", notes: "" },
        { id: "UN-01", config: "fixed-k3", answer_correct: "Yes", citation_correct: "", notes: "" },
      ]),
      records,
    );
    expect(check.marked.map((m) => m.record.id)).toEqual(["EA-01", "UN-01"]);
    expect(check.unmarked).toEqual(["EA-02 [fixed-k3]"]);
    const [row] = summarise(check, records, ["fixed-k3"]);
    expect(row).toMatchObject({ counted: 2, total: 3, answers: "2 yes / 0 partly / 0 no", correctRefusals: "1/1 (100%)" });
  });

  it("an answer that cites sources also needs citation_correct; bad values are invalid", () => {
    const check = checkMarks(
      csv([
        { id: "EA-01", config: "fixed-k3", answer_correct: "yes", citation_correct: "", notes: "" },
        { id: "EA-02", config: "fixed-k3", answer_correct: "maybe", citation_correct: "", notes: "" },
      ]),
      records,
    );
    expect(check.marked).toHaveLength(0);
    expect(check.unmarked).toEqual(["EA-01 [fixed-k3] (citation_correct is empty)"]);
    expect(check.invalid[0]).toMatch(/EA-02 \[fixed-k3\]: answer_correct must be yes, partly or no/);
  });

  it("writes only between the RESULTS markers", () => {
    const md = `# Evaluation\n\nMy text.\n\n${START}\nold\n${END}\n\nMore of my text.\n`;
    const out = replaceBetweenMarkers(md, "| table |");
    expect(out).toBe(`# Evaluation\n\nMy text.\n\n${START}\n| table |\n${END}\n\nMore of my text.\n`);
    expect(() => replaceBetweenMarkers("no markers here", "x")).toThrow(/must contain/);
    expect(() => replaceBetweenMarkers(`${START}\n${END}\n${START}\n${END}`, "x")).toThrow(/exactly once/);
  });

  it("marking.csv from results has the owner's empty columns", () => {
    const text = markingCsv(records, [q({ id: "EA-01" }), q({ id: "EA-02" }), q({ id: "UN-01", answerable: false, expected_citations: [] })]);
    const rows = parseCsvObjects(text, "id");
    expect(Object.keys(rows[0]!)).toEqual([
      "id", "config", "question", "expected_answer", "answer", "cited_labels", "expected_citations",
      "retrieval_hit", "citation_match", "refused", "answer_correct", "citation_correct", "notes",
    ]);
    expect(rows.every((r) => r.answer_correct === "" && r.citation_correct === "" && r.notes === "")).toBe(true);
    expect(rows[2]).toMatchObject({ retrieval_hit: "n/a", refused: "yes" });
  });
});
