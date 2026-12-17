// Database proof for legal-rag.
// Connects to the LOCAL database on port 5442, enables pgvector,
// and prints the pgvector version with PASS or FAIL.
// Run from the repo root:  node scripts/check-db.mjs
// It never prints the DATABASE_URL or the password.

import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const envFile = path.join(root, ".env");
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

// Use the pg package installed in server/.
const require = createRequire(path.join(root, "server", "package.json"));
const pg = require("pg");

function fail(message) {
  console.log(`FAIL  ${message}`);
  process.exitCode = 1;
}

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) return fail("DATABASE_URL is not set (copy .env.example to .env).");

  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return fail("DATABASE_URL is not a valid URL.");
  }
  console.log(`Target: host ${parsed.hostname}, port ${parsed.port || "5432 (default)"}`);
  if (parsed.port !== "5442" || !["localhost", "127.0.0.1"].includes(parsed.hostname)) {
    return fail("This check only runs against the local database on localhost:5442.");
  }

  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 5000 });
  try {
    await client.connect();
    await client.query("CREATE EXTENSION IF NOT EXISTS vector");
    const { rows } = await client.query(
      "SELECT extversion FROM pg_extension WHERE extname = 'vector'",
    );
    const server = await client.query("SHOW server_version");
    const distance = await client.query("SELECT '[1,0,0]'::vector <=> '[0,1,0]'::vector AS d");

    const version = rows[0]?.extversion;
    console.log(`Postgres version: ${server.rows[0]?.server_version}`);
    console.log(`pgvector version: ${version ?? "(not installed)"}`);
    console.log(`Cosine distance of two perpendicular vectors: ${distance.rows[0]?.d} (expected 1)`);

    if (version && Number(distance.rows[0]?.d) === 1) {
      console.log("PASS  pgvector is installed and working on localhost:5442");
    } else {
      fail("pgvector is not working.");
    }
  } catch (error) {
    // Print the Postgres error code and message only, never the connection string.
    fail(`Database error: ${error.code ?? ""} ${error.message}`.trim());
  } finally {
    await client.end().catch(() => {});
  }
}

await main();
