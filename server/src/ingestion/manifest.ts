import fs from "node:fs";
import { z } from "zod";

// data/documents.json lists every file to ingest. title, category and date are
// filled in by the owner; ingestion refuses to run while any of them is "TODO".

export const TODO = "TODO";

export const STRUCTURES = ["evidence-act-2011", "matrimonial-causes", "markdown"] as const;
export type Structure = (typeof STRUCTURES)[number];

const todoOr = <T extends z.ZodType>(schema: T) => z.union([z.literal(TODO), schema]);

export const manifestEntrySchema = z.strictObject({
  file: z.string().min(1),
  title: todoOr(z.string().min(1)),
  category: todoOr(z.string().min(1)),
  date: todoOr(z.number().int().min(1800).max(2100)),
  is_test: z.boolean(),
  // Which parser understands this file's layout (technical, set by the developer).
  structure: z.enum(STRUCTURES),
});

export const manifestSchema = z.strictObject({
  documents: z.array(manifestEntrySchema).min(1),
});

export type ManifestEntry = z.infer<typeof manifestEntrySchema>;

/** A manifest entry with every TODO filled in. */
export type ReadyEntry = Omit<ManifestEntry, "title" | "category" | "date"> & {
  title: string;
  category: string;
  date: number;
};

export class ManifestError extends Error {
  override readonly name = "ManifestError";
}

/** Lists every field that is still "TODO", e.g. "data/raw/x.pdf: title". */
export function findTodos(entries: ManifestEntry[]): string[] {
  const todos: string[] = [];
  for (const entry of entries) {
    for (const field of ["title", "category", "date"] as const) {
      if (entry[field] === TODO) todos.push(`${entry.file}: ${field}`);
    }
  }
  return todos;
}

/** Validates the manifest and refuses (throws) while any value is "TODO". */
export function parseManifest(json: unknown): ReadyEntry[] {
  const parsed = manifestSchema.safeParse(json);
  if (!parsed.success) {
    const where = parsed.error.issues.map((issue) => issue.path.join(".") || "(root)");
    throw new ManifestError(`data/documents.json is not valid at: ${[...new Set(where)].join(", ")}`);
  }
  const todos = findTodos(parsed.data.documents);
  if (todos.length > 0) {
    throw new ManifestError(
      `Ingestion refused: ${todos.length} value(s) in the manifest are still "TODO". Fill them in first:\n  ${todos.join("\n  ")}`,
    );
  }
  const files = parsed.data.documents.map((d) => d.file);
  const duplicate = files.find((file, index) => files.indexOf(file) !== index);
  if (duplicate) throw new ManifestError(`The manifest lists ${duplicate} twice.`);
  return parsed.data.documents as ReadyEntry[];
}

export function readManifest(path: string): ReadyEntry[] {
  let json: unknown;
  try {
    json = JSON.parse(fs.readFileSync(path, "utf8"));
  } catch (error) {
    throw new ManifestError(`Could not read the manifest: ${(error as Error).message}`);
  }
  return parseManifest(json);
}
