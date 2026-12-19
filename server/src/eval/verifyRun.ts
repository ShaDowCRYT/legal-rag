import type { EvalQuestion } from "./questions.js";
import type { EvalRecord } from "./runner.js";

// verify-run: a run made while questions were unverified is marked DRAFT. Once the
// owner verifies the questions, the run's results are still valid IF nothing about
// the questions changed. This compares, for every question in the run:
//   - "verified" is now true in eval/questions.json;
//   - the question text and expected_citations equal what results.jsonl recorded;
//   - expected_answer equals what the run recorded (results.jsonl for new runs;
//     for older runs, the expected_answer column the runner wrote into marking.csv).
// It only reads results.jsonl and marking.csv.

export type RunCheck = {
  questionsChecked: number;
  differences: string[];
  expectedAnswerSource: "results.jsonl" | "marking.csv" | "mixed";
};

const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

export function checkRunQuestions(
  records: EvalRecord[],
  markingRows: Record<string, string>[],
  questions: EvalQuestion[],
): RunCheck {
  const byId = new Map(questions.map((q) => [q.id, q]));
  const ids = [...new Set(records.map((r) => r.id))];
  const differences: string[] = [];
  const sources = new Set<"results.jsonl" | "marking.csv">();

  for (const id of ids) {
    const q = byId.get(id);
    if (!q) {
      differences.push(`${id}: no longer in eval/questions.json`);
      continue;
    }
    if (!q.verified) differences.push(`${id}: "verified" is not true`);
    for (const r of records.filter((x) => x.id === id)) {
      if (r.question !== q.question) differences.push(`${id} [${r.config}]: question text differs from the run`);
      if (!same(r.expected_citations, q.expected_citations)) {
        differences.push(`${id} [${r.config}]: expected_citations differ (run: ${JSON.stringify(r.expected_citations)}, now: ${JSON.stringify(q.expected_citations)})`);
      }
      let recorded: string | undefined = (r as EvalRecord & { expected_answer?: string }).expected_answer;
      if (recorded !== undefined) sources.add("results.jsonl");
      else {
        recorded = markingRows.find((m) => m.id === id && m.config === r.config)?.expected_answer;
        if (recorded !== undefined) sources.add("marking.csv");
      }
      if (recorded === undefined) differences.push(`${id} [${r.config}]: the run's expected_answer could not be found`);
      else if (recorded !== q.expected_answer) differences.push(`${id} [${r.config}]: expected_answer differs from the run`);
    }
  }
  const expectedAnswerSource = sources.size === 2 ? "mixed" : sources.has("results.jsonl") ? "results.jsonl" : "marking.csv";
  return { questionsChecked: ids.length, differences: [...new Set(differences)], expectedAnswerSource };
}
