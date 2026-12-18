import type pg from "pg";
import { query, withTransaction } from "../db/pool.js";
import { readManifest } from "./manifest.js";
import type { Embedder, TokenCounter } from "./model.js";
import { prepareDocument, type PreparedDocument } from "./prepare.js";
import { storeDocument, type StoreResult } from "./store.js";

// Background ingestion jobs, kept in the ingestion_jobs table (no Redis).
// POST /v1/ingestion inserts a 'queued' row. A worker loop claims the oldest
// queued row with SELECT ... FOR UPDATE SKIP LOCKED (so two workers never take
// the same job), marks it 'running', and updates done/total as chunks are
// processed. The job ends as 'succeeded' (with a per-document result) or
// 'failed' (with its error message).

export type JobStatus = "queued" | "running" | "succeeded" | "failed";

export type Job = {
  id: string;
  status: JobStatus;
  total: number;
  done: number;
  error: string | null;
  result: unknown;
  createdAt: string;
  updatedAt: string;
};

export interface JobStore {
  create(): Promise<string>;
  get(id: string): Promise<Job | null>;
}

type JobRow = {
  id: string;
  status: JobStatus;
  total: number;
  done: number;
  error: string | null;
  result: unknown;
  created_at: Date;
  updated_at: Date;
};

const toJob = (r: JobRow): Job => ({
  id: r.id,
  status: r.status,
  total: r.total,
  done: r.done,
  error: r.error,
  result: r.result,
  createdAt: r.created_at.toISOString(),
  updatedAt: r.updated_at.toISOString(),
});

export class PgJobStore implements JobStore {
  constructor(private readonly pool: pg.Pool) {}

  async create(): Promise<string> {
    const res = await query<{ id: string }>(this.pool, "creating an ingestion job", "INSERT INTO ingestion_jobs DEFAULT VALUES RETURNING id");
    return res.rows[0]!.id;
  }

  async get(id: string): Promise<Job | null> {
    const res = await query<JobRow>(this.pool, "reading an ingestion job", "SELECT * FROM ingestion_jobs WHERE id = $1", [id]);
    return res.rows[0] ? toJob(res.rows[0]) : null;
  }
}

/** Claims the oldest queued job, or returns null. Safe with several workers. */
export async function claimNextJob(pool: pg.Pool): Promise<string | null> {
  return withTransaction(pool, async (client) => {
    const res = await query<{ id: string }>(
      client,
      "claiming an ingestion job",
      `SELECT id FROM ingestion_jobs WHERE status = 'queued'
        ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1`,
    );
    const id = res.rows[0]?.id;
    if (!id) return null;
    await query(client, "starting an ingestion job", "UPDATE ingestion_jobs SET status = 'running', updated_at = now() WHERE id = $1", [id]);
    return id;
  });
}

/** Jobs left 'running' by a stopped server can never finish; mark them failed. */
export async function failInterruptedJobs(pool: pg.Pool): Promise<number> {
  const res = await query(
    pool,
    "failing interrupted ingestion jobs",
    `UPDATE ingestion_jobs SET status = 'failed', error = 'Interrupted: the server stopped while this job was running.', updated_at = now()
      WHERE status = 'running'`,
  );
  return res.rowCount ?? 0;
}

export type IngestionDeps = {
  manifestPath: string;
  chunkSizeTokens: number;
  chunkOverlapTokens: number;
  getTokenCounter: () => Promise<TokenCounter>;
  getEmbedder: () => Promise<Embedder>;
  log?: (message: string) => void;
};

/** Runs one claimed job to the end. Never throws: failures are stored on the job. */
export async function runJob(pool: pg.Pool, jobId: string, deps: IngestionDeps): Promise<Job> {
  const setProgress = (done: number, total?: number) =>
    query(
      pool,
      "updating job progress",
      `UPDATE ingestion_jobs SET done = $2, total = COALESCE($3, total), updated_at = now() WHERE id = $1`,
      [jobId, done, total ?? null],
    );
  try {
    const entries = readManifest(deps.manifestPath); // refuses while any value is "TODO"
    const counter = await deps.getTokenCounter();
    const prepared: PreparedDocument[] = [];
    for (const entry of entries) {
      deps.log?.(`Preparing ${entry.file}`);
      prepared.push(
        await prepareDocument(entry, counter, {
          chunkSizeTokens: deps.chunkSizeTokens,
          chunkOverlapTokens: deps.chunkOverlapTokens,
        }),
      );
    }
    const total = prepared.reduce((s, p) => s + p.chunks.length, 0);
    await setProgress(0, total);

    const embedder = await deps.getEmbedder();
    const results: (StoreResult & { stats: PreparedDocument["stats"] })[] = [];
    let doneBefore = 0;
    for (const doc of prepared) {
      deps.log?.(`Storing ${doc.entry.file} (${doc.chunks.length} chunks)`);
      const result = await storeDocument(pool, doc, embedder, (n) => setProgress(doneBefore + n).then(() => {}));
      doneBefore += doc.chunks.length;
      results.push({ ...result, stats: doc.stats });
    }
    await query(
      pool,
      "finishing an ingestion job",
      `UPDATE ingestion_jobs SET status = 'succeeded', done = total, result = $2, updated_at = now() WHERE id = $1`,
      [jobId, JSON.stringify(results.map(({ stats: _stats, ...r }) => r))],
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    await query(
      pool,
      "failing an ingestion job",
      `UPDATE ingestion_jobs SET status = 'failed', error = $2, updated_at = now() WHERE id = $1`,
      [jobId, message],
    ).catch(() => {});
  }
  return (await new PgJobStore(pool).get(jobId))!;
}

/** Polls for queued jobs and runs them one at a time. Returns a stop function. */
export function startWorker(pool: pg.Pool, deps: IngestionDeps, intervalMs = 1000): () => void {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  const tick = async () => {
    if (stopped) return;
    try {
      let id = await claimNextJob(pool);
      while (id && !stopped) {
        deps.log?.(`Ingestion job ${id} started`);
        const job = await runJob(pool, id, deps);
        deps.log?.(`Ingestion job ${id} ${job.status}`);
        id = await claimNextJob(pool);
      }
    } catch (error) {
      deps.log?.(`Ingestion worker error: ${error instanceof Error ? error.message : "unknown"}`);
    }
    if (!stopped) timer = setTimeout(tick, intervalMs);
  };
  timer = setTimeout(tick, 0);
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}
