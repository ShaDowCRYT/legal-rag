import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadDotEnv } from "./paths.js";

// db:migrate and ingest call loadDotEnv() first. For loading Neon from the owner's computer,
// a DATABASE_URL set in the shell must WIN over the one in .env.

const KEYS = ["LEGALRAG_TEST_DB_URL", "LEGALRAG_TEST_ONLY_IN_FILE"];
afterEach(() => {
  for (const k of KEYS) delete process.env[k];
});

function envFile(lines: string[]): string {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "dotenv-")), ".env");
  fs.writeFileSync(file, `${lines.join("\n")}\n`);
  return file;
}

describe("loadDotEnv: the shell wins over .env", () => {
  it("keeps a value already set in the shell", () => {
    process.env.LEGALRAG_TEST_DB_URL = "postgres://shell-host.example:5432/db";
    loadDotEnv(envFile(["LEGALRAG_TEST_DB_URL=postgres://file-host.example:5442/db"]));
    expect(new URL(process.env.LEGALRAG_TEST_DB_URL!).hostname).toBe("shell-host.example");
  });

  // Negative control: the loader does work; a variable NOT set in the shell comes from the file.
  it("loads a value from .env when the shell does not set it", () => {
    loadDotEnv(envFile(["LEGALRAG_TEST_ONLY_IN_FILE=postgres://file-host.example:5442/db"]));
    expect(new URL(process.env.LEGALRAG_TEST_ONLY_IN_FILE!).hostname).toBe("file-host.example");
  });

  it("does nothing when the file does not exist", () => {
    expect(() => loadDotEnv(path.join(os.tmpdir(), "no-such-dir-legalrag", ".env"))).not.toThrow();
  });
});
