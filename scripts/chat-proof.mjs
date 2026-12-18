// Live chat proof through the REAL API (POST /v1/chat on localhost:3300; costs a little).
// Run from the repo root, off-peak:
//   node scripts/chat-proof.mjs
// If the API is not running, this script starts it (ingestion worker off) and stops it at the end.
// Asks EA-03, MCA-04 and UN-01 from eval/questions.json with the default settings
// (strategy structure, k 3, test documents excluded) and prints the full answer, citations
// with labels and scores, refused, flagged, usage, and whether reasoning_content was empty.
// PASS/FAIL only on STRUCTURE: citations valid, usage present when the model was called,
// thinking off. Legal correctness is judged by the owner, not by this script.

import { spawn } from "node:child_process";
import path from "node:path";
import { readQuestions, root } from "./lib/server.mjs";
import { refuseDuringPeak } from "./lib/deepseek.mjs";

const BASE = "http://localhost:3300";
const IDS = ["EA-03", "MCA-04", "UN-01"];
const failures = [];

await refuseDuringPeak();

async function healthy() {
  try {
    return (await fetch(`${BASE}/health`)).ok;
  } catch {
    return false;
  }
}

let server = null;
if (!(await healthy())) {
  console.log("API not running: starting it (INGESTION_WORKER=off) ...");
  server = spawn(process.execPath, [path.join(root, "server", "node_modules", "tsx", "dist", "cli.mjs"), "src/index.ts"], {
    cwd: path.join(root, "server"),
    env: { ...process.env, INGESTION_WORKER: "off" },
    stdio: ["ignore", "ignore", "pipe"],
  });
  server.stderr.on("data", () => {}); // server logs are not printed (they could contain paths); errors show as failed requests
  for (let i = 0; i < 60 && !(await healthy()); i += 1) await new Promise((r) => setTimeout(r, 500));
  if (!(await healthy())) {
    console.log("FAIL  the API did not start on port 3300");
    server.kill();
    process.exit(1);
  }
}

try {
  const questions = readQuestions();
  for (const id of IDS) {
    const q = questions.find((x) => x.id === id);
    if (!q) {
      failures.push(`${id} not found in eval/questions.json`);
      continue;
    }
    console.log("");
    console.log(`=== ${id} (answerable: ${q.answerable}; expected: ${q.expected_citations.join(", ") || "none"}) ===`);
    console.log(`Q: ${q.question}`);
    const res = await fetch(`${BASE}/v1/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ question: q.question }),
    });
    const body = await res.json();
    console.log(`HTTP ${res.status}`);
    if (!res.ok) {
      console.log(`error: ${body.error}`);
      failures.push(`${id}: HTTP ${res.status}`);
      continue;
    }
    console.log(`answer: ${body.answer}`);
    console.log(`citations: ${body.citations.map((c) => `[${c.n}] ${c.label}, page ${c.page} (score ${c.score.toFixed(3)})`).join("; ") || "none"}`);
    console.log(`retrieved: ${body.retrieved.map((r) => `${r.label} (${r.score.toFixed(3)})`).join("; ")}`);
    console.log(`refused: ${body.refused}   flagged: ${body.flagged}${body.warnings.length ? `   warnings: ${body.warnings.join(" | ")}` : ""}`);
    const u = body.usage;
    console.log(
      u
        ? `usage: prompt_tokens ${u.promptTokens}, completion_tokens ${u.completionTokens}, prompt_cache_hit_tokens ${u.cacheHitTokens}, prompt_cache_miss_tokens ${u.cacheMissTokens}`
        : "usage: none (refused below the similarity threshold: the model was not called)",
    );

    // Structure checks.
    const retrievedIds = new Set(body.retrieved.map((r) => r.chunkId));
    const badCitation = body.citations.find(
      (c) => c.n < 1 || c.n > body.retrieved.length || !retrievedIds.has(c.chunkId) || body.retrieved[c.n - 1].chunkId !== c.chunkId,
    );
    const answerNumbers = [...body.answer.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1]));
    const unknownInAnswer = answerNumbers.filter((n) => !body.citations.some((c) => c.n === n));
    const citationsOk = !badCitation && unknownInAnswer.length === 0 && (body.refused ? body.citations.length === 0 : body.citations.length > 0);
    const modelCalled = Boolean(u);
    const usageOk = !modelCalled || ["promptTokens", "completionTokens", "cacheHitTokens", "cacheMissTokens"].every((k) => Number.isInteger(u[k]));
    const thinkingOff = !modelCalled || (u.reasoningContentChars === 0 && u.reasoningTokens === 0);
    console.log(
      `thinking: ${modelCalled ? `reasoning_content ${u.reasoningContentChars === 0 ? "empty/absent" : `PRESENT (${u.reasoningContentChars} chars)`}, reasoning tokens ${u.reasoningTokens}` : "model not called"}`,
    );
    console.log(`checks: citations valid ${citationsOk}; usage present ${modelCalled ? usageOk : "n/a"}; thinking off ${thinkingOff}`);
    if (!citationsOk) failures.push(`${id}: citations not valid`);
    if (!usageOk) failures.push(`${id}: usage missing`);
    if (!thinkingOff) failures.push(`${id}: thinking was on`);
    if (!modelCalled) console.log("note: no model call, so usage and thinking could not be checked for this question");
  }
} finally {
  if (server) server.kill();
}

console.log("");
if (failures.length === 0) {
  console.log("PASS  chat-proof (structure only: citations valid, usage present, thinking off). Legal correctness: judge the answers yourself.");
} else {
  for (const f of failures) console.log(`FAIL  ${f}`);
  process.exitCode = 1;
}
