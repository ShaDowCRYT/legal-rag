import express, { type ErrorRequestHandler } from "express";
import type { JobStore } from "./ingestion/jobs.js";
import type { ChunkStore } from "./query/chunks.js";
import type { RateLimiter } from "./query/rateLimit.js";
import type { ServiceDeps } from "./query/service.js";
import { chatRouter, chunksRouter } from "./routes/chat.js";
import { ingestionRouter } from "./routes/ingestion.js";

export type AppDeps = {
  jobs?: JobStore;
  /** Chat + query logging + cost (Phase 3). */
  service?: ServiceDeps;
  rateLimiter?: RateLimiter;
  chunks?: ChunkStore;
  /** How many proxies sit in front of the server (Render: 1). Used for the client IP. */
  trustProxyHops?: number;
  logError?: (message: string) => void;
};

export function createApp(deps: AppDeps = {}) {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", deps.trustProxyHops ?? 0);
  app.use(express.json({ limit: "16kb" }));

  app.get("/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  const logError = deps.logError ?? (() => {});
  if (deps.jobs) app.use("/v1/ingestion", ingestionRouter(deps.jobs));
  if (deps.service && deps.rateLimiter) {
    app.use("/v1/chat", chatRouter({ service: deps.service, rateLimiter: deps.rateLimiter, logError }));
  }
  if (deps.chunks) app.use("/v1/chunks", chunksRouter(deps.chunks));

  // Errors: log a safe message (never the request body or secrets) and return a generic 500.
  const onError: ErrorRequestHandler = (error, _req, res, _next) => {
    if (error?.type === "entity.parse.failed") {
      res.status(400).json({ error: "The request body is not valid JSON." });
      return;
    }
    if (error?.type === "entity.too.large") {
      res.status(413).json({ error: "The request body is too large." });
      return;
    }
    logError(error instanceof Error ? `${error.name}: ${error.message}` : "Unknown error");
    res.status(500).json({ error: "Internal server error." });
  };
  app.use(onError);

  return app;
}
