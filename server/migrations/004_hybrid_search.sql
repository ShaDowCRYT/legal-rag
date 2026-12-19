-- 004_hybrid_search: keyword search for hybrid retrieval (Phase 5A).
--
-- search_tsv: a full-text index of each chunk's citation label, heading and text,
-- kept up to date by Postgres itself (a generated column). Text search
-- configuration 'english': it stems words (petition, petitions, petitioned -> petit)
-- and drops stop words (of, the), while keeping numbers and references such as
-- "s.17" and "r.15" as single tokens.

ALTER TABLE chunks
  ADD COLUMN search_tsv tsvector
  GENERATED ALWAYS AS (
    to_tsvector('english', coalesce(citation_label, '') || ' ' || coalesce(metadata->>'heading', '') || ' ' || text)
  ) STORED;

CREATE INDEX chunks_search_tsv_idx ON chunks USING gin (search_tsv);

-- Which retrieval mode answered each question.
ALTER TABLE query_logs
  ADD COLUMN retrieval text NOT NULL DEFAULT 'vector' CHECK (retrieval IN ('vector', 'hybrid'));
