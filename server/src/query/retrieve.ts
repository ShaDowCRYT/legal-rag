import type pg from "pg";
import { z } from "zod";
import { query, toVectorLiteral, withTransaction } from "../db/pool.js";
import { fuse } from "./fusion.js";
import { parseReferences, ruleNumberPattern } from "./references.js";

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
export type RetrievalMode = "vector" | "hybrid";
export const RETRIEVAL_MODES = ["vector", "hybrid"] as const;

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
  /** Hybrid mode only: RRF score, rank in each list, and whether a provision reference matched. */
  hybrid?: { rrf: number; vecRank: number | null; kwRank: number | null; refMatch: boolean };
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

// ---------------------------------------------------------------- hybrid search
//
// Two ranked lists, combined with Reciprocal Rank Fusion (fusion.ts):
//   1. VECTOR list: the nearest chunks by cosine distance (the question embedded WITH
//      the query prefix, exactly as in vector mode).
//   2. KEYWORD list: first the chunks whose stored instrument + refs match a provision
//      reference in the question ("section 17 of the Evidence Act"), then the chunks
//      that match the question's words in full-text search (search_tsv, ranked with
//      ts_rank_cd). The keyword list uses the RAW question (no query prefix).
// Both lists come from the same "base" set, which applies EVERY filter (strategy,
// test documents, category, document ids, years) inside this one SQL statement.
// Every candidate keeps its vector distance, so the similarity threshold can use
// the real vector similarity even for chunks found only by keyword.

export const HYBRID_CANDIDATES = 50;

export const HYBRID_SQL = `
  WITH base AS (
    SELECT c.id, c.citation_label, c.page, c.text, c.metadata, c.document_id, d.title, d.is_test,
           c.embedding <=> $1::vector AS distance, c.search_tsv
      FROM chunks c
      JOIN documents d ON d.id = c.document_id
     WHERE c.strategy = $2
       AND c.embedding IS NOT NULL
       AND ($3::boolean OR d.is_test = false)
       AND ($4::text[] IS NULL OR d.category = ANY($4::text[]))
       AND ($5::bigint[] IS NULL OR d.id = ANY($5::bigint[]))
       AND ($6::int IS NULL OR d.date >= $6::int)
       AND ($7::int IS NULL OR d.date <= $7::int)
  ),
  q AS (
    -- The question's words, stemmed with the 'english' configuration, joined with OR.
    SELECT to_tsquery('simple', string_agg(quote_literal(l), ' | ')) AS query
      FROM unnest(tsvector_to_array(to_tsvector('english', $8::text))) AS l
  ),
  vec AS (
    SELECT id, row_number() OVER (ORDER BY distance) AS r FROM base ORDER BY distance LIMIT $13
  ),
  ref AS (
    SELECT id, row_number() OVER (ORDER BY distance) AS r
      FROM base b
     WHERE ($9::text[] IS NOT NULL AND (b.metadata->'refs') ?| $9::text[]
            AND ($10::text[] IS NULL OR b.metadata->>'instrument' = ANY($10::text[])))
        OR ($11::text[] IS NOT NULL AND (b.metadata->'refs') ?| $11::text[])
        OR ($12::text IS NOT NULL AND EXISTS (
              SELECT 1 FROM jsonb_array_elements_text(b.metadata->'refs') x WHERE x ~ $12::text))
     ORDER BY distance LIMIT $13
  ),
  fts AS (
    SELECT b.id, row_number() OVER (ORDER BY ts_rank_cd(b.search_tsv, q.query) DESC, b.distance) AS r
      FROM base b, q
     WHERE q.query IS NOT NULL AND b.search_tsv @@ q.query
     ORDER BY ts_rank_cd(b.search_tsv, q.query) DESC, b.distance LIMIT $13
  ),
  kw AS (
    -- Reference matches first, then full-text matches; each chunk once.
    SELECT id, row_number() OVER (ORDER BY grp, r) AS r
      FROM (SELECT DISTINCT ON (id) id, grp, r
              FROM (SELECT id, 0 AS grp, r FROM ref UNION ALL SELECT id, 1 AS grp, r FROM fts) all_kw
             ORDER BY id, grp, r) one_each
  )
  SELECT b.id, b.citation_label, b.page, b.text, b.metadata, b.document_id, b.title, b.is_test, b.distance,
         vec.r AS vec_rank, kw.r AS kw_rank, (ref.id IS NOT NULL) AS ref_match
    FROM base b
    LEFT JOIN vec ON vec.id = b.id
    LEFT JOIN kw ON kw.id = b.id
    LEFT JOIN ref ON ref.id = b.id
   WHERE vec.id IS NOT NULL OR kw.id IS NOT NULL`;

export function hybridParams(args: { embedding: number[]; strategy: Strategy; filters: Filters; queryText: string }): unknown[] {
  const refs = parseReferences(args.queryText);
  return [
    toVectorLiteral(args.embedding),
    args.strategy,
    args.filters.includeTestDocuments,
    args.filters.categories ?? null,
    args.filters.documentIds ?? null,
    args.filters.dateFrom ?? null,
    args.filters.dateTo ?? null,
    args.queryText,
    refs.sections.length ? refs.sections : null,
    refs.instruments.length ? refs.instruments : null,
    refs.rules.length ? refs.rules : null,
    ruleNumberPattern(refs.ruleNumbers),
    HYBRID_CANDIDATES,
  ];
}

type HybridRow = Row & { vec_rank: string | null; kw_rank: string | null; ref_match: boolean };

export async function retrieveHybrid(
  pool: pg.Pool,
  args: { embedding: number[]; strategy: Strategy; k: number; filters: Filters; queryText: string },
): Promise<RetrievedChunk[]> {
  const res = await query<HybridRow>(pool, "retrieving chunks (hybrid)", HYBRID_SQL, hybridParams(args));
  const candidates = res.rows.map((row) => ({
    ...rowToChunk(row),
    id: Number(row.id),
    vecRank: row.vec_rank === null ? null : Number(row.vec_rank),
    kwRank: row.kw_rank === null ? null : Number(row.kw_rank),
    refMatch: row.ref_match,
    similarity: toSimilarity(Number(row.distance)),
  }));
  return fuse(candidates, args.k).map(({ id: _id, vecRank, kwRank, refMatch, similarity: _s, rrf, ...chunk }) => ({
    ...chunk,
    hybrid: { rrf, vecRank, kwRank, refMatch },
  }));
}

export type RetrieveArgs = {
  embedding: number[];
  strategy: Strategy;
  k: number;
  filters: Filters;
  /** "vector" (default) or "hybrid". */
  mode?: RetrievalMode;
  /** The user's question WITHOUT the query prefix (used by the keyword list only). */
  queryText?: string;
};

export interface Retriever {
  retrieve(args: RetrieveArgs): Promise<RetrievedChunk[]>;
}

export class PgRetriever implements Retriever {
  constructor(private readonly pool: pg.Pool) {}
  retrieve(args: RetrieveArgs) {
    if ((args.mode ?? "vector") === "hybrid") {
      if (args.queryText === undefined) throw new Error("Hybrid retrieval needs the question text.");
      return retrieveHybrid(this.pool, { ...args, queryText: args.queryText });
    }
    return retrieve(this.pool, args);
  }
}
