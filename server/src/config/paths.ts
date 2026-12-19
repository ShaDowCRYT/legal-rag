import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// server/src/config (or server/dist/config) -> repo root
export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

/**
 * Loads the repo-root .env file if it exists (Node's built-in loader). Variables already set
 * in the shell WIN over .env, so `$env:DATABASE_URL = "<Neon URL>"` in PowerShell makes
 * db:migrate and ingest use Neon while .env keeps the local URL (tested in paths.test.ts).
 */
export function loadDotEnv(file: string = path.join(REPO_ROOT, ".env")): void {
  if (fs.existsSync(file)) process.loadEnvFile(file);
}

/** Resolves a path from the manifest or env relative to the repo root. */
export function fromRepoRoot(relative: string): string {
  return path.isAbsolute(relative) ? relative : path.join(REPO_ROOT, relative);
}
