import { Router, type Request } from "express";
import { z } from "zod";
import { chatBodySchema, NotConfiguredError } from "../query/chat.js";
import type { ChunkStore } from "../query/chunks.js";
import { asProviderError } from "../query/provider.js";
import { clientKeyFromIp, type RateLimiter } from "../query/rateLimit.js";
import { runChat, type ServiceDeps } from "../query/service.js";

// POST /v1/chat       -> answer a question from the documents (rate limited; every
//                        valid request writes one query_logs row, source "api", or
//                        "smoke" with the header X-Query-Source: smoke)
// GET  /v1/chunks/:id -> the original text of one chunk (for citation pop-ups)

export function chatRouter(deps: {
  service: ServiceDeps;
  rateLimiter: RateLimiter;
  logError: (message: string) => void;
}): Router {
  const router = Router();

  router.post("/", async (req: Request, res) => {
    // 1. Rate limit FIRST, and fail CLOSED: this endpoint costs money.
    const clientKey = clientKeyFromIp(req.ip ?? "unknown");
    let decision;
    try {
      decision = await deps.rateLimiter.check(clientKey);
    } catch (error) {
      deps.logError(`Rate-limit check failed, request refused: ${error instanceof Error ? `${error.name}: ${error.message}` : "unknown"}`);
      res.status(503).json({ error: "The service is temporarily unavailable. Please try again shortly." });
      return;
    }
    if (!decision.allowed) {
      res.setHeader("Retry-After", String(decision.retryAfterSeconds));
      res.status(429).json({ error: "Too many questions. Please wait and try again.", retryAfterSeconds: decision.retryAfterSeconds });
      return;
    }

    // 2. Validate the body.
    const body = chatBodySchema.safeParse(req.body ?? {});
    if (!body.success) {
      const fields = [...new Set(body.error.issues.map((i) => i.path.join(".") || "(body)"))];
      res.status(400).json({ error: `Invalid request: ${fields.join(", ")}` });
      return;
    }

    // 3. Answer (and write the query log).
    // A smoke test (scripts/smoke.mjs) marks itself with the header X-Query-Source: smoke so its
    // rows can be told apart in query_logs. Only "smoke" is accepted; anything else is "api"
    // (a caller can never label itself "eval"). The rate limit applies to smoke tests too.
    const source = req.get("x-query-source") === "smoke" ? "smoke" : "api";
    const result = await runChat(deps.service, body.data, { source, runId: null, config: null, clientKey });
    if (result.ok) {
      res.json(result.response);
      return;
    }
    {
      const error = result.error;
      const providerError = asProviderError(error);
      if (providerError) {
        deps.logError(`Answer model error (${providerError.kind}): ${providerError.message}`);
        res.status(providerError.httpStatus).json({ error: providerError.kind === "timeout" ? "The answer model took too long. Please try again." : "The answer model is not available right now. Please try again." });
        return;
      }
      if (error instanceof NotConfiguredError) {
        res.status(503).json({ error: "The answer model is not configured on this server." });
        return;
      }
      deps.logError(`Chat failed: ${error instanceof Error ? `${error.name}: ${error.message}` : "unknown"}`);
      res.status(500).json({ error: "Internal server error." });
    }
  });

  return router;
}

export const chunkIdParams = z.strictObject({
  id: z.string().regex(/^[1-9]\d{0,14}$/, "must be a positive whole number").transform(Number),
});

export function chunksRouter(chunks: ChunkStore): Router {
  const router = Router();
  router.get("/:id", async (req, res, next) => {
    const params = chunkIdParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: "The chunk id must be a positive whole number." });
      return;
    }
    try {
      const chunk = await chunks.get(params.data.id);
      if (!chunk) {
        res.status(404).json({ error: "No chunk with this id." });
        return;
      }
      res.json(chunk);
    } catch (error) {
      next(error);
    }
  });
  return router;
}
