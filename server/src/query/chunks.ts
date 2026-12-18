import type pg from "pg";
import { query } from "../db/pool.js";

export type ChunkView = {
  id: number;
  label: string;
  page: number | null;
  text: string;
  strategy: string;
  document: { id: number; title: string; isTest: boolean };
};

export interface ChunkStore {
  get(id: number): Promise<ChunkView | null>;
}

export class PgChunkStore implements ChunkStore {
  constructor(private readonly pool: pg.Pool) {}
  async get(id: number): Promise<ChunkView | null> {
    const res = await query<{
      id: string; citation_label: string; page: number | null; text: string; strategy: string;
      document_id: string; title: string; is_test: boolean;
    }>(
      this.pool,
      "reading a chunk",
      `SELECT c.id, c.citation_label, c.page, c.text, c.strategy, c.document_id, d.title, d.is_test
         FROM chunks c JOIN documents d ON d.id = c.document_id WHERE c.id = $1`,
      [id],
    );
    const r = res.rows[0];
    if (!r) return null;
    return {
      id: Number(r.id),
      label: r.citation_label,
      page: r.page,
      text: r.text,
      strategy: r.strategy,
      document: { id: Number(r.document_id), title: r.title, isTest: r.is_test },
    };
  }
}
