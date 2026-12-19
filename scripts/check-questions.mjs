// Checks eval/questions.json against its schema and prints counts. Read-only.
// Run from the repo root:  node scripts/check-questions.mjs

import path from "node:path";
import { importServer, root } from "./lib/server.mjs";

const { loadQuestions, questionCounts } = await importServer("src/eval/questions.ts");
try {
  const questions = loadQuestions(path.join(root, "eval", "questions.json"));
  const c = questionCounts(questions);
  console.log(`eval/questions.json: ${c.total} questions (answerable ${c.answerable}, unanswerable ${c.unanswerable}); verified ${c.verified}, unverified ${c.unverified}`);
  if (c.unverified > 0) console.log(`Unverified: ${questions.filter((q) => !q.verified).map((q) => q.id).join(", ")}`);
  console.log("PASS  questions file is valid");
} catch (error) {
  console.log(`FAIL  ${error.message}`);
  process.exitCode = 1;
}
