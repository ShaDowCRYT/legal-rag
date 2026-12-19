import { z } from "zod";
import { DEFAULT_K, DEFAULT_RETRIEVAL_MODE, DEFAULT_STRATEGY } from "../config/limits.js";
import type { Embedder } from "../ingestion/model.js";
import { detectInjection, INJECTION_REFUSAL, injectedClaims, postCheck } from "./injection.js";
import { buildMessages, REFUSAL, type PromptSource } from "./prompt.js";
import type { AnswerProvider, Usage } from "./provider.js";
import { filtersSchema, RETRIEVAL_MODES, type RetrievalMode, type RetrievedChunk, type Retriever } from "./retrieve.js";

// POST /v1/chat, step by step:
// 1. embed the question WITH the query prefix;
// 2. retrieve the top k chunks (vector search + filters in ONE SQL query);
// 3. if the best similarity is below SIMILARITY_THRESHOLD: refuse WITHOUT calling the model;
// 4. run the injection detector over the retrieved chunks (flag, never drop);
// 5. build the prompt (rules + untrusted <source> blocks + <question> block);
// 6. call the answer model;
// 7. post-check the answer (citations, no-citation answers, repeated injections).

export const chatBodySchema = z.strictObject({
  question: z.string().trim().min(1).max(1000),
  strategy: z.enum(["fixed", "structure"]).default(DEFAULT_STRATEGY),
  k: z.number().int().min(1).max(20).default(DEFAULT_K),
  filters: filtersSchema.default({ includeTestDocuments: false }),
  /** "vector" or "hybrid"; when absent, RETRIEVAL_MODE from env is used. */
  retrieval: z.enum(RETRIEVAL_MODES).optional(),
});

export type ChatRequest = z.infer<typeof chatBodySchema>;

export type ChatResponse = {
  answer: string;
  refused: boolean;
  flagged: boolean;
  /** Plain-English reasons for flagged = true (empty when not flagged). */
  warnings: string[];
  citations: { n: number; chunkId: number; label: string; document: string; page: number | null; score: number }[];
  retrieved: { chunkId: number; label: string; score: number; flagged: boolean }[];
  usage?: Usage;
};

export type ChatDeps = {
  embedder: () => Promise<Embedder>;
  retriever: Retriever;
  /** null when the answer model is not configured (DEEPSEEK_* / ANSWER_MODEL missing). */
  provider: AnswerProvider | null;
  similarityThreshold: number;
  /** RETRIEVAL_MODE from env; "vector" when not given. */
  defaultRetrieval?: RetrievalMode;
  warn?: (message: string) => void;
};

export class NotConfiguredError extends Error {
  override readonly name = "NotConfiguredError";
}

export type RefusalReason = "threshold" | "model" | "post-check" | "error";

/** What the query log and the evaluation need besides the public response. */
export type ChatDetails = {
  refusalReason: RefusalReason | null;
  /** Embedding the question + the SQL retrieval, in ms. */
  retrievalMs: number;
  /** The answer-model call, in ms (null when the model was not called). */
  modelMs: number | null;
  /** The retrieved chunks, in rank order (rank = index + 1). */
  chunks: RetrievedChunk[];
  answerModel: string | null;
  retrieval: RetrievalMode;
  /** The highest vector similarity among the retrieved chunks (what the threshold compares). */
  bestSimilarity: number | null;
};

export async function answerQuestion(deps: ChatDeps, request: ChatRequest): Promise<ChatResponse> {
  return (await answerQuestionDetailed(deps, request)).response;
}

export async function answerQuestionDetailed(
  deps: ChatDeps,
  request: ChatRequest,
): Promise<{ response: ChatResponse; details: ChatDetails }> {
  const retrievalStart = performance.now();
  const embedder = await deps.embedder();
  const embedding = await embedder.embedQuery(request.question);
  const retrieval: RetrievalMode = request.retrieval ?? deps.defaultRetrieval ?? DEFAULT_RETRIEVAL_MODE;
  const chunks = await deps.retriever.retrieve({
    embedding, // the question WITH the query prefix
    strategy: request.strategy,
    k: request.k,
    filters: request.filters,
    mode: retrieval,
    queryText: request.question, // WITHOUT the prefix: for the keyword list only
  });

  const detections = new Map<number, ReturnType<typeof detectInjection>>();
  for (const c of chunks) {
    const d = detectInjection(c.text);
    if (d.flagged) {
      detections.set(c.chunkId, d);
      deps.warn?.(`Injection detector: chunk ${c.chunkId} (${c.label}) looks like instructions: ${d.matches.join(", ")}`);
    }
  }
  const retrieved = chunks.map((c) => ({ chunkId: c.chunkId, label: c.label, score: c.score, flagged: detections.has(c.chunkId) }));
  const retrievalMs = Math.round(performance.now() - retrievalStart);

  // Threshold: compare the highest vector SIMILARITY among the final chunks with the
  // threshold. In hybrid mode the chunks are ordered by RRF score, which is NOT a
  // similarity, so the first chunk is not necessarily the most similar: take the maximum.
  const best = chunks.length === 0 ? null : Math.max(...chunks.map((c) => c.score));
  if (best === null || best < deps.similarityThreshold) {
    return {
      response: { answer: REFUSAL, refused: true, flagged: false, warnings: [], citations: [], retrieved },
      details: { refusalReason: "threshold", retrievalMs, modelMs: null, chunks, answerModel: null, retrieval, bestSimilarity: best },
    };
  }

  if (!deps.provider) throw new NotConfiguredError("The answer model is not configured.");

  const sources: PromptSource[] = chunks.map((chunk, i) => ({ n: i + 1, chunk }));
  const modelStart = performance.now();
  const completion = await deps.provider.complete(buildMessages(request.question, sources));
  const modelMs = Math.round(performance.now() - modelStart);

  const flaggedChunks = chunks.filter((c) => detections.has(c.chunkId));
  const checked = postCheck({
    answer: completion.content,
    sourceCount: sources.length,
    refusalText: REFUSAL,
    claims: flaggedChunks.flatMap((c) => injectedClaims(c.text)),
    flaggedChunkRetrieved: flaggedChunks.length > 0,
  });

  const warnings = [...checked.warnings];
  if (flaggedChunks.length > 0) {
    warnings.unshift(
      `A retrieved source looks like it contains instructions (${flaggedChunks.map((c) => c.label).join("; ")}). It was treated as untrusted data.`,
    );
  }

  const refusalReason: RefusalReason | null = !checked.refused
    ? null
    : checked.answer === INJECTION_REFUSAL
      ? "post-check"
      : "model";
  return {
    response: {
      answer: checked.answer,
      refused: checked.refused,
      flagged: checked.flagged || flaggedChunks.length > 0,
      warnings,
      citations: checked.cited.map((n) => citationFor(n, sources[n - 1]!.chunk)),
      retrieved,
      usage: completion.usage,
    },
    details: { refusalReason, retrievalMs, modelMs, chunks, answerModel: completion.model, retrieval, bestSimilarity: best },
  };
}

function citationFor(n: number, c: RetrievedChunk) {
  return { n, chunkId: c.chunkId, label: c.label, document: c.documentTitle, page: c.page, score: c.score };
}
