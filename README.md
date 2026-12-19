# legal-rag

Ask questions about Nigerian legislation and get answers **only** from the text of the law, with citations (Act, section, page). When the documents do not answer the question, the system says so instead of guessing.

**Live demo:** https://legal-rag-gsfs.onrender.com *(free hosting: after 15 minutes without visitors the service sleeps, so the first page load can take about a minute; how it is deployed: [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md))*

This is Part 4 of my Final Graduation Task: a RAG (Retrieval-Augmented Generation) system.

## How it works

1. A question is turned into a vector (an embedding) by a small model that runs on the server: `Snowflake/snowflake-arctic-embed-s`.
2. The server searches Postgres (with pgvector) for the most relevant pieces ("chunks") of the law:
   - **hybrid search**: meaning search plus keyword search, combined with Reciprocal Rank Fusion;
   - a section or rule named in the question ("section 17", "rule 15 of Order V") is found directly.
3. If even the best chunk is not similar enough, the answer is "I do not know based on these documents." No AI model is called.
4. Otherwise the answer model (DeepSeek) answers from those chunks only, citing them as [1], [2], …
5. Answers are checked for prompt injection and for citations that do not exist. Each citation opens the original text of the law.

The diagram is in [docs/rag-pipeline.png](docs/rag-pipeline.png), and the full design is in [ARCHITECTURE.md](ARCHITECTURE.md).

## The documents

| Document | Pages | Source |
|---|---|---|
| Evidence Act 2011 | 149 | nigerianlawguru.com |
| Matrimonial Causes Act, with the Matrimonial Causes Rules | 226 | placng.org (Laws of Nigeria) |

The PDFs are **not** in this repository. Download links, dates and licence notes are in [data/README.md](data/README.md). In short: this is federal legislation of Nigeria, neither site states a licence for the texts, and they are used here for non-commercial education only.

The repository also contains one **fictional** test file, [data/test/injection-test.md](data/test/injection-test.md), used to test the prompt-injection defences. It is hidden from normal searches.

## Results

30 evaluation questions (24 answerable, 6 that the documents cannot answer) were run in 9 configurations, and every answer was marked by hand. The best configuration is **hybrid search, structure-aware chunks, k = 8**:
- 28 of 30 answers fully correct;
- average coverage of the expected section: 0.85;
- 2 wrong refusals;
- about $0.0003 per question.

It is the production default. All the numbers, my findings and the limitations are in [EVALUATION.md](EVALUATION.md). My notes on RAG are in [RAG-NOTES.md](RAG-NOTES.md).

## Run it locally (Windows PowerShell)

You need Node 24 and Docker Desktop. All commands run from the repository root.

1. **Settings.** Copy the example settings, then fill in `.env`: the database password, the DeepSeek key and model, and the prices.
   ```powershell
   Copy-Item .env.example .env
   ```
2. **Database.** Starts Postgres with pgvector on localhost:5442.
   ```powershell
   docker compose up -d
   node scripts/check-db.mjs
   ```
3. **Install and set up the database tables.**
   ```powershell
   cd server; npm install; npm run db:migrate; cd ..
   cd web; npm install; cd ..
   ```
4. **Load the documents.** Put the two PDFs in `data/raw/` first (see data/README.md). Ingestion downloads the embedding model the first time.
   ```powershell
   cd server; npm run ingest; cd ..
   node scripts/ingest-report.mjs
   ```
5. **Start the API (port 3300).**
   ```powershell
   cd server; npm run dev
   ```
6. **Start the web app.** In a second terminal, then open the address Vite prints.
   ```powershell
   cd web; npm run dev
   ```

Check everything (build, lint, tests, secret scan):
```powershell
node scripts/verify.mjs
```

### Run it like production (one Docker image: API + web page)

The model is downloaded into the image at build time.
```powershell
docker build -t legalrag-api .
```
Run it against the local database:
```powershell
$env:LOCAL_DB = (Select-String -Path .env -Pattern '^DATABASE_URL=(.*)$').Matches[0].Groups[1].Value -replace 'localhost', 'host.docker.internal'
docker run --rm -p 3300:3300 --env-file .env -e DATABASE_URL=$env:LOCAL_DB -e NODE_ENV=production -e INGESTION_WORKER=off -e MODEL_ALLOW_DOWNLOAD=false -e MODEL_CACHE_DIR=.model-cache legalrag-api
```
Then, in another terminal:
```powershell
node scripts/smoke.mjs --base-url http://localhost:3300
```

## Run the evaluation

The questions are in `eval/questions.json`. Paid runs need `--yes`, print a cost estimate first, and stop in DeepSeek's peak hours.

| Command | What it does |
|---|---|
| `node scripts/check-questions.mjs` | Checks the questions file |
| `node scripts/run-eval.mjs --dry-run` | Free run with a fake answer model |
| `node scripts/run-eval.mjs --run-id my-run --yes` | Real run, vector configurations |
| `node scripts/run-eval.mjs --run-id my-hybrid --configs hybrid --carry-marks-from my-run --yes` | Real run, hybrid configurations, reusing your marks for identical answers |
| `node scripts/eval-summary.mjs --run-id my-run` | Writes the results table into EVALUATION.md (after you mark `eval/results/my-run/marking.csv`) |
| `node scripts/eval-report.mjs --run-id my-run` | Fills in the threshold, injection and cost tables |

## Tech

- **Server:** Node 24, TypeScript, Express 5, Zod.
- **Database:** PostgreSQL 18 + pgvector (Neon in production), with full-text search.
- **Embeddings:** transformers.js, running on the server.
- **Answer model:** DeepSeek.
- **Web:** React + Vite.
- **Tests:** Vitest.
- **CI:** GitHub Actions.
- **Hosting:** Render (free plan) and Neon, both in Frankfurt.
