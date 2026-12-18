# legal-rag architecture

This file explains how the system is built, in simple English. It grows with each phase.

Status: **Phase 1** (schema and ingestion). Retrieval and answers come in Phase 2.

## The big picture

```
data/documents.json ──► ingestion job ──► PostgreSQL + pgvector
 (which files)          (load, clean,      documents, chunks (+ embeddings),
                         find structure,   embedding_cache, ingestion_jobs,
                         chunk, embed)     query_logs (Phase 3)
```

- **server/**: Node 24 + TypeScript + Express API on port 3300.
- **web/**: React app (Vite). Phase 1 has an ingestion screen.
- **Postgres 18 + pgvector** in Docker on localhost:5442 (Neon when hosted).
- **Embeddings** are made locally with `Snowflake/snowflake-arctic-embed-s` (384 numbers per text). No document text is sent to an outside service.

## Ingestion, step by step

All code is in `server/src/ingestion/`.

1. **Manifest** (`manifest.ts`): reads `data/documents.json`. Each entry has `file`, `title`, `category`, `date` (year of the Act), `is_test` and `structure` (which parser to use). Ingestion **refuses to run** while any `title`, `category` or `date` is still `"TODO"`.
2. **Load** (`loaders.ts`): PDFs are read with pdfjs-dist. Text pieces on the same line are joined, and **every line keeps its page number**. Markdown files have no pages (page is empty).
3. **Clean up** (`clean/`):
   - repeated page headers and footers are removed (only lines at the top or bottom of a page that repeat on at least 30% of pages; the two PDFs have none, which the report shows);
   - Unicode hyphens (U+2010, U+2011, U+2012, an en dash inside a word, soft hyphens) become a normal `-`, and words broken across lines are joined (the Matrimonial Causes file writes `non‐consummation` with U+2010);
   - long dotted blanks in the court forms (`..........`) become `....`, because each dot is a token and they carry no meaning.
4. **Structure** (`structure/`): finds the units a lawyer cites, and skips text that is not law:
   - **Evidence Act 2011**: Part and section → label `Evidence Act 2011, s.84`.
   - **Matrimonial Causes Act**: Part and section, and the three Schedules → `Matrimonial Causes Act, s.15`, `Matrimonial Causes Act, First Schedule`.
   - **Matrimonial Causes Rules**: Order, Part and rule, plus the forms and the court fees → `Matrimonial Causes Rules, Order V r.15`, `Matrimonial Causes Rules, First Schedule, Form 12`.
   - Section and rule numbers repeat ("15." is s.15 of the Act and rule 15 of several Orders), so **every label starts with the instrument name**.
   - **Tables of contents** ("Arrangement of Sections" / "Arrangement of Rules") are skipped. Each one repeats every heading without its text, so it would create fake chunks. The Matrimonial Causes file has two lists (Act and Rules).
   - A numbered line only starts a new section when its number is the next one expected. This stops lines like "30. Any sum received ..." (paragraph 30 of a Schedule) from being taken as section 30.
5. **Chunk** (`chunking.ts`): two strategies, both stored (see below).
6. **Embed and store** (`store.ts`): each chunk text is embedded **without** a prefix (the query prefix is only for questions, in Phase 2) and saved with its chunk.

## Two chunking strategies

| | A. Fixed-size (`fixed`) | B. Structure-aware (`structure`) |
|---|---|---|
| How | Cuts every `CHUNK_SIZE_TOKENS` tokens (default 400) and repeats the last `CHUNK_OVERLAP_TOKENS` (default 50) at the start of the next chunk | One chunk per section, rule, schedule or form, with all its subsections and provisos, and the heading and label on top |
| Why it exists | The simple baseline most RAG systems start with | Legal text is cited by section; keeping a section whole keeps a rule and its exception together |
| Weakness | A cut can separate a rule from its "Provided that" | Chunks vary in size; very long sections must still be split |

**The 512-token limit.** The embedding model reads at most 512 tokens (including its two special tokens) and silently drops the rest. Tokens are counted with the model's own tokenizer, and every chunk is checked. A structure-aware section that is too long is split at subsection boundaries (`(1)`, `(2)`, ...), then at sentence ends if needed. Every part repeats the heading and label, and starts with a short overlap (at most 40 tokens) from the end of the part before. `CHUNK_SIZE_TOKENS + CHUNK_OVERLAP_TOKENS + 2` must be at most 512; the server refuses to start otherwise.

## Database schema

Migrations are plain SQL files in `server/migrations/`, applied in order by a small runner (`npm run db:migrate`). Each runs in a transaction and is recorded in `schema_migrations`. Database errors are thrown as `DbError` with a short message; the real Postgres error (code, constraint, detail) is kept in `error.cause`.

| Table | What it holds |
|---|---|
| `documents` | One row per source file version: title, path, `content_hash` (SHA-256 of the file, UNIQUE), year, category, `is_test`, and `stats` (clean-up and ToC counts) |
| `chunks` | One row per chunk and strategy: page, section, `citation_label`, text, `token_count` (1 to 512, enforced by the database too), `content_hash`, `embedding vector(384)`, `metadata`. UNIQUE (document, strategy, content_hash) |
| `embedding_cache` | `text_hash` (SHA-256 of model name + newline + text) → embedding, with the model name |
| `ingestion_jobs` | Background jobs: status, total, done, error, result |
| `query_logs` | For Phase 3; nothing writes to it yet (columns are listed in AGENTS.md) |

## No duplicates and the embedding cache

- **Same file again**: its SHA-256 is already in `documents`, so nothing new is stored. If only the chunks would differ (for example a new title in the manifest, or new chunk settings), the chunks are replaced and the document row stays.
- **Same text again**: before embedding, every chunk text is looked up in `embedding_cache`. Only texts that are not there are embedded. The second ingestion of unchanged files reports 0 new embeddings and N cache hits.
- **Changed file**: a new SHA-256, so a new document row. Chunks whose text did not change are cache hits; only the changed chunks are embedded. The older row for the same file is deleted (its chunks go with it), so retrieval never sees two versions.

## Background ingestion jobs (no Redis)

- `POST /v1/ingestion` (body `{}`) inserts a row in `ingestion_jobs` with status `queued` and returns its id.
- A worker loop inside the API process (`INGESTION_WORKER=on`) claims the oldest queued job with `SELECT ... FOR UPDATE SKIP LOCKED`, so two workers can never take the same job. It updates `done` / `total` (counted in chunks) as it goes.
- `GET /v1/ingestion/:id` returns status and progress. A failed job keeps its error and status `failed`.
- If the server stops during a job, the job can never finish, so on the next start it is marked `failed` ("Interrupted").
- `npm run ingest` runs one job in the terminal, through the same code path.

## Vector index: HNSW

Without an index, a similarity search compares the question with every stored vector (a full scan). An index finds close vectors faster by looking at only some of them. We use **HNSW** (Hierarchical Navigable Small World) on `chunks.embedding` with `vector_cosine_ops` (cosine distance, the measure the model is trained for).

HNSW builds a graph: each vector is linked to some of its nearest neighbours, in several layers. The top layers have few links and allow big jumps; the bottom layer is dense and allows fine steps. A search starts at the top and walks towards the question's vector, layer by layer.

| Setting | What it does, in simple words | Our value |
|---|---|---|
| `m` | How many neighbours each vector is linked to in each layer. More links: better results, more memory, slower to build. | **16** (pgvector default) |
| `ef_construction` | How many candidate neighbours are looked at when a vector is added to the graph. Larger: a better graph, slower to build. | **64** (pgvector default) |
| `ef_search` | How many candidates are kept while searching (set per query). Larger: finds the true nearest neighbours more often (better recall), slower queries. | **40** (pgvector default); Phase 2 can raise it per query and will measure the effect |

**Why HNSW and not IVFFlat or no index?**

- **At our size, no index would also work.** We have about 1,275 chunks (both strategies). A full scan of 1,275 vectors of 384 numbers takes a few milliseconds in Postgres. So the index is not needed for speed today.
- **HNSW is still the better choice to have in place.** It needs **no training step**: IVFFlat must be built after the table already holds representative data, because it groups vectors into lists using that data; with a small or changing collection, those lists are poor and must be rebuilt. HNSW can be created on an empty table and stays good as documents are added. It also has a better speed-to-recall balance than IVFFlat. Its costs (slower build, more memory) do not matter at this size.
- **A known catch for Phase 2:** HNSW returns the nearest `ef_search` candidates first, and a filter such as `WHERE strategy = 'structure'` is applied afterwards, so a filtered query can return fewer rows than asked for. pgvector's iterative index scans (`SET hnsw.iterative_scan = relaxed_order`) fix this; Phase 2 will use and test them.

## Known limitations (Phase 1)

- The Matrimonial Causes PDF has no "FORM 27" heading in its text. The parser recovers Form 27 from its authority line `[Order XI, rule 18.]` and reports this as a parser anomaly.
- Some OCR errors in the PDF text are kept as they are (for example `(if)` instead of `(f)` in s.15(2) of the Matrimonial Causes Act); the system does not change the wording of the law.
- Page numbers are PDF page numbers (1 = first page of the file), not the page numbers printed in a book.
