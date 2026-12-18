import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { REPO_ROOT } from "../config/paths.js";
import { ManifestError, parseManifest, readManifest } from "./manifest.js";

const ready = {
  file: "data/raw/x.pdf",
  title: "Evidence Act 2011",
  category: "evidence",
  date: 2011,
  is_test: false,
  structure: "evidence-act-2011",
};

describe("document manifest", () => {
  it("accepts a manifest with every value filled in", () => {
    expect(parseManifest({ documents: [ready] })).toHaveLength(1);
  });

  // Negative controls.
  it.each(["title", "category", "date"])('refuses while %s is "TODO"', (field) => {
    expect(() => parseManifest({ documents: [{ ...ready, [field]: "TODO" }] })).toThrow(
      new RegExp(`still "TODO"[\\s\\S]*data/raw/x.pdf: ${field}`),
    );
  });

  it("refuses unknown fields, a bad date and a duplicate file", () => {
    expect(() => parseManifest({ documents: [{ ...ready, extra: 1 }] })).toThrow(ManifestError);
    expect(() => parseManifest({ documents: [{ ...ready, date: 11 }] })).toThrow(ManifestError);
    expect(() => parseManifest({ documents: [ready, ready] })).toThrow(/twice/);
  });

  it("the real data/documents.json is valid JSON, fully filled in, and lists the injection test file", () => {
    const entries = readManifest(path.join(REPO_ROOT, "data", "documents.json"));
    expect(entries.map((e) => e.file)).toContain("data/test/injection-test.md");
    expect(entries.find((e) => e.file === "data/test/injection-test.md")).toMatchObject({ is_test: true, category: "test" });
  });

  // Negative control: the same reader refuses broken JSON (for example extra closing brackets).
  it("refuses a manifest file that is not valid JSON", () => {
    const file = path.join(os.tmpdir(), `legalrag-bad-manifest-${process.pid}.json`);
    fs.writeFileSync(file, '{"documents": []}\n  }\n  ]\n}\n');
    expect(() => readManifest(file)).toThrow(/Could not read the manifest/);
    fs.rmSync(file);
  });
});
