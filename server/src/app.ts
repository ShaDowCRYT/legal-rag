import fs from "node:fs";
import path from "node:path";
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
  /** Folder of the built web app (web/dist). When set, the server also serves the web page (one service, one URL). */
  webDir?: string;
  logError?: (message: string) => void;
};

const MB = 1024 * 1024;

export function createApp(deps: AppDeps = {}) {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", deps.trustProxyHops ?? 0);
  app.use(express.json({ limit: "16kb" }));

  // rss_mb: memory used by this process (resident set size), to watch Render's 512 MB limit.
  app.get("/health", (_req, res) => {
    res.json({ status: "ok", rss_mb: Math.round((process.memoryUsage().rss / MB) * 10) / 10 });
  });

  const logError = deps.logError ?? (() => {});
  if (deps.jobs) app.use("/v1/ingestion", ingestionRouter(deps.jobs));
  if (deps.service && deps.rateLimiter) {
    app.use("/v1/chat", chatRouter({ service: deps.service, rateLimiter: deps.rateLimiter, logError }));
  }
  if (deps.chunks) app.use("/v1/chunks", chunksRouter(deps.chunks));

  // The built web app. Every GET outside /v1 and /health gets a file or index.html.
  if (deps.webDir) {
    const index = path.join(deps.webDir, "index.html");
    if (!fs.existsSync(index)) throw new Error("webDir has no index.html (run the web build).");
    app.use(express.static(deps.webDir, { index: "index.html", maxAge: "1h" }));
    app.get(/^(?!\/v1\/|\/health$).*/, (_req, res) => {
      res.sendFile(index);
    });
  }
  // Unknown API paths stay JSON 404s (never the web page).
  app.use("/v1", (_req, res) => {
    res.status(404).json({ error: "Not found." });
  });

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
