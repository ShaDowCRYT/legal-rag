import { Router } from "express";
import { z } from "zod";
import type { JobStore } from "../ingestion/jobs.js";

// POST /v1/ingestion      -> starts a job for the files in data/documents.json, returns its id
// GET  /v1/ingestion/:id  -> status and progress of one job
//
// The POST body must be an empty JSON object (or no body): the files always come
// from data/documents.json on the server, never from the request.

export const startIngestionBody = z.strictObject({});
export const jobIdParams = z.strictObject({ id: z.uuid() });

export function ingestionRouter(jobs: JobStore): Router {
  const router = Router();

  router.post("/", async (req, res, next) => {
    const body = startIngestionBody.safeParse(req.body ?? {});
    if (!body.success) {
      res.status(400).json({ error: "The request body must be an empty JSON object." });
      return;
    }
    try {
      const id = await jobs.create();
      res.status(202).json({ id, status: "queued" });
    } catch (error) {
      next(error);
    }
  });

  router.get("/:id", async (req, res, next) => {
    const params = jobIdParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: "The job id must be a UUID." });
      return;
    }
    try {
      const job = await jobs.get(params.data.id);
      if (!job) {
        res.status(404).json({ error: "No ingestion job with this id." });
        return;
      }
      res.json(job);
    } catch (error) {
      next(error);
    }
  });

  return router;
}
