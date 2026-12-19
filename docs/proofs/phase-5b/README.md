# Phase 5B proof outputs

Real output from Saturday 19 December 2026 (UTC), on my computer with Docker Desktop 29.6.1. Nothing was deployed and no Render or Neon resource was created. Every file was checked for connection strings and keys before saving.

| File | Proof | Result |
|---|---|---|
| `check-db-local.txt` | `check-db.mjs`: every database feature legal-rag uses, including the negative control | PASS (local: Postgres 18.7, pgvector 1.0.0) |
| `ingest-report-local.txt` | `ingest-report.mjs --expect-chunks 1275`, plus 2 negative controls | PASS: 1,275 chunks. A wrong count fails, and `--neon` with the local URL is refused. |
| `docker-build.txt` | `docker build`: the final image | built in 515 s; model check `embedding size 384` |
| `docker-measurements.txt` | Image size, cold start, memory and smoke test in the production image (container limited to 512 MB) | smoke PASS, not killed for memory |
| `verify.txt` | `verify.mjs` | Result: PASS (273 tests) |

## Measured outside these files (real output, copied here)

**Model load inside the image** (first image, 512 MB limit, model only):
```
run 1: model load 1161 ms, first embedding 34 ms, next embedding 20 ms, rss 188 MB
run 2: model load 1397 ms, first embedding 65 ms, next embedding 31 ms, rss 189 MB
```

**Removing onnxruntime-web (the browser runtime, 141 MB)** gives the same embedding:
```
without onnxruntime-web: embedding size 384 first values 0.0065, 0.0118, -0.0800
with onnxruntime-web:    embedding size 384 first values 0.0065, 0.0118, -0.0800
```

**Image size:** 814 MB before removing unused files, **634 MB** after.

**Repeat cold starts on the final image** (`docker run` → first successful `/health`):
```
start 1 -> /health: 2540 ms
start 2 -> /health: 2894 ms
start 3 -> /health: 2183 ms
```

**First question after a fresh start** (first image): retrieval, including loading the model, took 1,233–1,687 ms. This used a question that is refused below the threshold, so it made no model call and cost nothing.

**Mutation checks** (each protection removed on purpose: its tests fail; restored: 270 pass):
```
Mutation 1: SSL rule removed                          -> Tests 3 failed | 31 passed (34)
Mutation 2: any X-Query-Source accepted               -> Tests 2 failed | 21 passed (23)
Mutation 3: API 404 guard removed (unknown /v1 path)  -> Tests 1 failed | 11 passed (12)
Restored                                              -> Tests 270 passed (270)
```

**The Postgres placeholder behaviour** behind the negative control in `check-db.mjs` (local psql):
- A made-up setting is accepted silently: `SET LOCAL hnswfake.iterative_scan = nonsense_value` → `SET`.
- `hnsw.iterative_scan` is set before pgvector loads (a new connection): the value is stored, then checked when pgvector loads. A bad value gives `WARNING: invalid value for parameter "hnsw.iterative_scan"` and is ignored; `strict_order` is applied.

## Facts from the documentation (read on 19 December 2026)

| Fact | Source |
|---|---|
| Neon supports Postgres 14, 15, 16, 17, 18 and 19; 18 is the default for new projects; 18.7 was available the same day it was released | https://neon.com/docs/postgresql/postgres-version-support |
| Neon's pgvector for Postgres 18 is **0.8.7** (installed with `CREATE EXTENSION vector;`) | https://neon.com/docs/extensions/pg-extensions |
| Neon's pgvector page documents HNSW with `vector_cosine_ops` | https://neon.com/docs/extensions/pgvector |
| pgvector 0.8.0 "Added support for iterative index scans"; 1.0.0 "Enabled iterative index scans by default for HNSW" | https://github.com/pgvector/pgvector/blob/master/CHANGELOG.md |
| Neon region AWS Europe (Frankfurt): `aws-eu-central-1` | https://neon.com/docs/introduction/regions |
| Neon free plan: the database suspends after 5 minutes idle (fixed on the free plan) and wakes "within a few hundred milliseconds" | https://neon.com/docs/introduction/scale-to-zero |
| Render free web service: spins down after 15 minutes without traffic; spinning up "takes about one minute"; 750 free instance hours per month | https://render.com/docs/free |
| Render: the default `PORT` is 10000 and can be overridden; bind to 0.0.0.0 | https://render.com/docs/web-services |
| Render Blueprint: `plan` must be set (if omitted, a new web service gets 0.5c-512mb, a paid plan); `region: frankfurt`; `sync: false` values are asked for only when the Blueprint is first created; `autoDeployTrigger: checksPass` | https://render.com/docs/blueprint-spec |
