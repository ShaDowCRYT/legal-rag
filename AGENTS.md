# AGENTS.md: read this first in every session

Current phase: 2

## Purpose

legal-rag is a RAG (Retrieval-Augmented Generation) chat system over Nigerian legislation. It is Part 4 of the owner's Final Graduation Task. A user asks a legal question. The server embeds the question, retrieves the most relevant chunks of statute text from Postgres + pgvector, and asks an answer model (DeepSeek) to answer only from those chunks, with citations (Act, section, page). When the sources do not answer the question, the system says so instead of guessing.

The owner is a beginner. Use simple English in every report.

## Document collection

The owner places the files in `data/raw/` themselves.

1. **Evidence Act 2011**: 149 pages, text PDF. Source: https://nigerianlawguru.com/uncategorized/evidence-act-2011/ (the site states no terms of use or licence).
2. **Matrimonial Causes Act with the Matrimonial Causes Rules** (subsidiary legislation): 226 pages, text PDF. Source: https://placng.org/lawsofnigeria/laws/M7.pdf

The PDFs are NEVER committed. `data/raw/` is in `.gitignore`. `data/README.md` lists each source and how to download it.

## Ports and names (hard rule)

```
PORTS AND NAMES (hard rule):
Use ONLY Docker Compose project name "legalrag", Postgres (pgvector image) on host port 5442, API on port 3300. No Redis in this project. Never use 5432, 5433, 5440, 5441, 6379, 6390, 6391, 3000, 3001, 3100, 3200, or 8081.
In docker-compose.yml: put "name: legalrag" at the top; map Postgres "5442:5432"; named volume legalrag_pgdata; no fixed container_name values.
In .env.example and code: DATABASE_URL (local) on localhost:5442, PORT=3300.
Startup guard: if DATABASE_URL points to port 5432, 5433, 5440, or 5441, or if any REDIS_URL is set, the app must stop with a clear error.
```

The startup guard lives in `server/src/config/startupGuard.ts`, with tests in `startupGuard.test.ts`.

## Stack

- **server/**: Node 24, TypeScript (strict), ESM, Express 5, Zod, `pg`, Vitest, ESLint, tsx.
- **web/**: Vite + React + TypeScript (strict). Chat screen (Phase 2) and ingestion screen (Phase 1).
- **Database**: PostgreSQL 18 with pgvector (`pgvector/pgvector:pg18` image) in Docker Compose for local work. Neon Postgres (with pgvector) for the hosted version.
- **Embeddings**: generated locally with `@huggingface/transformers` (transformers.js). The model is `Snowflake/snowflake-arctic-embed-s` (384 dimensions, q8 weights). Queries get the prefix `Represent this sentence for searching relevant passages: `. Documents get no prefix. Pooling: CLS, normalized. The model cache folder is `.model-cache/` (git-ignored).
- **Answer model**: DeepSeek API (OpenAI-compatible). The model name comes from env `ANSWER_MODEL` (no hardcoded default). Send `"thinking": {"type": "disabled"}` on every request (thinking is on by default). Usage fields: `prompt_tokens`, `completion_tokens`, `prompt_cache_hit_tokens`, `prompt_cache_miss_tokens`.
- **Prices**: never hardcoded. DeepSeek has peak and off-peak prices, so each price has two env variables: `PRICE_INPUT_PER_MTOK_PEAK` / `_OFFPEAK` (cache-miss input), `PRICE_CACHE_HIT_PER_MTOK_PEAK` / `_OFFPEAK`, `PRICE_OUTPUT_PER_MTOK_PEAK` / `_OFFPEAK`. Peak hours come from `PRICE_PEAK_HOURS_UTC` (for example `01:00-04:00,06:00-10:00`), weekdays only (`server/src/config/peakHours.ts`). Chinese public holidays are not tracked, so they count as peak. The old single-price names are rejected at startup.
- **CI**: GitHub Actions (`.github/workflows/ci.yml`): install, lint, type-check, test, build. No secrets, no model download.

## Who writes what

- The owner writes `RAG-NOTES.md`, `LEARNING-LOG.md`, the pipeline diagram (`docs/rag-pipeline.png`), the findings in `EVALUATION.md`, the videos and the LinkedIn posts. **Do not create or edit these files.** The owner adds `RAG-NOTES.md` and `docs/rag-pipeline.png` themselves.
- The 30 evaluation questions are NOT written by the agent, in any phase. The agent only builds the harness and the file format.
- The agent may create `README.md`, `ARCHITECTURE.md` and the `EVALUATION.md` structure (tables filled only from real runs).

## Rules

a. Strict TypeScript. Zod validates every request body and every env variable (`server/src/config/env.ts`).
b. Tests pass with NO `.env` file. Unit tests use a fake embedder and a fake answer provider. They never download a model or call DeepSeek.
c. Real Postgres errors live in `error.cause`. Tests use real error shapes (for example `code: "23505"` on the cause), not made-up ones.
d. No secrets in logs, code or commits. Never print `DATABASE_URL`, passwords or API keys. Error messages name variables, never their values.
e. No commit unless the owner asks. Branch: `feat/rag-core`. Conventional Commits.
f. Never claim a result without real output. Every proof script prints real counts and PASS or FAIL.
g. A check that cannot fail proves nothing. Add a negative control wherever it fits: show the check FAILS when the protection is removed or the input is wrong.
h. Rate limiting must be Postgres-based, never in-memory.
i. Commands for the owner must work in Windows PowerShell (no `grep`; use `Select-String`; no `export`; use `$env:NAME = "value"`).

## Ingestion facts (Phase 1)

- Manifest: `data/documents.json` (filled in by the owner; ingestion refuses while any title, category or date is `"TODO"`, and a unit test checks the file is valid JSON). `data/test/injection-test.md` is a committed FICTIONAL test file (`is_test: true`).
- Two chunk strategies, both stored: `fixed` (CHUNK_SIZE_TOKENS + CHUNK_OVERLAP_TOKENS) and `structure` (one chunk per section/rule/schedule/form). No chunk over 512 tokens (model tokenizer, special tokens included).
- Citation labels always start with the instrument: `Evidence Act 2011, s.84`, `Matrimonial Causes Act, s.15`, `Matrimonial Causes Act, First Schedule`, `Matrimonial Causes Rules, Order V r.15`, `Matrimonial Causes Rules, First Schedule, Form 12`.
- Tests: unit tests (`npm test`) use fakes and no database; database tests (`npm run test:db`) use a separate `legalrag_test` database on localhost:5442.
- Details: `ARCHITECTURE.md`.

## Query facts (Phase 2)

- `POST /v1/chat` and `GET /v1/chunks/:id` (code in `server/src/query/`, routes in `server/src/routes/chat.ts`). Questions are embedded WITH the query prefix.
- Retrieval: ONE SQL query does the vector search and every filter (`retrieve.ts`). Test documents are excluded unless `includeTestDocuments` is true. Scores are SIMILARITY = 1 - cosine distance (`toSimilarity()` is the only conversion). `SET LOCAL hnsw.iterative_scan = strict_order` on every query.
- `SIMILARITY_THRESHOLD` (default 0.6, PROVISIONAL; the owner picks the final value): below it, refuse WITHOUT calling the model.
- Injection defence (`injection.ts`, `prompt.ts`): untrusted `<source>` blocks with `&<>` escaped, detector flags (never drops), post-check of citations and planted claims. Do not weaken these without a test.
- Rate limit: Postgres table `rate_limits`, keyed by a hash of the client IP; 429 with Retry-After; fails CLOSED (503) on a database error.
- Proof scripts: `retrieval-proof.mjs` and `detector-report.mjs` (free), `injection-proof.mjs` and `chat-proof.mjs` (call DeepSeek; they stop in peak hours).
- `eval/questions.json` is the owner's: read it, never edit it, never write questions.

## query_logs columns (for Phase 3; table exists, nothing writes yet)

`id` uuid, `created_at`, `question`, `strategy` ('fixed'|'structure'), `top_k`, `retrieved_chunk_ids` bigint[], `retrieval_scores` real[], `answer`, `refused` boolean, `answer_model`, `prompt_tokens`, `completion_tokens`, `cache_hit_tokens`, `cache_miss_tokens`, `price_period` ('peak'|'offpeak'), `cost_usd` numeric(12,6), `latency_ms`, `error`, `client_key` (hashed client id for Postgres rate limiting).

## Useful commands (PowerShell, from the repo root)

```powershell
docker compose up -d                 # start Postgres + pgvector on localhost:5442
node scripts/check-db.mjs            # database proof (PASS/FAIL)
node scripts/embed-probe.mjs         # embedding model proof (PASS/FAIL)
cd server; npm run db:migrate; cd .. # apply SQL migrations
cd server; npm run ingest; cd ..     # run one ingestion job in the terminal
node scripts/ingest-report.mjs       # ingestion proof (PASS/FAIL)
node scripts/retrieval-proof.mjs     # retrieval proof, no model calls (PASS/FAIL)
node scripts/detector-report.mjs     # injection detector false positives (PASS/FAIL)
node scripts/injection-proof.mjs     # injection defence with DeepSeek, off-peak (PASS/FAIL)
node scripts/chat-proof.mjs          # live chat through the API, off-peak (PASS/FAIL)
cd server; npm run test:db; cd ..    # database tests (local Postgres)
node scripts/verify.mjs              # full check before saying "done"
cd server; npm test                  # server unit tests
```

## Workflow and report format

Follow `docs/WORKFLOW.md`. Run `node scripts/verify.mjs` before saying "done". Stop after each phase and wait for the owner.

Every phase report has:

1. **Checklist**: every numbered item in the phase, each DONE or NOT DONE, with evidence (real command output, file path, or test name).
2. **Short summary**: 5 lines or fewer.
3. **Choices I made**: every decision the owner did not specify, with the reason.
4. **Commands for you**: the PowerShell commands the owner needs to run, in order.
