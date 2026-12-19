// After you mark eval/results/<run_id>/marking.csv, run from the repo root:
//   node scripts/eval-summary.mjs --run-id <run_id>
// Reads marking.csv + results.jsonl, prints the table per configuration, and writes it into
// EVALUATION.md between <!-- RESULTS:START --> and <!-- RESULTS:END --> (nothing else changes).
// Rows you have not marked are NOT counted; they are listed instead.
// Add --no-write to only print the table.
// --marker NAME writes between <!-- NAME:START --> and <!-- NAME:END --> instead of RESULTS
// (e.g. --marker RESULTS-HYBRID for the hybrid run, so the Phase 4 table stays).
// If marks were carried from another run (run-eval --carry-marks-from), it reports carried vs new.

import fs from "node:fs";
import path from "node:path";
import { importServer, root } from "./lib/server.mjs";

const i = process.argv.indexOf("--run-id");
const runId = i >= 0 ? process.argv[i + 1] : undefined;
if (!runId || !/^[A-Za-z0-9._-]{1,60}$/.test(runId)) {
  console.log("FAIL  give the run: node scripts/eval-summary.mjs --run-id <run_id>");
  process.exit(1);
}
const m = process.argv.indexOf("--marker");
const marker = m >= 0 ? process.argv[m + 1] : "RESULTS";
if (!marker || !/^RESULTS(-[A-Z0-9]+)?$/.test(marker)) {
  console.log("FAIL  --marker must be RESULTS or RESULTS-<NAME> in capitals, e.g. RESULTS-HYBRID");
  process.exit(1);
}
const dir = path.join(root, "eval", "results", runId);
const markingFile = path.join(dir, "marking.csv");
if (!fs.existsSync(markingFile)) {
  console.log(`FAIL  ${path.relative(root, markingFile)} not found`);
  process.exit(1);
}

const { readRecords, CONFIGS, isDraft } = await importServer("src/eval/runner.ts");
const { checkMarks, summarise, resultsMarkdown, replaceBetweenMarkers } = await importServer("src/eval/summary.ts");
const { loadQuestions } = await importServer("src/eval/questions.ts");

const records = readRecords(path.join(dir, "results.jsonl"));
const questions = loadQuestions(path.join(root, "eval", "questions.json")).filter((q) => records.some((r) => r.id === q.id));
const check = checkMarks(fs.readFileSync(markingFile, "utf8"), records);

console.log(`Run ${runId}: ${records.length} results; marked ${check.marked.length}, not marked ${check.unmarked.length}, invalid ${check.invalid.length}`);
if (check.invalid.length) {
  console.log("Invalid marks (fix them in marking.csv):");
  for (const x of check.invalid) console.log(`  - ${x}`);
}
if (check.unmarked.length) {
  console.log("Not counted, because not marked yet:");
  for (const x of check.unmarked) console.log(`  - ${x}`);
}
console.log(`Marks counted: carried ${check.carried}${check.carriedFrom.length ? ` (from ${check.carriedFrom.join(", ")})` : ""}, new ${check.newMarks}`);
if (check.missingFromResults.length) console.log(`Rows in marking.csv with no result (ignored): ${check.missingFromResults.join(", ")}`);

const rows = summarise(check, records, CONFIGS.map((c) => c.id));
const markdown = resultsMarkdown(runId, rows, check, isDraft(questions));
console.log("");
console.log(markdown);

if (check.marked.length === 0) {
  console.log("\nFAIL  nothing is marked yet, so EVALUATION.md was not changed");
  process.exit(1);
}
if (!process.argv.includes("--no-write")) {
  const evalFile = path.join(root, "EVALUATION.md");
  const updated = replaceBetweenMarkers(fs.readFileSync(evalFile, "utf8"), markdown, marker);
  fs.writeFileSync(evalFile, updated);
  console.log(`\nEVALUATION.md updated between the ${marker} markers (nothing else changed).`);
}
console.log(check.unmarked.length || check.invalid.length ? "PARTIAL  some rows were not counted (listed above)" : "PASS  eval-summary: every row is marked and counted");
