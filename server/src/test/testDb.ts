import pg from "pg";
import { loadDotEnv } from "../config/paths.js";
import { isLocalHost } from "../config/startupGuard.js";

export const TEST_DATABASE = "legalrag_test";

/** DATABASE_URL from .env, checked to be the local database on port 5442. */
export function adminDatabaseUrl(): string {
  loadDotEnv();
  const raw = process.env.DATABASE_URL;
  if (!raw) throw new Error("Database tests need DATABASE_URL in .env (local database on port 5442).");
  const url = new URL(raw);
  if (!isLocalHost(url.hostname) || url.port !== "5442") {
    throw new Error("Database tests only run against the local database on localhost:5442.");
  }
  return raw;
}

/** The same server, but the legalrag_test database. */
export function testDatabaseUrl(): string {
  const url = new URL(adminDatabaseUrl());
  url.pathname = `/${TEST_DATABASE}`;
  return url.toString();
}

export function testPool(): pg.Pool {
  return new pg.Pool({ connectionString: testDatabaseUrl(), max: 5 });
}

export async function resetTables(pool: pg.Pool): Promise<void> {
  await pool.query("TRUNCATE documents, chunks, embedding_cache, ingestion_jobs, query_logs, rate_limits RESTART IDENTITY CASCADE");
}
