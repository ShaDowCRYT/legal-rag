import { createApp } from "./app.js";
import { loadEnv } from "./config/env.js";
import { loadDotEnv } from "./config/paths.js";
import { createPool } from "./db/pool.js";
import { realIngestionDeps } from "./ingestion/deps.js";
import { failInterruptedJobs, PgJobStore, startWorker } from "./ingestion/jobs.js";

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

if (env.INGESTION_WORKER === "on") {
  failInterruptedJobs(pool)
    .then((n) => {
      if (n > 0) log(`Marked ${n} interrupted ingestion job(s) as failed.`);
      startWorker(pool, realIngestionDeps(env, log));
      log("Ingestion worker started.");
    })
    .catch((error: unknown) => {
      console.error(`Ingestion worker not started: ${error instanceof Error ? error.message : "unknown error"}`);
    });
}

createApp({ jobs: new PgJobStore(pool), logError: (m) => console.error(m) }).listen(env.PORT, () => {
  log(`legal-rag API listening on port ${env.PORT}`);
});
