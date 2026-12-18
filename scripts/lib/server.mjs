// Helper for the proof scripts: loads the repo .env and lets a script import the
// server's TypeScript modules (through tsx), so the proofs run the SAME code as the API.
// It never prints DATABASE_URL or any key.

import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const envFile = path.join(root, ".env");
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

export const requireServer = createRequire(path.join(root, "server", "package.json"));
const { tsImport } = await import(pathToFileURL(requireServer.resolve("tsx/esm/api")).href);

/** Imports a server TypeScript file, e.g. importServer("src/query/retrieve.ts"). */
export function importServer(relative) {
  return tsImport(pathToFileURL(path.join(root, "server", relative)).href, import.meta.url);
}

/** Refuses to run unless DATABASE_URL is the LOCAL database on port 5442. */
export function assertLocalDatabase() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set (see .env.example).");
  const u = new URL(url);
  if (u.port !== "5442" || !["localhost", "127.0.0.1"].includes(u.hostname)) {
    throw new Error("This script only runs against the local database on localhost:5442.");
  }
  return url;
}

export function readQuestions() {
  const file = path.join(root, "eval", "questions.json");
  return JSON.parse(fs.readFileSync(file, "utf8")).questions;
}

/** Rank (1-based) of the first chunk whose instrument + ref matches an expected citation, or null. */
export function firstMatchRank(chunks, expectedCitations) {
  const expected = new Set(expectedCitations);
  const i = chunks.findIndex((c) => (c.refs ?? []).some((ref) => expected.has(`${c.instrument}, ${ref}`)));
  return i < 0 ? null : i + 1;
}

export function median(values) {
  if (values.length === 0) return NaN;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export const f3 = (x) => (Number.isFinite(x) ? x.toFixed(3) : "n/a");
