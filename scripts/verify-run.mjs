// Removes the DRAFT label from a finished run once its questions are verified. Run from the repo root:
//   node scripts/verify-run.mjs --run-id <run_id>
// Checks every question in the run: "verified" is true now, and its text, expected_answer and
// expected_citations are IDENTICAL to what the run recorded. If everything matches it writes
// VERIFIED.txt, removes DRAFT-UNVERIFIED-QUESTIONS.txt and sets "draft": false in summary.json.
// It never edits results.jsonl or marking.csv. If anything differs, it lists the differences
// and changes nothing.

import fs from "node:fs";
import path from "node:path";
import { importServer, root } from "./lib/server.mjs";

const i = process.argv.indexOf("--run-id");
const runId = i >= 0 ? process.argv[i + 1] : undefined;
if (!runId || !/^[A-Za-z0-9._-]{1,60}$/.test(runId)) {
  console.log("FAIL  give the run: node scripts/verify-run.mjs --run-id <run_id>");
  process.exit(1);
}
const dir = path.join(root, "eval", "results", runId);
const files = {
  results: path.join(dir, "results.jsonl"),
  marking: path.join(dir, "marking.csv"),
  summary: path.join(dir, "summary.json"),
  draft: path.join(dir, "DRAFT-UNVERIFIED-QUESTIONS.txt"),
  verified: path.join(dir, "VERIFIED.txt"),
};
for (const f of [files.results, files.summary]) {
  if (!fs.existsSync(f)) {
    console.log(`FAIL  ${path.relative(root, f)} not found`);
    process.exit(1);
  }
}

const { readRecords } = await importServer("src/eval/runner.ts");
const { loadQuestions } = await importServer("src/eval/questions.ts");
const { parseCsvObjects } = await importServer("src/eval/csv.ts");
const { checkRunQuestions } = await importServer("src/eval/verifyRun.ts");

const records = readRecords(files.results);
const markingRows = fs.existsSync(files.marking) ? parseCsvObjects(fs.readFileSync(files.marking, "utf8"), "id") : [];
const questions = loadQuestions(path.join(root, "eval", "questions.json"));
const check = checkRunQuestions(records, markingRows, questions);

console.log(`Run ${runId}: ${records.length} results, ${check.questionsChecked} questions checked`);
console.log(`Compared: "verified" flag; question text and expected_citations (from results.jsonl); expected_answer (from ${check.expectedAnswerSource})`);
if (check.differences.length > 0) {
  console.log(`Differences (${check.differences.length}):`);
  for (const d of check.differences) console.log(`  - ${d}`);
  console.log("FAIL  nothing was changed: the run stays DRAFT. Re-run the evaluation with a new --run-id if the questions changed.");
  process.exit(1);
}

const before = { results: fs.readFileSync(files.results), marking: fs.existsSync(files.marking) ? fs.readFileSync(files.marking) : null };
const now = new Date().toISOString();
fs.writeFileSync(
  files.verified,
  [
    `VERIFIED: ${runId}`,
    `Checked on: ${now}`,
    `Questions checked: ${check.questionsChecked} (all "verified": true in eval/questions.json)`,
    `How: for every question in the run, the question text and expected_citations recorded in results.jsonl,`,
    `and the expected_answer recorded in ${check.expectedAnswerSource}, are identical to eval/questions.json today.`,
    `The results were produced before verification; because nothing about the questions changed, they stand.`,
    `results.jsonl and marking.csv were not modified.`,
    "",
  ].join("\n"),
);
const summary = JSON.parse(fs.readFileSync(files.summary, "utf8"));
delete summary.WARNING;
summary.draft = false;
summary.unverified_questions = [];
summary.verified = { at: now, by: "scripts/verify-run.mjs", questions_checked: check.questionsChecked };
fs.writeFileSync(files.summary, `${JSON.stringify(summary, null, 2)}\n`);
const removedDraft = fs.existsSync(files.draft);
if (removedDraft) fs.rmSync(files.draft);

// Prove the two protected files were not touched.
const untouched =
  Buffer.compare(before.results, fs.readFileSync(files.results)) === 0 &&
  (before.marking === null || Buffer.compare(before.marking, fs.readFileSync(files.marking)) === 0);
console.log(`Wrote VERIFIED.txt; ${removedDraft ? "removed DRAFT-UNVERIFIED-QUESTIONS.txt" : "no DRAFT file to remove"}; summary.json "draft": false`);
console.log(`results.jsonl and marking.csv unchanged: ${untouched}`);
console.log(untouched ? `PASS  verify-run: ${runId} is no longer DRAFT` : "FAIL  a protected file changed");
if (!untouched) process.exitCode = 1;
