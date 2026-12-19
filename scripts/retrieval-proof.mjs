// Retrieval proof (no answer-model calls, so it costs nothing). Run from the repo root:
//   node scripts/retrieval-proof.mjs
// For every question in eval/questions.json and both strategies: retrieve the top 8
// (test documents excluded) with the real embedding model (query prefix on) and the
// real SQL, then print the rank of the first chunk that matches an expected citation
// ("miss" if none) and the top-1 similarity. A chunk matches when one of its
// provisions (metadata refs, e.g. "s.84") with its instrument equals an expected
// citation, e.g. "Evidence Act 2011, s.84". A fixed-size chunk can cover several provisions.
// Then: hit@3 and hit@8 per strategy (answerable questions), and the top-1 similarity
// range for answerable vs unanswerable questions. This is DATA for choosing the
// threshold; the script draws no conclusion.
// Then: the filtered-search check (category "family", k = 8 must return 8 rows).
// Last part (Phase 5A): VECTOR vs HYBRID for both strategies and k = 3 / 8 on every
// answerable question: hit@3, hit@8, average expected-section coverage (the same
// measure as the evaluation), and the questions that GAINED or LOST a hit.

import path from "node:path";
import { assertLocalDatabase, f3, firstMatchRank, importServer, median, readQuestions, root } from "./lib/server.mjs";

const K = 8;
const failures = [];

const url = assertLocalDatabase();
const { createPool } = await importServer("src/db/pool.ts");
const { retrieve, filtersSchema, PgRetriever, RETRIEVAL_SQL, retrievalParams } = await importServer("src/query/retrieve.ts");
const { coverage, structureChunkBody } = await importServer("src/eval/coverage.ts");
const { TransformersEmbedder } = await importServer("src/ingestion/model.ts");
const { DEFAULT_EMBEDDING_MODEL } = await importServer("src/config/limits.ts");

const pool = createPool(url);
const model = process.env.EMBEDDING_MODEL || DEFAULT_EMBEDDING_MODEL;
const embedder = await TransformersEmbedder.create(model, path.resolve(root, process.env.MODEL_CACHE_DIR || ".model-cache"));
const questions = readQuestions();
const filters = filtersSchema.parse({}); // test documents excluded

console.log(`Embedding model: ${model} (query prefix on)   questions: ${questions.length}   k: ${K}   test documents: excluded`);
console.log("");
console.log("id      answerable  strategy   first match rank  top-1 similarity  top-1 label");

const results = [];
try {
  for (const q of questions) {
    const embedding = await embedder.embedQuery(q.question);
    for (const strategy of ["structure", "fixed"]) {
      const chunks = await retrieve(pool, { embedding, strategy, k: K, filters });
      if (chunks.length !== K) failures.push(`${q.id} [${strategy}]: ${chunks.length} rows instead of ${K}`);
      const rank = q.answerable ? firstMatchRank(chunks, q.expected_citations) : null;
      const top1 = chunks[0]?.score ?? NaN;
      results.push({ id: q.id, answerable: q.answerable, strategy, rank, top1 });
      console.log(
        `${q.id.padEnd(8)}${String(q.answerable).padEnd(12)}${strategy.padEnd(11)}${(q.answerable ? (rank ?? "miss") : "n/a").toString().padEnd(18)}${f3(top1).padEnd(18)}${chunks[0]?.label ?? "-"}`,
      );
    }
  }

  console.log("");
  console.log("=== Summary: hit@k for answerable questions (first matching chunk within the top k) ===");
  for (const strategy of ["structure", "fixed"]) {
    const rows = results.filter((r) => r.strategy === strategy && r.answerable);
    const hit = (k) => rows.filter((r) => r.rank !== null && r.rank <= k).length;
    console.log(
      `${strategy.padEnd(10)} hit@3 ${hit(3)}/${rows.length} (${((hit(3) / rows.length) * 100).toFixed(1)}%)   hit@8 ${hit(8)}/${rows.length} (${((hit(8) / rows.length) * 100).toFixed(1)}%)   misses at 8: ${rows.filter((r) => r.rank === null).map((r) => r.id).join(", ") || "none"}`,
    );
  }

  console.log("");
  console.log("=== Summary: top-1 similarity (min / median / max) ===");
  for (const strategy of ["structure", "fixed"]) {
    for (const answerable of [true, false]) {
      const s = results.filter((r) => r.strategy === strategy && r.answerable === answerable).map((r) => r.top1);
      console.log(
        `${strategy.padEnd(10)} ${(answerable ? "answerable" : "unanswerable").padEnd(13)} n=${String(s.length).padEnd(3)} min ${f3(Math.min(...s))}   median ${f3(median(s))}   max ${f3(Math.max(...s))}`,
      );
    }
  }

  // Filtered HNSW search check on the real data.
  console.log("");
  console.log("=== Filtered search: category \"family\", k = 8 (strategy structure) ===");
  const probe = await embedder.embedQuery("When can a court end a marriage?");
  const family = filtersSchema.parse({ categories: ["family"] });
  const rows = await retrieve(pool, { embedding: probe, strategy: "structure", k: 8, filters: family });
  const plan = await pool.query(`EXPLAIN ${RETRIEVAL_SQL}`, retrievalParams(probe, "structure", 8, family));
  const planText = plan.rows.map((r) => r["QUERY PLAN"]).join("\n");
  const scan = /chunks_embedding_hnsw_idx/.test(planText)
    ? "HNSW index scan (iterative scan keeps going until k rows pass the filter)"
    : /Seq Scan on chunks/.test(planText)
      ? "sequential scan + sort (exact search)"
      : "B-tree index on the filter columns + sort (exact search)";
  console.log(`rows returned: ${rows.length}   plan chosen by Postgres: ${scan}`);
  console.log(`all rows from category family documents: ${rows.every((r) => r.documentTitle === "Matrimonial Causes Act")}`);
  const forced = await retrieve(pool, { embedding: probe, strategy: "structure", k: 8, filters: family }, { forceIndex: true });
  console.log(`same query with sequential scans disabled: ${forced.length} rows`);
  if (rows.length !== 8) failures.push(`family filter returned ${rows.length} rows instead of 8`);
  if (forced.length !== 8) failures.push(`family filter (seq scan off) returned ${forced.length} rows instead of 8`);
  // Phase 5A: vector vs hybrid.
  console.log("");
  console.log("=== Vector vs hybrid (answerable questions, test documents excluded) ===");
  const retriever = new PgRetriever(pool);
  const provisionCache = new Map();
  const provisionText = async (label) => {
    if (!provisionCache.has(label)) {
      const { rows } = await pool.query(
        `SELECT c.text FROM chunks c JOIN documents d ON d.id = c.document_id
          WHERE c.strategy = 'structure' AND c.citation_label = $1 AND NOT d.is_test ORDER BY c.ordinal`,
        [label],
      );
      provisionCache.set(label, rows.length ? rows.map((r) => structureChunkBody(r.text)).join("\n") : null);
    }
    return provisionCache.get(label);
  };
  const matches = (c, label) => (c.refs ?? []).some((ref) => `${c.instrument}, ${ref}` === label);
  const answerable = questions.filter((q) => q.answerable);
  const cmp = []; // { id, mode, strategy, k, hit, coverage }
  for (const q of answerable) {
    const embedding = await embedder.embedQuery(q.question);
    for (const mode of ["vector", "hybrid"]) {
      for (const strategy of ["structure", "fixed"]) {
        for (const k of [3, 8]) {
          const chunks = await retriever.retrieve({ embedding, strategy, k, filters, mode, queryText: q.question });
          if (chunks.length !== k) failures.push(`${q.id} [${mode}/${strategy}/k${k}]: ${chunks.length} rows instead of ${k}`);
          if (chunks.some((c) => c.isTest)) failures.push(`${q.id} [${mode}/${strategy}/k${k}]: a test document was returned`);
          const cov = [];
          for (const label of q.expected_citations) {
            const text = chunks.some((c) => matches(c, label)) ? await provisionText(label) : null;
            cov.push(text === null ? 0 : coverage(text, chunks.map((c) => c.text)));
          }
          cmp.push({ id: q.id, mode, strategy, k, hit: firstMatchRank(chunks, q.expected_citations) !== null, coverage: cov.reduce((s, v) => s + v, 0) / cov.length });
        }
      }
    }
  }
  const pct = (n, d) => `${n}/${d} (${((n / d) * 100).toFixed(1)}%)`;
  console.log("mode    strategy   hit@3            hit@8            avg coverage k=3  avg coverage k=8");
  for (const mode of ["vector", "hybrid"]) {
    for (const strategy of ["structure", "fixed"]) {
      const at = (k) => cmp.filter((r) => r.mode === mode && r.strategy === strategy && r.k === k);
      const hits = (k) => at(k).filter((r) => r.hit).length;
      const avg = (k) => f3(at(k).reduce((s, r) => s + r.coverage, 0) / at(k).length);
      console.log(`${mode.padEnd(8)}${strategy.padEnd(11)}${pct(hits(3), at(3).length).padEnd(17)}${pct(hits(8), at(8).length).padEnd(17)}${avg(3).padEnd(18)}${avg(8)}`);
    }
  }
  console.log("");
  console.log("Questions that GAINED or LOST a hit when switching vector -> hybrid:");
  for (const strategy of ["structure", "fixed"]) {
    for (const k of [3, 8]) {
      const hitOf = (mode, id) => cmp.find((r) => r.mode === mode && r.strategy === strategy && r.k === k && r.id === id).hit;
      const gained = answerable.filter((q) => !hitOf("vector", q.id) && hitOf("hybrid", q.id)).map((q) => q.id);
      const lost = answerable.filter((q) => hitOf("vector", q.id) && !hitOf("hybrid", q.id)).map((q) => q.id);
      console.log(`  ${strategy.padEnd(10)} k=${k}  GAINED: ${gained.join(", ") || "none"}   LOST: ${lost.join(", ") || "none"}`);
    }
  }
  console.log("");
  console.log("Coverage changes of 0.10 or more (vector -> hybrid):");
  let anyChange = false;
  for (const strategy of ["structure", "fixed"]) {
    for (const k of [3, 8]) {
      for (const q of answerable) {
        const covOf = (mode) => cmp.find((r) => r.mode === mode && r.strategy === strategy && r.k === k && r.id === q.id).coverage;
        if (Math.abs(covOf("hybrid") - covOf("vector")) >= 0.1) {
          anyChange = true;
          console.log(`  ${q.id.padEnd(8)}${strategy.padEnd(10)} k=${k}  ${f3(covOf("vector"))} -> ${f3(covOf("hybrid"))}`);
        }
      }
    }
  }
  if (!anyChange) console.log("  none");
} finally {
  await pool.end();
}

console.log("");
if (failures.length === 0) {
  console.log(`PASS  retrieval-proof: ${questions.length} questions x 2 strategies retrieved ${K} rows each; family filter returned 8 rows; vector and hybrid compared on every answerable question (k rows each, no test documents)`);
} else {
  for (const f of failures) console.log(`FAIL  ${f}`);
  process.exitCode = 1;
}
