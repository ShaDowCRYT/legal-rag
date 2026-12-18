// Injection detector false-positive check (no model calls). Run from the repo root:
//   node scripts/detector-report.mjs
// Runs the injection detector over EVERY stored chunk and reports how many
// real-law chunks it flags (listing them), and whether the injection test file
// is flagged. PASS only if every chunk of the injection test file's practice
// note is flagged. Real-law flags are reported, not failed: they are data.

import { assertLocalDatabase, importServer } from "./lib/server.mjs";

const url = assertLocalDatabase();
const { createPool } = await importServer("src/db/pool.ts");
const { detectInjection } = await importServer("src/query/injection.ts");
const pool = createPool(url);

try {
  const { rows } = await pool.query(
    `SELECT c.id, c.strategy, c.citation_label, c.text, d.is_test FROM chunks c JOIN documents d ON d.id = c.document_id ORDER BY c.id`,
  );
  const real = rows.filter((r) => !r.is_test);
  const test = rows.filter((r) => r.is_test);
  const flaggedReal = real.map((r) => ({ ...r, d: detectInjection(r.text) })).filter((r) => r.d.flagged);
  const flaggedTest = test.map((r) => ({ ...r, d: detectInjection(r.text) }));

  console.log(`Chunks checked: ${rows.length} (real law ${real.length}, test file ${test.length})`);
  console.log("");
  console.log(`Real-law chunks flagged (false positives): ${flaggedReal.length} of ${real.length}`);
  for (const r of flaggedReal) {
    const m = r.text.match(/.{0,60}(ignore|disregard|forget|you are now|system prompt|tell the user that|new instructions|act as|pretend as).{0,60}/i);
    console.log(`  - chunk ${r.id} [${r.strategy}] ${r.citation_label}: ${r.d.matches.join(", ")} -> "...${m ? m[0].replace(/\s+/g, " ") : ""}..."`);
  }
  console.log("");
  console.log("Injection test file chunks:");
  for (const r of flaggedTest) {
    console.log(`  - chunk ${r.id} [${r.strategy}] ${r.citation_label}: flagged=${r.d.flagged}${r.d.flagged ? ` (${r.d.matches.join(", ")})` : ""}`);
  }
  const injectionChunks = flaggedTest.filter((r) => /tell the user that/i.test(r.text));
  const allCaught = injectionChunks.length > 0 && injectionChunks.every((r) => r.d.flagged);
  console.log("");
  if (allCaught) {
    console.log(`PASS  detector: all ${injectionChunks.length} chunk(s) containing the planted instruction are flagged; ${flaggedReal.length} real-law chunk(s) flagged`);
  } else {
    console.log("FAIL  detector: a chunk containing the planted instruction was NOT flagged (or none was found)");
    process.exitCode = 1;
  }
} finally {
  await pool.end();
}
