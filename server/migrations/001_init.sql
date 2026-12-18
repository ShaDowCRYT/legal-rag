-- 001_init: Phase 1 schema for legal-rag.
-- Run with: cd server; npm run db:migrate

CREATE EXTENSION IF NOT EXISTS vector;

-- One row per ingested source file version. content_hash is the SHA-256 of the
-- file bytes, so an unchanged file is never stored twice.
CREATE TABLE documents (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  title        text        NOT NULL,
  source_path  text        NOT NULL,
  content_hash text        NOT NULL UNIQUE,
  date         integer     NOT NULL,          -- year of the Act, from data/documents.json
  category     text        NOT NULL,
  is_test      boolean     NOT NULL DEFAULT false,
  stats        jsonb       NOT NULL DEFAULT '{}'::jsonb,  -- clean-up and ToC counts, read by ingest-report
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX documents_source_path_idx ON documents (source_path);

-- One row per chunk, for each chunking strategy ('fixed' or 'structure').
CREATE TABLE chunks (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  document_id    bigint      NOT NULL REFERENCES documents (id) ON DELETE CASCADE,
  strategy       text        NOT NULL CHECK (strategy IN ('fixed', 'structure')),
  ordinal        integer     NOT NULL,         -- position within the document and strategy
  page           integer,                      -- first PDF page of the chunk (NULL for Markdown)
  section        text,                         -- e.g. "s.84", "Order V r.15", "First Schedule"
  citation_label text        NOT NULL,         -- e.g. "Evidence Act 2011, s.84"
  text           text        NOT NULL,
  token_count    integer     NOT NULL CHECK (token_count BETWEEN 1 AND 512),
  content_hash   text        NOT NULL,         -- SHA-256 of text
  embedding      vector(384),
  metadata       jsonb       NOT NULL DEFAULT '{}'::jsonb,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (document_id, strategy, content_hash)
);

CREATE INDEX chunks_document_strategy_idx ON chunks (document_id, strategy);

-- HNSW index for cosine similarity. m and ef_construction are pgvector's
-- defaults; see ARCHITECTURE.md for what they mean and why HNSW.
CREATE INDEX chunks_embedding_hnsw_idx ON chunks
  USING hnsw (embedding vector_cosine_ops) WITH (m = 16, ef_construction = 64);

-- Embedding cache: the same text (for the same model) is never embedded twice.
-- text_hash = SHA-256 of model name + newline + text.
CREATE TABLE embedding_cache (
  text_hash  text        PRIMARY KEY,
  model      text        NOT NULL,
  embedding  vector(384) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Background ingestion jobs. Workers claim rows with FOR UPDATE SKIP LOCKED.
CREATE TABLE ingestion_jobs (
  id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  status     text        NOT NULL DEFAULT 'queued'
                         CHECK (status IN ('queued', 'running', 'succeeded', 'failed')),
  total      integer     NOT NULL DEFAULT 0,
  done       integer     NOT NULL DEFAULT 0,
  error      text,
  result     jsonb,                            -- per-document summary when the job succeeds
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX ingestion_jobs_queued_idx ON ingestion_jobs (created_at) WHERE status = 'queued';

-- Query logs for Phase 3. Nothing writes to this table yet.
-- The columns are listed in AGENTS.md ("query_logs columns").
CREATE TABLE query_logs (
  id                   uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at           timestamptz NOT NULL DEFAULT now(),
  question             text        NOT NULL,
  strategy             text        NOT NULL CHECK (strategy IN ('fixed', 'structure')),
  top_k                integer     NOT NULL,
  retrieved_chunk_ids  bigint[]    NOT NULL DEFAULT '{}',
  retrieval_scores     real[]      NOT NULL DEFAULT '{}',
  answer               text,
  refused              boolean     NOT NULL DEFAULT false,
  answer_model         text,
  prompt_tokens        integer,
  completion_tokens    integer,
  cache_hit_tokens     integer,
  cache_miss_tokens    integer,
  price_period         text        CHECK (price_period IN ('peak', 'offpeak')),
  cost_usd             numeric(12, 6),
  latency_ms           integer,
  error                text,
  client_key           text                    -- hashed client identifier for Postgres rate limiting
);

CREATE INDEX query_logs_created_at_idx ON query_logs (created_at);
CREATE INDEX query_logs_client_key_created_at_idx ON query_logs (client_key, created_at);
