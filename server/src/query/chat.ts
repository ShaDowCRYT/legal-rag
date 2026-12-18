import { z } from "zod";
import type { Embedder } from "../ingestion/model.js";
import { detectInjection, injectedClaims, postCheck } from "./injection.js";
import { buildMessages, REFUSAL, type PromptSource } from "./prompt.js";
import type { AnswerProvider, Usage } from "./provider.js";
import { filtersSchema, type RetrievedChunk, type Retriever } from "./retrieve.js";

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
  strategy: z.enum(["fixed", "structure"]).default("structure"),
  k: z.number().int().min(1).max(20).default(3),
  filters: filtersSchema.default({ includeTestDocuments: false }),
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
  warn?: (message: string) => void;
};

export class NotConfiguredError extends Error {
  override readonly name = "NotConfiguredError";
}

export async function answerQuestion(deps: ChatDeps, request: ChatRequest): Promise<ChatResponse> {
  const embedder = await deps.embedder();
  const embedding = await embedder.embedQuery(request.question);
  const chunks = await deps.retriever.retrieve({
    embedding,
    strategy: request.strategy,
    k: request.k,
    filters: request.filters,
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

  // Threshold: compare the best SIMILARITY with the threshold. No model call below it.
  const best = chunks[0]?.score ?? -Infinity;
  if (chunks.length === 0 || best < deps.similarityThreshold) {
    return { answer: REFUSAL, refused: true, flagged: false, warnings: [], citations: [], retrieved };
  }

  if (!deps.provider) throw new NotConfiguredError("The answer model is not configured.");

  const sources: PromptSource[] = chunks.map((chunk, i) => ({ n: i + 1, chunk }));
  const completion = await deps.provider.complete(buildMessages(request.question, sources));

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

  return {
    answer: checked.answer,
    refused: checked.refused,
    flagged: checked.flagged || flaggedChunks.length > 0,
    warnings,
    citations: checked.cited.map((n) => citationFor(n, sources[n - 1]!.chunk)),
    retrieved,
    usage: completion.usage,
  };
}

function citationFor(n: number, c: RetrievedChunk) {
  return { n, chunkId: c.chunkId, label: c.label, document: c.documentTitle, page: c.page, score: c.score };
}
