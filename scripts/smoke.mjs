// Smoke test for a running legal-rag server (local Docker container or the live Render URL).
// Run from the repo root:
//   node scripts/smoke.mjs --base-url http://localhost:3300
//   node scripts/smoke.mjs --base-url https://<your-service>.onrender.com
// Options:
//   --wait <seconds>   how long to keep trying /health first (default 120: a sleeping free
//                      Render service needs time to wake up)
//
// Checks, in order:
//   1. GET /health                   -> status "ok"; prints the server's memory (rss_mb)
//   2. POST /v1/chat, question EA-03  -> answered (not refused) with at least one citation
//   3. GET /v1/chunks/:id             -> the first cited chunk's text comes back
//   4. POST /v1/chat, question UN-04  -> refused (the documents do not cover it)
//   5. GET /                          -> the web page loads, and its JavaScript file loads
//   6. GET /health again              -> prints rss_mb after answering
// Both questions are read from eval/questions.json. Every chat request sends the header
// X-Query-Source: smoke, so query_logs stores them with source "smoke".
// Cost: at most 2 answer-model calls (UN-04 may be refused below the threshold for free).
// Prints PASS or FAIL. It needs no .env and no secrets.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const value = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

const baseArg = value("--base-url");
let base;
try {
  base = new URL(baseArg ?? "");
  if (!["http:", "https:"].includes(base.protocol)) throw new Error();
} catch {
  console.log("FAIL  give the server: node scripts/smoke.mjs --base-url http://localhost:3300");
  process.exit(1);
}
const url = (p) => new URL(p, base).href;
const waitSeconds = Number(value("--wait") ?? 120);

const questions = JSON.parse(fs.readFileSync(path.join(root, "eval", "questions.json"), "utf8")).questions;
const question = (id) => {
  const q = questions.find((x) => x.id === id);
  if (!q) throw new Error(`question ${id} not found in eval/questions.json`);
  return q;
};

const failures = [];
const check = (ok, message) => {
  console.log(`${ok ? "ok  " : "FAIL"}  ${message}`);
  if (!ok) failures.push(message);
  return ok;
};
const timed = async (fn) => {
  const start = performance.now();
  const result = await fn();
  return { result, ms: Math.round(performance.now() - start) };
};
const getJson = async (p, init) => {
  const res = await fetch(url(p), { ...init, signal: AbortSignal.timeout(90_000) });
  const body = await res.json().catch(() => null);
  return { status: res.status, body };
};
const ask = (q) =>
  timed(() =>
    getJson("/v1/chat", {
      method: "POST",
      headers: { "content-type": "application/json", "x-query-source": "smoke" },
      body: JSON.stringify({ question: q.question }), // the server's defaults: hybrid, structure, k = 8
    }),
  );

console.log(`Smoke test: ${base.origin}`);

// 1. /health (keeps trying while the service wakes up).
const healthStart = performance.now();
let health = null;
while (performance.now() - healthStart < waitSeconds * 1000) {
  try {
    const res = await fetch(url("/health"), { signal: AbortSignal.timeout(30_000) });
    if (res.ok) {
      health = await res.json();
      break;
    }
  } catch {
    // not up yet
  }
  await new Promise((r) => setTimeout(r, 2000));
}
const healthMs = Math.round(performance.now() - healthStart);
if (!check(health?.status === "ok", `GET /health -> ${health ? JSON.stringify(health) : "no answer"} (${healthMs} ms)`)) {
  console.log(`\nFAIL  smoke: the server did not answer /health within ${waitSeconds} s`);
  process.exit(1);
}
console.log(`      memory at start: rss ${health.rss_mb} MB`);

// 2. Answerable question.
const ea = question("EA-03");
const a = await ask(ea);
const answered = a.result.status === 200 && a.result.body && !a.result.body.refused;
const citations = a.result.body?.citations ?? [];
check(answered && citations.length > 0, `EA-03 answered with ${citations.length} citation(s) (HTTP ${a.result.status}, ${a.ms} ms)`);
if (a.result.body) {
  console.log(`      question: ${ea.question}`);
  console.log(`      answer: ${String(a.result.body.answer ?? a.result.body.error).slice(0, 300)}`);
  console.log(`      cited: ${citations.map((c) => c.label).join("; ") || "(none)"}   expected: ${ea.expected_citations.join("; ")}`);
}

// 3. The first cited chunk.
if (citations.length > 0) {
  const c = await getJson(`/v1/chunks/${citations[0].chunkId}`);
  check(c.status === 200 && Number(c.body?.id ?? c.body?.chunkId) === citations[0].chunkId && String(c.body?.text ?? "").length > 0,
    `GET /v1/chunks/${citations[0].chunkId} -> ${c.status}, label "${c.body?.label ?? "?"}", ${String(c.body?.text ?? "").length} characters of text`);
} else {
  check(false, "GET /v1/chunks/:id skipped: EA-03 had no citation");
}

// 4. Unanswerable question.
const un = question("UN-04");
const u = await ask(un);
check(u.result.status === 200 && u.result.body?.refused === true, `UN-04 refused: ${u.result.body?.refused} (HTTP ${u.result.status}, ${u.ms} ms)`);
if (u.result.body) console.log(`      answer: ${String(u.result.body.answer ?? u.result.body.error).slice(0, 200)}`);

// 5. The web page and its script.
const page = await fetch(url("/"), { signal: AbortSignal.timeout(30_000) });
const html = await page.text();
const pageOk = page.status === 200 && /text\/html/.test(page.headers.get("content-type") ?? "") && html.includes('id="root"');
const script = /<script[^>]+src="([^"]+\.js)"/.exec(html)?.[1];
let scriptOk = false;
if (script) {
  const js = await fetch(url(script), { signal: AbortSignal.timeout(30_000) });
  scriptOk = js.status === 200 && /javascript/.test(js.headers.get("content-type") ?? "");
}
check(pageOk && scriptOk, `GET / -> ${page.status}, web page with #root; script ${script ?? "(none)"} loads: ${scriptOk}`);

// 6. Memory after answering.
const after = await getJson("/health");
console.log(`      memory after the questions: rss ${after.body?.rss_mb} MB`);

console.log("");
if (failures.length === 0) {
  console.log(`PASS  smoke: ${base.origin} health, answer with citation, chunk, refusal and web page all work`);
} else {
  console.log(`FAIL  smoke: ${failures.length} check(s) failed`);
  process.exitCode = 1;
}
