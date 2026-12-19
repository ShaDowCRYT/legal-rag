-- 003_query_logs_v2: the Phase 3 shape of query_logs.
-- The Phase 1 table was a placeholder that nothing wrote to, so it is rebuilt.
-- Safety: this migration stops if the old table already holds rows.

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM query_logs) THEN
    RAISE EXCEPTION 'query_logs is not empty; migrate its rows by hand before running 003';
  END IF;
END $$;

DROP TABLE query_logs;

CREATE TABLE query_logs (
  id                        uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at                timestamptz NOT NULL DEFAULT now(),
  source                    text        NOT NULL DEFAULT 'api' CHECK (source IN ('api', 'eval')),
  run_id                    text,                       -- NULL for normal API use
  config                    text,                       -- evaluation configuration, e.g. 'structure-k3'
  question                  text        NOT NULL,
  strategy                  text        NOT NULL CHECK (strategy IN ('fixed', 'structure')),
  k                         integer     NOT NULL,
  filters                   jsonb       NOT NULL DEFAULT '{}'::jsonb,
  retrieved                 jsonb       NOT NULL DEFAULT '[]'::jsonb,  -- [{chunkId, score, rank}]
  cited_chunk_ids           bigint[]    NOT NULL DEFAULT '{}',
  answer                    text,
  refused                   boolean     NOT NULL DEFAULT false,
  refusal_reason            text        CHECK (refusal_reason IN ('threshold', 'model', 'post-check', 'error')),
  flagged                   boolean     NOT NULL DEFAULT false,
  answer_model              text,
  retrieval_ms              integer,
  model_ms                  integer,
  total_ms                  integer     NOT NULL,
  prompt_tokens             integer     NOT NULL DEFAULT 0,
  completion_tokens         integer     NOT NULL DEFAULT 0,
  prompt_cache_hit_tokens   integer     NOT NULL DEFAULT 0,
  prompt_cache_miss_tokens  integer     NOT NULL DEFAULT 0,
  peak                      boolean     NOT NULL,
  cost_usd                  numeric(14, 8),             -- NULL only when prices are not configured
  error_code                text,
  client_key                text                        -- SHA-256 of the client IP (never the IP itself)
);

CREATE INDEX query_logs_created_at_idx ON query_logs (created_at);
CREATE INDEX query_logs_run_idx ON query_logs (source, run_id);
