# Deploying legal-rag (Render + Neon)

legal-rag runs as ONE Render web service, using the Docker image built from `Dockerfile`. That service serves both the API and the web page. The data lives in a separate Neon Postgres database. Both are in Frankfurt.

You load the data into Neon **from your own computer**: the embeddings are computed locally and stored in Neon. The server on Render never runs ingestion (`INGESTION_WORKER=off`).

All commands are for Windows PowerShell, run from the repository root.

## A. Create the Neon database

1. Sign in at https://console.neon.tech and create a new project:
   - **Name:** legal-rag
   - **Postgres version:** 18 (the same major version as local)
   - **Region:** AWS Europe Central 1 (Frankfurt), `aws-eu-central-1`
2. Open **Connect** and copy the connection string with **connection pooling OFF** (the "direct" string).
   - It starts with `postgresql://`, contains your user name and password, and ends with something like `.eu-central-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require`.
   - Keep `sslmode=require`.
   - `channel_binding=require` is harmless: the `pg` library ignores it.
   - Treat this string as a password: never commit it and never paste it into chat.

## B. Load the data into Neon (from your computer)

Open a **new** PowerShell window, so the Neon URL exists only in that window. A value set in the terminal wins over the one in `.env`, and your `.env` stays pointed at the local database.

```powershell
$env:DATABASE_URL = "<paste the Neon connection string here>"
```

Check that Neon supports everything legal-rag uses: pgvector, an HNSW cosine index, iterative scans and full-text search. It must print `PASS`.
```powershell
node scripts/check-db.mjs --neon
```

Create the tables (migrations 001 to 005). It must print `PASS  migrations are up to date`.
```powershell
cd server; npm run db:migrate; cd ..
```

Load the documents: the PDFs in `data/raw/` plus the fictional test file. The embeddings are computed on your computer, so this takes a few minutes.
```powershell
cd server; npm run ingest; cd ..
```

Prove that Neon has the same data as local (1,275 chunks). It must print `PASS`.
```powershell
node scripts/ingest-report.mjs --neon --expect-chunks 1275
```

Close this PowerShell window when you are done, or remove the variable:
```powershell
Remove-Item Env:DATABASE_URL
```

## C. Create the Render service

1. Merge `feat/rag-core` into `main` and push. Render reads `render.yaml` from the branch you connect.
2. In https://dashboard.render.com choose **New → Blueprint**, connect the GitHub repository `legal-rag`, and select the branch.
3. Render reads `render.yaml` and asks for every variable marked `sync: false`:

   | Variable | Value |
   |---|---|
   | `DATABASE_URL` | the Neon string from step A2 |
   | `DEEPSEEK_API_KEY` | your DeepSeek key |
   | `DEEPSEEK_BASE_URL`, `ANSWER_MODEL` | the same as your local `.env` |
   | `PRICE_*` (6 variables), `PRICE_PEAK_HOURS_UTC` | the same as your local `.env` |

4. Check that the plan is **Free** and the region is **Frankfurt**, then create the service.
   - The first build takes several minutes: it installs packages and downloads the embedding model into the image.
   - Render checks `/health` before it sends traffic to the new version.
5. When the deploy is live, copy the URL (`https://<name>.onrender.com`) and run the smoke test:
   ```powershell
   node scripts/smoke.mjs --base-url https://<name>.onrender.com
   ```
   It must print `PASS`. It asks 2 questions (about $0.0001). Its rows are logged with source `smoke`.
6. Put the live URL into README.md, replacing the placeholder.

## Good to know

- **Sleeping (cold start).**
  - Render puts a free web service to sleep after 15 minutes with no requests, and waking it takes about one minute ([Render docs](https://render.com/docs/free)).
  - Neon suspends the database after 5 minutes without queries, and it wakes in a few hundred milliseconds ([Neon docs](https://neon.com/docs/introduction/scale-to-zero)).
  - So the first visitor after a quiet period waits; the following requests are fast.
- **Memory.** Render's free plan has 512 MB. `/health` shows the server's memory as `rss_mb`.
- **Free hours.** Render gives each workspace 750 free instance hours per month; a sleeping service uses none.
- **Changing settings later.** Render asks for `sync: false` values only when the Blueprint is first created. Change them later in the service's **Environment** page.
