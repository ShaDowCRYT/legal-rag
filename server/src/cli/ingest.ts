// Runs one ingestion job in this process, through the same code path as the
// background worker (a row in ingestion_jobs, claimed with FOR UPDATE SKIP LOCKED).
// Run: cd server; npm run ingest
// Optional: npm run ingest -- --manifest <path>   (defaults to INGESTION_MANIFEST)
import { loadEnv } from "../config/env.js";
import { fromRepoRoot, loadDotEnv } from "../config/paths.js";
import { createPool } from "../db/pool.js";
import { realIngestionDeps } from "../ingestion/deps.js";
import { claimNextJob, PgJobStore, runJob } from "../ingestion/jobs.js";
import { readManifest } from "../ingestion/manifest.js";

loadDotEnv();
const env = loadEnv(process.env);
const flag = process.argv.indexOf("--manifest");
const manifestArg = flag >= 0 ? process.argv[flag + 1] : undefined;

const deps = realIngestionDeps(env, (m) => console.log(m));
if (manifestArg) deps.manifestPath = fromRepoRoot(manifestArg);

// Refuse early (exit code 1) while the manifest still has "TODO" values.
try {
  readManifest(deps.manifestPath);
} catch (error) {
  console.error(`FAIL  ${error instanceof Error ? error.message : "invalid manifest"}`);
  process.exit(1);
}

const pool = createPool(env.DATABASE_URL);
try {
  const store = new PgJobStore(pool);
  const created = await store.create();
  const claimed = await claimNextJob(pool);
  if (claimed !== created) {
    throw new Error("Another queued job was claimed first. Is the API worker running? Try again when it is idle.");
  }
  console.log(`Job ${created} claimed`);
  const started = Date.now();
  let lastPrinted = -1;
  const progress = setInterval(async () => {
    const job = await store.get(created);
    if (job && job.total > 0) {
      const pct = Math.floor((job.done / job.total) * 100);
      if (pct !== lastPrinted) {
        console.log(`  progress: ${job.done}/${job.total} chunks (${pct}%)`);
        lastPrinted = pct;
      }
    }
  }, 2000);
  const job = await runJob(pool, created, deps);
  clearInterval(progress);
  console.log(`Job ${job.id}: ${job.status} in ${((Date.now() - started) / 1000).toFixed(1)} s (done ${job.done}/${job.total})`);
  if (job.status === "failed") {
    console.error(`FAIL  ${job.error}`);
    process.exitCode = 1;
  } else {
    const results = job.result as { file: string; status: string; chunks: number; newChunks: number; newEmbeddings: number; cacheHits: number; replacedDocuments: number }[];
    let totalNew = 0;
    let totalHits = 0;
    for (const r of results) {
      console.log(`  ${r.file}: ${r.status}; chunks ${r.chunks}; new chunks ${r.newChunks}; new embeddings ${r.newEmbeddings}; cache hits ${r.cacheHits}; older versions removed ${r.replacedDocuments}`);
      totalNew += r.newEmbeddings;
      totalHits += r.cacheHits;
    }
    console.log(`Total: new embeddings ${totalNew}, cache hits ${totalHits}`);
    console.log("PASS  ingestion job succeeded");
  }
} catch (error) {
  console.error(`FAIL  ${error instanceof Error ? error.message : "unknown error"}`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
