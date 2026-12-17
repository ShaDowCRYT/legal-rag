// Embedding probe for legal-rag.
// Loads the local embedding model, embeds 3 sentences, and prints:
// vector size, load time, time per embedding, memory (RSS) and cosine similarities.
// Check 1 (document vs document, no prefix): the two marriage sentences must be
// closer to each other than either is to the computer-evidence sentence.
// Check 2 (query vs documents): a marriage QUESTION, embedded WITH the query prefix,
// must score both marriage sentences higher than the computer-evidence sentence.
// The model card says to put the prefix "just on the query", never on documents:
// https://huggingface.co/Snowflake/snowflake-arctic-embed-s
// Scores without the prefix are printed for comparison only.
// PASS only if both checks pass.
//
// Run from the repo root:
//   node scripts/embed-probe.mjs
//   node scripts/embed-probe.mjs --negative-control   (swaps in an unrelated sentence; must FAIL)
//
// The first run downloads the model (about 34 MB) into .model-cache/ (ignored by git).

import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(path.join(root, "server", "package.json"));
const transformersUrl = pathToFileURL(require.resolve("@huggingface/transformers")).href;

const MODEL = process.env.EMBEDDING_MODEL || "Snowflake/snowflake-arctic-embed-s";
const DTYPE = "q8"; // 8-bit quantized weights: smaller download and less memory.
const negativeControl = process.argv.includes("--negative-control");

const mb = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;
const rssBefore = process.memoryUsage().rss;

const marriageA =
  "The court may grant a decree of dissolution of marriage where the marriage has broken down irretrievably.";
const marriageB = negativeControl
  ? "A statement in a document produced by a computer is admissible if the computer was operating properly."
  : "A petition for divorce may be presented by either party on the ground that the marriage has broken down.";
const computer =
  "A document produced by a computer is admissible as evidence of any fact stated in it if the conditions are satisfied.";
const question = "When can a court end a marriage?";
// From the model's config_sentence_transformers.json ("prompts.query").
const QUERY_PREFIX = "Represent this sentence for searching relevant passages: ";

const { pipeline, env } = await import(transformersUrl);
env.cacheDir = process.env.MODEL_CACHE_DIR || path.join(root, ".model-cache");

console.log(`Model: ${MODEL} (dtype ${DTYPE})`);
if (negativeControl) console.log("NEGATIVE CONTROL: marriage sentence B replaced with a computer-evidence sentence.");

const loadStart = performance.now();
// Arctic-embed uses the CLS token as the sentence vector (see the model's 1_Pooling/config.json).
const extractor = await pipeline("feature-extraction", MODEL, { dtype: DTYPE });
const loadMs = performance.now() - loadStart;
const rssAfterLoad = process.memoryUsage().rss;

// Warm-up run so the timing below measures steady-state speed.
await extractor("warm up", { pooling: "cls", normalize: true });

const sentences = { marriageA, marriageB, computer };
const vectors = {};
const timings = [];
for (const [name, text] of Object.entries(sentences)) {
  const start = performance.now();
  const output = await extractor(text, { pooling: "cls", normalize: true });
  timings.push(performance.now() - start);
  vectors[name] = Array.from(output.data);
}
const rssAfterEmbed = process.memoryUsage().rss;

function cosine(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

const mm = cosine(vectors.marriageA, vectors.marriageB);
const aC = cosine(vectors.marriageA, vectors.computer);
const bC = cosine(vectors.marriageB, vectors.computer);

console.log(`Vector size: ${vectors.marriageA.length}`);
console.log(`Load time: ${(loadMs / 1000).toFixed(2)} s`);
console.log(
  `Time per embedding: ${timings.map((t) => t.toFixed(1)).join(" ms, ")} ms (average ${(timings.reduce((s, t) => s + t, 0) / timings.length).toFixed(1)} ms)`,
);
console.log(`RSS before loading: ${mb(rssBefore)}`);
console.log(`RSS after loading: ${mb(rssAfterLoad)}`);
console.log(`RSS after embedding: ${mb(rssAfterEmbed)}`);
console.log("");
console.log("Check 1: documents vs documents (no prefix on any of them)");
console.log(`cosine(marriage A, marriage B) = ${mm.toFixed(4)}`);
console.log(`cosine(marriage A, computer)   = ${aC.toFixed(4)}`);
console.log(`cosine(marriage B, computer)   = ${bC.toFixed(4)}`);
const check1 = mm > aC && mm > bC;
console.log(
  check1
    ? "PASS  check 1: the two marriage sentences are closest to each other"
    : "FAIL  check 1: the two marriage sentences are NOT closest to each other",
);

// Check 2: the real retrieval case. Prefix on the question only.
const embed = async (text) =>
  Array.from((await extractor(text, { pooling: "cls", normalize: true })).data);
const withPrefix = await embed(QUERY_PREFIX + question);
const withoutPrefix = await embed(question);
const qA = cosine(withPrefix, vectors.marriageA);
const qB = cosine(withPrefix, vectors.marriageB);
const qC = cosine(withPrefix, vectors.computer);

console.log("");
console.log(`Check 2: question vs documents. Question: "${question}"`);
console.log(`Query prefix: "${QUERY_PREFIX}"`);
console.log("                              with prefix   without prefix (comparison only)");
for (const [label, name, score] of [
  ["cosine(question, marriage A)", "marriageA", qA],
  ["cosine(question, marriage B)", "marriageB", qB],
  ["cosine(question, computer)  ", "computer", qC],
]) {
  console.log(`${label}  ${score.toFixed(4)}        ${cosine(withoutPrefix, vectors[name]).toFixed(4)}`);
}
const check2 = qA > qC && qB > qC;
console.log(
  check2
    ? "PASS  check 2: with the prefix, both marriage sentences score higher than the computer sentence"
    : "FAIL  check 2: with the prefix, a marriage sentence does NOT score higher than the computer sentence",
);

console.log("");
if (check1 && check2) {
  console.log("PASS  embed-probe: 2 of 2 checks passed");
} else {
  console.log(`FAIL  embed-probe: ${[check1, check2].filter(Boolean).length} of 2 checks passed`);
  process.exitCode = 1;
}
