# Learning Log

## Phase 0 (17 December 2026)

Phase 0 is complete, with all 13 verification checks passing across 48 tests. The project now has a Node 24 + TypeScript backend, a basic React frontend, and PostgreSQL 18 with pgvector running in Docker. Environment validation, database safety guards, peak/off-peak pricing configuration, documentation and CI are in place. The Snowflake Arctic Embed S model was tested successfully, generating 384-dimensional embeddings with approximately 155 MB memory usage, making Render's 512 MB plan a reasonable target pending deployment verification. DeepSeek API configuration was also researched and documented. Nothing has been committed yet; work remains on feat/rag-core. No actual RAG functionality has been implemented yet.

## Phase 1 (18 December 2026)

Phase 1 is complete. The database now supports legal documents, chunks, embeddings, caching, ingestion jobs and query logs, with an HNSW index for faster similarity searches. The three legal PDFs have been cleaned, their tables of contents removed, and their contents structured into legally citable sections, rules, schedules and forms. Two chunking strategies produced 1,275 chunks, all within the embedding model's 512-token limit. Duplicate ingestion is prevented through embedding caching, while background ingestion jobs can be started and monitored through the API and web interface. An injection test document is also ready for Phase 2. All verification checks passed: 13/13, with 103 unit tests and 12 database tests passing. Negative controls also confirmed that the protections work as expected.
