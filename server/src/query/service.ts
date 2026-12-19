import type pg from "pg";
import { dbErrorCode } from "../db/errors.js";
import { query } from "../db/pool.js";
import { answerQuestionDetailed, NotConfiguredError, type ChatDeps, type ChatRequest, type ChatResponse, type RefusalReason } from "./chat.js";
import { costAt, isPeak, type Prices } from "./cost.js";
import { asProviderError } from "./provider.js";

// One question, end to end, with its query_logs row. Used by POST /v1/chat
// (source "api") AND by the evaluation runner (source "eval"), so the
// evaluation measures exactly the code the API runs.
//
// The log never contains the API key, request headers or the provider's raw body.
// If writing the log fails, the answer is still returned; the server log gets
// the Postgres error code only.

export type LogContext = {
  source: "api" | "eval" | "smoke";
  runId: string | null;
  config: string | null;
  clientKey: string | null;
};

export type QueryLogRow = {
  source: "api" | "eval" | "smoke";
  runId: string | null;
  config: string | null;
  question: string;
  retrieval: "vector" | "hybrid";
  strategy: "fixed" | "structure";
  k: number;
  filters: ChatRequest["filters"];
  retrieved: { chunkId: number; score: number; rank: number; rrf?: number; vecRank?: number | null; kwRank?: number | null; refMatch?: boolean }[];
  citedChunkIds: number[];
  answer: string | null;
  refused: boolean;
  refusalReason: RefusalReason | null;
  flagged: boolean;
  answerModel: string | null;
  retrievalMs: number | null;
  modelMs: number | null;
  totalMs: number;
  promptTokens: number;
  completionTokens: number;
  cacheHitTokens: number;
  cacheMissTokens: number;
  peak: boolean;
  /** null only when prices are not configured. */
  costUsd: number | null;
  errorCode: string | null;
  clientKey: string | null;
};

export interface QueryLogger {
  write(row: QueryLogRow): Promise<void>;
}

export class PgQueryLogger implements QueryLogger {
  constructor(private readonly pool: pg.Pool) {}
  async write(r: QueryLogRow): Promise<void> {
    await query(
      this.pool,
      "writing the query log",
      `INSERT INTO query_logs (source, run_id, config, question, strategy, k, filters, retrieved, cited_chunk_ids,
         answer, refused, refusal_reason, flagged, answer_model, retrieval_ms, model_ms, total_ms,
         prompt_tokens, completion_tokens, prompt_cache_hit_tokens, prompt_cache_miss_tokens,
         peak, cost_usd, error_code, client_key, retrieval)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26)`,
      [
        r.source, r.runId, r.config, r.question, r.strategy, r.k, JSON.stringify(r.filters), JSON.stringify(r.retrieved),
        r.citedChunkIds, r.answer, r.refused, r.refusalReason, r.flagged, r.answerModel, r.retrievalMs, r.modelMs, r.totalMs,
        r.promptTokens, r.completionTokens, r.cacheHitTokens, r.cacheMissTokens, r.peak, r.costUsd, r.errorCode, r.clientKey, r.retrieval,
      ],
    );
  }
}

export type ServiceDeps = {
  chat: ChatDeps;
  logger: QueryLogger;
  prices: Prices | null;
  now?: () => Date;
  logError?: (message: string) => void;
};

export type ServiceResult =
  | { ok: true; response: ChatResponse; log: QueryLogRow; details: Awaited<ReturnType<typeof answerQuestionDetailed>>["details"] }
  | { ok: false; error: unknown; log: QueryLogRow };

export function errorCode(error: unknown): string {
  const provider = asProviderError(error);
  if (provider) return `provider_${provider.kind}${provider.upstreamStatus ? `_${provider.upstreamStatus}` : ""}`;
  if (error instanceof NotConfiguredError || (error instanceof Error && error.name === "NotConfiguredError")) return "not_configured";
  const db = dbErrorCode(error);
  if (db !== undefined) return `db_${db ?? "unknown"}`;
  return "internal";
}

export async function runChat(deps: ServiceDeps, request: ChatRequest, ctx: LogContext): Promise<ServiceResult> {
  const startedAt = (deps.now ?? (() => new Date()))();
  const start = performance.now();
  const base = {
    source: ctx.source,
    runId: ctx.runId,
    config: ctx.config,
    question: request.question,
    retrieval: request.retrieval ?? deps.chat.defaultRetrieval ?? "vector",
    strategy: request.strategy,
    k: request.k,
    filters: request.filters,
    clientKey: ctx.clientKey,
  };

  let result: ServiceResult;
  try {
    const { response, details } = await answerQuestionDetailed(deps.chat, request);
    const usage = response.usage;
    const tokens = {
      promptTokens: usage?.promptTokens ?? 0,
      completionTokens: usage?.completionTokens ?? 0,
      cacheHitTokens: usage?.cacheHitTokens ?? 0,
      cacheMissTokens: usage?.cacheMissTokens ?? 0,
    };
    // A threshold refusal makes no model call: 0 tokens, cost 0.
    const priced = deps.prices ? costAt(tokens, startedAt, deps.prices) : null;
    result = {
      ok: true,
      response,
      details,
      log: {
        ...base,
        retrieved: details.chunks.map((c, i) => ({ chunkId: c.chunkId, score: c.score, rank: i + 1, ...(c.hybrid ?? {}) })),
        citedChunkIds: response.citations.map((c) => c.chunkId),
        answer: response.answer,
        refused: response.refused,
        refusalReason: details.refusalReason,
        flagged: response.flagged,
        answerModel: details.answerModel,
        retrievalMs: details.retrievalMs,
        modelMs: details.modelMs,
        totalMs: Math.round(performance.now() - start),
        ...tokens,
        peak: priced?.peak ?? isPeak(startedAt, deps.prices),
        costUsd: priced ? priced.cost : null,
        errorCode: null,
      },
    };
  } catch (error) {
    result = {
      ok: false,
      error,
      log: {
        ...base,
        retrieved: [],
        citedChunkIds: [],
        answer: null,
        refused: true,
        refusalReason: "error",
        flagged: false,
        answerModel: deps.chat.provider?.model ?? null,
        retrievalMs: null,
        modelMs: null,
        totalMs: Math.round(performance.now() - start),
        promptTokens: 0,
        completionTokens: 0,
        cacheHitTokens: 0,
        cacheMissTokens: 0,
        peak: isPeak(startedAt, deps.prices),
        costUsd: deps.prices ? 0 : null,
        errorCode: errorCode(error),
      },
    };
  }

  try {
    await deps.logger.write(result.log);
  } catch (error) {
    // The answer still goes back to the user. Only the Postgres error code is reported.
    const db = dbErrorCode(error);
    const code = db === undefined ? "not a database error" : (db ?? "unknown");
    deps.logError?.(`Query log not written (Postgres error code: ${code})`);
  }
  return result;
}
