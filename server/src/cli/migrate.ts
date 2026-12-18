// Applies the SQL migrations in server/migrations to DATABASE_URL.
// Run: cd server; npm run db:migrate
import { loadEnv } from "../config/env.js";
import { loadDotEnv } from "../config/paths.js";
import { createPool } from "../db/pool.js";
import { runMigrations } from "../db/migrate.js";

loadDotEnv();
const env = loadEnv(process.env);
const pool = createPool(env.DATABASE_URL);
try {
  const { applied, skipped } = await runMigrations(pool);
  console.log(`Migrations applied: ${applied.length} ${JSON.stringify(applied)}`);
  console.log(`Migrations already applied: ${skipped.length} ${JSON.stringify(skipped)}`);
  console.log("PASS  migrations are up to date");
} catch (error) {
  console.error(`FAIL  ${error instanceof Error ? error.message : "unknown error"}`);
  const cause = (error as { cause?: { code?: string; message?: string } }).cause;
  if (cause) console.error(`      Postgres error ${cause.code ?? ""}: ${cause.message ?? ""}`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
