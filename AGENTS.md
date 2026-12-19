# AGENTS.md: read this first in every session

Current phase: 5B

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
- `SIMILARITY_THRESHOLD` (default 0.60, the owner's final decision in Phase 5B; see EVALUATION.md): below it, refuse WITHOUT calling the model.
- Injection defence (`injection.ts`, `prompt.ts`): untrusted `<source>` blocks with `&<>` escaped, detector flags (never drops), post-check of citations and planted claims. Do not weaken these without a test.
- Rate limit: Postgres table `rate_limits`, keyed by a hash of the client IP; 429 with Retry-After; fails CLOSED (503) on a database error.
- Proof scripts: `retrieval-proof.mjs` and `detector-report.mjs` (free), `injection-proof.mjs` and `chat-proof.mjs` (call DeepSeek; they stop in peak hours).
- `eval/questions.json` is the owner's: read it, never edit it, never write questions.

## Query logs and cost (Phase 3)

- Every valid `/v1/chat` request writes one `query_logs` row through `runChat()` (`server/src/query/service.ts`), also used by the evaluation (source `eval`). Columns (migration 003): `source` ('api'|'eval'), `run_id`, `config`, `question`, `strategy`, `k`, `filters`, `retrieved` (jsonb: chunkId, score, rank), `cited_chunk_ids`, `answer`, `refused`, `refusal_reason` ('threshold'|'model'|'post-check'|'error'), `flagged`, `answer_model`, `retrieval_ms`, `model_ms`, `total_ms`, `prompt_tokens`, `completion_tokens`, `prompt_cache_hit_tokens`, `prompt_cache_miss_tokens`, `peak`, `cost_usd`, `error_code`, `client_key`, `created_at`.
- Never log the API key, headers or the provider's raw body. A failed log write never fails the request (server log gets the Postgres code only).
- Cost: `server/src/query/cost.ts`, peak/off-peak prices from env. Threshold refusals cost 0.

## Evaluation (Phase 4)

- `eval/questions.json` is the OWNER's: read and validate only (`server/src/eval/questions.ts`). Never edit it, never write questions, never mark answers.
- `scripts/run-eval.mjs`: 5 configurations (fixed/structure x k 3/8, plus injection-structure-k3), resumable by `--run-id`, `--dry-run` is free, paid runs need `--yes` and stop in peak hours. Outputs in `eval/results/<run_id>/`; unverified questions mark everything "DRAFT - UNVERIFIED QUESTIONS".
- `scripts/eval-summary.mjs` writes ONLY between `<!-- RESULTS:START -->` and `<!-- RESULTS:END -->` in EVALUATION.md and counts only rows the owner marked. Owner sections of EVALUATION.md (threshold decision, failures, changes, limitations) are never written by the agent.

## Hybrid search and run tools (Phase 5A)

- `RETRIEVAL_MODE` env: `hybrid` (DEFAULT since Phase 5B, owner decision from the evaluation) or `vector`; request defaults strategy `structure`, k = 8 (`server/src/config/limits.ts`); optional body field `retrieval` overrides it. `query_logs.retrieval` records the mode (migration 004).
- Hybrid (`HYBRID_SQL` in `retrieve.ts`): one SQL query, every filter in one `base` step used by both lists. Vector list (question WITH prefix) + keyword list (provision references from `references.ts` matched on stored `metadata.refs`/`instrument`, then full-text search on the generated `search_tsv` column, 'english' config, OR query, `ts_rank_cd`), question WITHOUT prefix. Fused by RRF k=60 (`fusion.ts`); named-provision matches are pinned first. Threshold = highest vector similarity among the final chunks.
- `scripts/verify-run.mjs --run-id <id>`: checks results against eval/questions.json; on a match writes VERIFIED.txt, removes the DRAFT file, sets `draft: false`. Never edits results.jsonl or marking.csv.
- `scripts/eval-report.mjs --run-id <id>`: fills the THRESHOLD-DATA, INJECTION and COST markers in EVALUATION.md only.
- `run-eval.mjs`: `--configs hybrid` (hybrid-fixed-k3/k8, hybrid-structure-k3/k8); no `--configs` = the Phase 4 vector set. `--carry-marks-from <run>` copies marks only for an identical answer + cited labels (same question, strategy, k); column `mark_source`; setting saved in `run-meta.json`.
- `eval-summary.mjs --marker RESULTS-HYBRID` writes the hybrid table into its own block; it reports carried vs new marks.

## Deployment (Phase 5B)

- Target: ONE Render web service (free, Frankfurt, `render.yaml`, Docker) serving API + web app (`web/dist`), and a separate Neon database (Frankfurt, aws-eu-central-1, Postgres 18, pgvector 0.8.7). The agent never deploys or creates Render/Neon resources.
- `Dockerfile`: multi-stage, Node 24, production dependencies only, non-root `node` user, embedding model downloaded at BUILD time into `/app/.model-cache`; `MODEL_ALLOW_DOWNLOAD=false` at run time.
- Production: `NODE_ENV=production` requires `sslmode=require` on a remote DATABASE_URL (`assertProductionDatabaseSsl` in `env.ts`); `INGESTION_WORKER=off` also unmounts `/v1/ingestion`; `TRUST_PROXY_HOPS=1`; no CORS (one origin).
- `/health` returns `{status, rss_mb}`. Smoke requests send `X-Query-Source: smoke` and are logged with source `smoke` (migration 005); no other label is accepted.
- Proof scripts touch only the local database unless given `--neon` (then only `*.neon.tech` with `sslmode=require`): `check-db.mjs --neon`, `ingest-report.mjs --neon --expect-chunks 1275` (`scripts/lib/target.mjs`).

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
node scripts/cost-report.mjs         # cost and latency from query_logs (--source, --run-id)
node scripts/check-questions.mjs     # validate eval/questions.json and count
node scripts/run-eval.mjs --dry-run  # evaluation with the fake answer model (free)
node scripts/eval-summary.mjs --run-id <id>  # after marking marking.csv
node scripts/verify-run.mjs --run-id <id>    # remove the DRAFT label once questions match
node scripts/eval-report.mjs --run-id <id>   # fill threshold, injection and cost blocks
node scripts/run-eval.mjs --dry-run --configs hybrid   # hybrid evaluation, fake model (free)
cd server; npm run test:db; cd ..    # database tests (local Postgres)
docker build -t legalrag-api .       # production image (API + web app + model)
node scripts/smoke.mjs --base-url http://localhost:3300   # smoke test a running server (PASS/FAIL)
node scripts/check-db.mjs --neon     # Neon feature check ($env:DATABASE_URL = Neon URL first)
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
