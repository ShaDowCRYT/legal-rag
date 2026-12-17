import express from "express";

// Phase 0: app shell only. RAG routes arrive in later phases.
export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "16kb" }));

  app.get("/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  return app;
}
