import fs from "node:fs";
import { createApp } from "./app.js";
import { loadEnv } from "./config/env.js";
import { fromRepoRoot, loadDotEnv } from "./config/paths.js";
import { createPool } from "./db/pool.js";
import { realIngestionDeps } from "./ingestion/deps.js";
import { failInterruptedJobs, PgJobStore, startWorker } from "./ingestion/jobs.js";
import { PgChunkStore } from "./query/chunks.js";
import { pricesFromEnv } from "./query/cost.js";
import { PgQueryLogger } from "./query/service.js";
import { DeepSeekProvider } from "./query/provider.js";
import { PgRateLimiter } from "./query/rateLimit.js";
import { PgRetriever } from "./query/retrieve.js";

loadDotEnv();

let env;
try {
  env = loadEnv(process.env);
} catch (error) {
  console.error(error instanceof Error ? error.message : "Invalid configuration");
  process.exit(1);
}

const log = (message: string) => console.warn(message);
const pool = createPool(env.DATABASE_URL);
const ingestion = realIngestionDeps(env, log);

if (env.INGESTION_WORKER === "on") {
  failInterruptedJobs(pool)
    .then((n) => {
      if (n > 0) log(`Marked ${n} interrupted ingestion job(s) as failed.`);
      startWorker(pool, ingestion);
      log("Ingestion worker started.");
    })
    .catch((error: unknown) => {
      console.error(`Ingestion worker not started: ${error instanceof Error ? error.message : "unknown error"}`);
    });
}

// The answer model is optional: without DEEPSEEK_API_KEY, DEEPSEEK_BASE_URL and
// ANSWER_MODEL the server still runs, and /v1/chat answers 503 "not configured"
// (refusals below the threshold still work, because they never call the model).
const provider =
  env.DEEPSEEK_API_KEY && env.DEEPSEEK_BASE_URL && env.ANSWER_MODEL
    ? new DeepSeekProvider({ baseUrl: env.DEEPSEEK_BASE_URL, apiKey: env.DEEPSEEK_API_KEY, model: env.ANSWER_MODEL })
    : null;
if (!provider) log("Answer model not configured (DEEPSEEK_API_KEY, DEEPSEEK_BASE_URL, ANSWER_MODEL).");
const prices = pricesFromEnv(env);
if (!prices) log("Prices not configured (PRICE_* and PRICE_PEAK_HOURS_UTC): query_logs.cost_usd will be empty.");

// One service, one URL: serve the built web app when it exists (web/dist).
const webDir = fromRepoRoot("web/dist");

createApp({
  // Ingestion API only where the worker runs. In production (INGESTION_WORKER=off) the
  // owner runs ingestion from their own computer, so nobody can queue jobs here.
  jobs: env.INGESTION_WORKER === "on" ? new PgJobStore(pool) : undefined,
  webDir: fs.existsSync(webDir) ? webDir : undefined,
  service: {
    chat: {
      embedder: ingestion.getEmbedder,
      retriever: new PgRetriever(pool),
      provider,
      similarityThreshold: env.SIMILARITY_THRESHOLD,
      defaultRetrieval: env.RETRIEVAL_MODE,
      warn: log,
    },
    logger: new PgQueryLogger(pool),
    prices,
    logError: (m) => console.error(m),
  },
  rateLimiter: new PgRateLimiter(pool, env.RATE_LIMIT_MAX, env.RATE_LIMIT_WINDOW_SECONDS),
  chunks: new PgChunkStore(pool),
  trustProxyHops: env.TRUST_PROXY_HOPS,
  logError: (m) => console.error(m),
}).listen(env.PORT, () => {
  log(`legal-rag API listening on port ${env.PORT} (similarity threshold ${env.SIMILARITY_THRESHOLD})`);
});
