import pg from "pg";
import { runMigrations } from "../db/migrate.js";
import { adminDatabaseUrl, TEST_DATABASE, testDatabaseUrl } from "./testDb.js";

// Recreates the legalrag_test database and applies all migrations once per run.
export default async function setup(): Promise<void> {
  const admin = new pg.Client({ connectionString: adminDatabaseUrl() });
  await admin.connect();
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DATABASE} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DATABASE}`);
  } finally {
    await admin.end();
  }
  const pool = new pg.Pool({ connectionString: testDatabaseUrl() });
  try {
    await runMigrations(pool);
  } finally {
    await pool.end();
  }
}
