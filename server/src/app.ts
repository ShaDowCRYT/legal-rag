import express, { type ErrorRequestHandler } from "express";
import type { JobStore } from "./ingestion/jobs.js";
import { ingestionRouter } from "./routes/ingestion.js";

export type AppDeps = {
  jobs?: JobStore;
  logError?: (message: string) => void;
};

export function createApp(deps: AppDeps = {}) {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "16kb" }));

  app.get("/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  if (deps.jobs) app.use("/v1/ingestion", ingestionRouter(deps.jobs));

  // Errors: log a safe message (never the request body or secrets) and return a generic 500.
  const onError: ErrorRequestHandler = (error, _req, res, _next) => {
    if (error?.type === "entity.parse.failed") {
      res.status(400).json({ error: "The request body is not valid JSON." });
      return;
    }
    deps.logError?.(error instanceof Error ? `${error.name}: ${error.message}` : "Unknown error");
    res.status(500).json({ error: "Internal server error." });
  };
  app.use(onError);

  return app;
}
