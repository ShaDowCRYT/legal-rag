import type pg from "pg";
import { PG_UNIQUE_VIOLATION, DbError } from "../db/errors.js";
import { query, toVectorLiteral, withTransaction } from "../db/pool.js";
import type { Embedder } from "./model.js";
import { sha256, type PreparedDocument } from "./prepare.js";

// Saving a prepared document.
// - No duplicates: a file whose SHA-256 is already in documents is not stored
//   again (only its title/category/date are refreshed from the manifest). Chunks
//   are unique per (document_id, strategy, content_hash).
// - Embedding cache: a chunk text is embedded only if embedding_cache has no
//   vector for it (key = SHA-256 of model name + newline + text). Documents get NO
//   query prefix.
// - A changed file (new hash) becomes a new document row; older rows with the
//   same source_path are deleted (their chunks go with them), so retrieval
//   never sees two versions of one file.
// - Same file but different chunks (for example a new title in the manifest,
//   new chunk settings or a parser fix): the document row is kept and its chunks
//   are replaced ("rechunked"). Texts already in the cache are not embedded again.

export const EMBED_BATCH_SIZE = 16;

export type StoreResult = {
  file: string;
  documentId: number;
  status: "new" | "unchanged" | "rechunked";
  chunks: number;
  newChunks: number;
  newEmbeddings: number;
  cacheHits: number;
  replacedDocuments: number;
};

export function cacheKey(model: string, text: string): string {
  // Model names never contain a newline, so this key is unambiguous.
  return sha256(`${model}\n${text}`);
}

type Tx = pg.PoolClient;

/** JSON with object keys sorted, because Postgres jsonb does not keep key order. */
export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/** One line per chunk: if two lists of signatures are equal, the stored chunks are the same. */
function signature(c: { strategy: string; ordinal: number; citationLabel: string; text: string; page: number | null; metadata: unknown }): string {
  return [c.strategy, c.ordinal, c.citationLabel, c.page ?? "", sha256(c.text), sha256(stableJson(c.metadata))].join("|");
}

async function insertChunks(client: Tx, documentId: number, chunks: PreparedDocument["chunks"], keys: string[]): Promise<number> {
  let inserted = 0;
  for (let i = 0; i < chunks.length; i += 1) {
    const c = chunks[i]!;
    const res = await query(
      client,
      "inserting a chunk",
      `INSERT INTO chunks (document_id, strategy, ordinal, page, section, citation_label, text,
                           token_count, content_hash, embedding, metadata)
       SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9, e.embedding, $11
         FROM embedding_cache e WHERE e.text_hash = $10
       ON CONFLICT (document_id, strategy, content_hash) DO NOTHING`,
      [
        documentId, c.strategy, c.ordinal, c.page, c.section, c.citationLabel, c.text,
        c.tokenCount, sha256(c.text), keys[i], JSON.stringify(c.metadata),
      ],
    );
    inserted += res.rowCount ?? 0;
  }
  return inserted;
}

/** Looks up which texts already have a cached embedding. */
async function cachedKeys(db: pg.Pool, keys: string[]): Promise<Set<string>> {
  if (keys.length === 0) return new Set();
  const res = await query<{ text_hash: string }>(
    db,
    "reading the embedding cache",
    "SELECT text_hash FROM embedding_cache WHERE text_hash = ANY($1::text[])",
    [keys],
  );
  return new Set(res.rows.map((r) => r.text_hash));
}

export async function storeDocument(
  pool: pg.Pool,
  prepared: PreparedDocument,
  embedder: Embedder,
  onProgress: (processedChunks: number) => Promise<void> | void = () => {},
): Promise<StoreResult> {
  const { entry, fileHash, chunks, stats } = prepared;
  const keys = chunks.map((c) => cacheKey(embedder.model, c.text));
  const uniqueKeys = [...new Set(keys)];

  // 1. Embed every text that is not cached yet (outside any transaction: this is the slow part).
  const cached = await cachedKeys(pool, uniqueKeys);
  const missing = uniqueKeys.filter((k) => !cached.has(k));
  const textByKey = new Map(keys.map((k, i) => [k, chunks[i]!.text]));
  let processed = chunks.length - missing.length;
  await onProgress(processed);
  let newEmbeddings = 0;
  for (let i = 0; i < missing.length; i += EMBED_BATCH_SIZE) {
    const batch = missing.slice(i, i + EMBED_BATCH_SIZE);
    const vectors = await embedder.embedDocuments(batch.map((k) => textByKey.get(k)!));
    for (let j = 0; j < batch.length; j += 1) {
      const res = await query(
        pool,
        "writing the embedding cache",
        `INSERT INTO embedding_cache (text_hash, model, embedding) VALUES ($1, $2, $3::vector)
         ON CONFLICT (text_hash) DO NOTHING`,
        [batch[j], embedder.model, toVectorLiteral(vectors[j]!)],
      );
      newEmbeddings += res.rowCount ?? 0;
    }
    processed += batch.length;
    await onProgress(processed);
  }
  const cacheHits = keys.length - missing.length;

  // 2. Document and chunks, in one transaction.
  try {
    return await withTransaction(pool, async (client) => {
      const existing = await query<{ id: string }>(
        client,
        "looking up the document",
        "SELECT id FROM documents WHERE content_hash = $1",
        [fileHash],
      );
      if (existing.rows[0]) {
        const documentId = Number(existing.rows[0].id);
        await query(
          client,
          "refreshing document details",
          `UPDATE documents SET title = $2, category = $3, date = $4, is_test = $5, source_path = $6, stats = $7 WHERE id = $1`,
          [documentId, entry.title, entry.category, entry.date, entry.is_test, entry.file, JSON.stringify(stats)],
        );
        const stored = await query<{ strategy: string; ordinal: number; citation_label: string; page: number | null; text: string; metadata: unknown }>(
          client,
          "reading stored chunks",
          "SELECT strategy, ordinal, citation_label, page, text, metadata FROM chunks WHERE document_id = $1 ORDER BY strategy, ordinal",
          [documentId],
        );
        const storedSig = stored.rows.map((r) => signature({ ...r, citationLabel: r.citation_label })).sort();
        const preparedSig = chunks.map(signature).sort();
        if (storedSig.join("\n") !== preparedSig.join("\n")) {
          await query(client, "removing old chunks", "DELETE FROM chunks WHERE document_id = $1", [documentId]);
          const newChunks = await insertChunks(client, documentId, chunks, keys);
          return {
            file: entry.file,
            documentId,
            status: "rechunked" as const,
            chunks: chunks.length,
            newChunks,
            newEmbeddings,
            cacheHits,
            replacedDocuments: 0,
          };
        }
        // Fill any chunk that is missing its embedding (e.g. after an interrupted run).
        await query(
          client,
          "filling missing chunk embeddings",
          `UPDATE chunks c SET embedding = e.embedding
             FROM embedding_cache e
            WHERE c.document_id = $1 AND c.embedding IS NULL
              AND e.text_hash = encode(sha256(convert_to($2 || chr(10) || c.text, 'UTF8')), 'hex')`,
          [documentId, embedder.model],
        );
        return {
          file: entry.file,
          documentId,
          status: "unchanged" as const,
          chunks: chunks.length,
          newChunks: 0,
          newEmbeddings,
          cacheHits,
          replacedDocuments: 0,
        };
      }

      const inserted = await query<{ id: string }>(
        client,
        "inserting the document",
        `INSERT INTO documents (title, source_path, content_hash, date, category, is_test, stats)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [entry.title, entry.file, fileHash, entry.date, entry.category, entry.is_test, JSON.stringify(stats)],
      );
      const documentId = Number(inserted.rows[0]!.id);

      const newChunks = await insertChunks(client, documentId, chunks, keys);

      const replaced = await query(
        client,
        "removing older versions of the file",
        "DELETE FROM documents WHERE source_path = $1 AND id <> $2",
        [entry.file, documentId],
      );

      return {
        file: entry.file,
        documentId,
        status: "new" as const,
        chunks: chunks.length,
        newChunks,
        newEmbeddings,
        cacheHits,
        replacedDocuments: replaced.rowCount ?? 0,
      };
    });
  } catch (error) {
    // Another job stored the same file at the same moment: report it as unchanged.
    if (error instanceof DbError && error.pgCode === PG_UNIQUE_VIOLATION) {
      const row = await query<{ id: string }>(pool, "looking up the document", "SELECT id FROM documents WHERE content_hash = $1", [fileHash]);
      if (row.rows[0]) {
        return {
          file: entry.file,
          documentId: Number(row.rows[0].id),
          status: "unchanged",
          chunks: chunks.length,
          newChunks: 0,
          newEmbeddings,
          cacheHits,
          replacedDocuments: 0,
        };
      }
    }
    throw error;
  }
}
