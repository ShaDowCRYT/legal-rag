import type pg from "pg";
import { z } from "zod";
import { query, toVectorLiteral, withTransaction } from "../db/pool.js";

// Retrieval: ONE SQL query does the vector search AND every filter, in the same
// WHERE clause. Filters (including "no test documents unless asked") are applied
// inside the database, before anything can reach the answer model. Nothing is
// filtered afterwards in code.
//
// Distance vs similarity: pgvector's <=> operator returns cosine DISTANCE
// (0 = same direction, 2 = opposite). Everything this module returns is
// SIMILARITY = 1 - distance (1 = same direction). toSimilarity() is the only
// place that converts.
//
// Filtered HNSW search: an HNSW index finds the nearest neighbours first and
// applies the WHERE filter afterwards, so a filtered query could return fewer
// than k rows. pgvector 1.0.0 fixes this with iterative index scans: when too
// many candidates are filtered out, the scan continues to the next nearest
// neighbours until k rows pass the filter (or hnsw.max_scan_tuples is reached).
// pgvector 1.0.0 turns this on by default (CHANGELOG 1.0.0, README "Upgrade
// Notes, 1.0"); we still set it explicitly for each query (SET LOCAL), so the
// behaviour does not depend on a server default someone might change.
// strict_order keeps the results exactly ordered by distance.

export const ITERATIVE_SCAN_MODE = "strict_order";

export const filtersSchema = z.strictObject({
  categories: z.array(z.string().min(1).max(100)).min(1).max(20).optional(),
  documentIds: z.array(z.number().int().positive()).min(1).max(50).optional(),
  dateFrom: z.number().int().min(1800).max(2100).optional(),
  dateTo: z.number().int().min(1800).max(2100).optional(),
  includeTestDocuments: z.boolean().default(false),
});

export type Filters = z.infer<typeof filtersSchema>;
export type Strategy = "fixed" | "structure";

export type RetrievedChunk = {
  chunkId: number;
  label: string;
  page: number | null;
  text: string;
  documentId: number;
  documentTitle: string;
  isTest: boolean;
  /** Cosine SIMILARITY (1 - distance). Higher is closer. */
  score: number;
  refs: string[];
  instrument: string;
};

/** The ONLY conversion from pgvector cosine distance to similarity. */
export function toSimilarity(cosineDistance: number): number {
  return 1 - cosineDistance;
}

type Row = {
  id: string;
  citation_label: string;
  page: number | null;
  text: string;
  document_id: string;
  title: string;
  is_test: boolean;
  distance: number;
  metadata: { refs?: string[]; instrument?: string };
};

export function rowToChunk(row: Row): RetrievedChunk {
  return {
    chunkId: Number(row.id),
    label: row.citation_label,
    page: row.page,
    text: row.text,
    documentId: Number(row.document_id),
    documentTitle: row.title,
    isTest: row.is_test,
    score: toSimilarity(Number(row.distance)),
    refs: row.metadata.refs ?? [],
    instrument: row.metadata.instrument ?? "",
  };
}

export const RETRIEVAL_SQL = `
  SELECT c.id, c.citation_label, c.page, c.text, c.metadata, c.document_id, d.title, d.is_test,
         c.embedding <=> $1::vector AS distance
    FROM chunks c
    JOIN documents d ON d.id = c.document_id
   WHERE c.strategy = $2
     AND c.embedding IS NOT NULL
     AND ($3::boolean OR d.is_test = false)
     AND ($4::text[] IS NULL OR d.category = ANY($4::text[]))
     AND ($5::bigint[] IS NULL OR d.id = ANY($5::bigint[]))
     AND ($6::int IS NULL OR d.date >= $6::int)
     AND ($7::int IS NULL OR d.date <= $7::int)
   ORDER BY c.embedding <=> $1::vector
   LIMIT $8`;

export function retrievalParams(embedding: number[], strategy: Strategy, k: number, filters: Filters): unknown[] {
  return [
    toVectorLiteral(embedding),
    strategy,
    filters.includeTestDocuments,
    filters.categories ?? null,
    filters.documentIds ?? null,
    filters.dateFrom ?? null,
    filters.dateTo ?? null,
    k,
  ];
}

/**
 * Options for proofs and tests only. The API always uses the defaults.
 * - iterativeScan "off" turns the fix off (negative control).
 * - forceIndex makes Postgres use the HNSW index even when a full scan would be
 *   cheaper (at our small size the planner often scans everything, which hides
 *   the filtering problem).
 */
export type RetrieveOptions = { iterativeScan?: typeof ITERATIVE_SCAN_MODE | "off"; forceIndex?: boolean };

export async function retrieve(
  pool: pg.Pool,
  args: { embedding: number[]; strategy: Strategy; k: number; filters: Filters },
  options: RetrieveOptions = {},
): Promise<RetrievedChunk[]> {
  const mode = options.iterativeScan ?? ITERATIVE_SCAN_MODE;
  if (mode !== "off" && mode !== ITERATIVE_SCAN_MODE) throw new Error("Unknown iterative scan mode.");
  return withTransaction(pool, async (client) => {
    await query(client, "setting the HNSW scan mode", `SET LOCAL hnsw.iterative_scan = ${mode}`);
    if (options.forceIndex) await query(client, "forcing the vector index", "SET LOCAL enable_seqscan = off");
    const res = await query<Row>(
      client,
      "retrieving chunks",
      RETRIEVAL_SQL,
      retrievalParams(args.embedding, args.strategy, args.k, args.filters),
    );
    return res.rows.map(rowToChunk);
  });
}

export interface Retriever {
  retrieve(args: { embedding: number[]; strategy: Strategy; k: number; filters: Filters }): Promise<RetrievedChunk[]>;
}

export class PgRetriever implements Retriever {
  constructor(private readonly pool: pg.Pool) {}
  retrieve(args: { embedding: number[]; strategy: Strategy; k: number; filters: Filters }) {
    return retrieve(this.pool, args);
  }
}
