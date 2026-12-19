import type { Env } from "../config/env.js";
import { fromRepoRoot } from "../config/paths.js";
import type { IngestionDeps } from "./jobs.js";
import { TransformersEmbedder, TransformersTokenCounter, type Embedder, type TokenCounter } from "./model.js";

/** Real ingestion dependencies. The model is loaded on first use, not at startup. */
export function realIngestionDeps(env: Env, log: (message: string) => void): IngestionDeps {
  const cacheDir = fromRepoRoot(env.MODEL_CACHE_DIR ?? ".model-cache");
  let counter: Promise<TokenCounter> | undefined;
  let embedder: Promise<Embedder> | undefined;
  return {
    manifestPath: fromRepoRoot(env.INGESTION_MANIFEST),
    chunkSizeTokens: env.CHUNK_SIZE_TOKENS,
    chunkOverlapTokens: env.CHUNK_OVERLAP_TOKENS,
    getTokenCounter: () => (counter ??= TransformersTokenCounter.create(env.EMBEDDING_MODEL, cacheDir)),
    getEmbedder: () => (embedder ??= TransformersEmbedder.create(env.EMBEDDING_MODEL, cacheDir, env.MODEL_ALLOW_DOWNLOAD === "true")),
    log,
  };
}
