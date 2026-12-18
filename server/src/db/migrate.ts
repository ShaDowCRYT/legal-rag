import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type pg from "pg";
import { query, withTransaction } from "./pool.js";

// A small migration runner. Every *.sql file in server/migrations runs once,
// in name order, each inside its own transaction. Applied names are stored in
// schema_migrations.

export const MIGRATIONS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../migrations",
);

export function listMigrationFiles(dir = MIGRATIONS_DIR): string[] {
  return fs
    .readdirSync(dir)
    .filter((name) => /^\d{3}_[a-z0-9_]+\.sql$/.test(name))
    .sort();
}

export async function runMigrations(
  pool: pg.Pool,
  dir = MIGRATIONS_DIR,
): Promise<{ applied: string[]; skipped: string[] }> {
  await query(
    pool,
    "creating schema_migrations",
    `CREATE TABLE IF NOT EXISTS schema_migrations (
       name text PRIMARY KEY,
       applied_at timestamptz NOT NULL DEFAULT now()
     )`,
  );
  const done = await query<{ name: string }>(
    pool,
    "reading schema_migrations",
    "SELECT name FROM schema_migrations",
  );
  const already = new Set(done.rows.map((row) => row.name));

  const applied: string[] = [];
  const skipped: string[] = [];
  for (const name of listMigrationFiles(dir)) {
    if (already.has(name)) {
      skipped.push(name);
      continue;
    }
    const sql = fs.readFileSync(path.join(dir, name), "utf8");
    await withTransaction(pool, async (client) => {
      await query(client, `running migration ${name}`, sql);
      await query(client, `recording migration ${name}`, "INSERT INTO schema_migrations (name) VALUES ($1)", [name]);
    });
    applied.push(name);
  }
  return { applied, skipped };
}
