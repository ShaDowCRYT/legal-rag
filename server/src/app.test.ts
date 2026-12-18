import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import type { Job, JobStore } from "./ingestion/jobs.js";

/** In-memory job store for route tests (no database). */
class FakeJobStore implements JobStore {
  jobs = new Map<string, Job>();
  async create(): Promise<string> {
    const id = "11111111-2222-4333-8444-555555555555";
    const now = new Date(0).toISOString();
    this.jobs.set(id, { id, status: "queued", total: 0, done: 0, error: null, result: null, createdAt: now, updatedAt: now });
    return id;
  }
  async get(id: string): Promise<Job | null> {
    return this.jobs.get(id) ?? null;
  }
}

let base = "";
let close: () => void = () => {};
const store = new FakeJobStore();

beforeAll(() => {
  const server = createApp({ jobs: store }).listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => server.close();
});
afterAll(() => close());

const post = (body?: string) =>
  fetch(`${base}/v1/ingestion`, {
    method: "POST",
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body,
  });

describe("app", () => {
  it("GET /health returns ok", async () => {
    const res = await fetch(`${base}/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok" });
  });
});

describe("POST /v1/ingestion", () => {
  it("starts a job with an empty body", async () => {
    const res = await post("{}");
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ id: "11111111-2222-4333-8444-555555555555", status: "queued" });
  });

  it("starts a job with no body at all", async () => {
    expect((await post()).status).toBe(202);
  });

  // Negative controls: Zod rejects anything else.
  it("rejects a body with fields (files come only from data/documents.json)", async () => {
    const res = await post(JSON.stringify({ files: ["../../etc/passwd"] }));
    expect(res.status).toBe(400);
  });

  it("rejects invalid JSON", async () => {
    expect((await post("{not json")).status).toBe(400);
  });
});

describe("GET /v1/ingestion/:id", () => {
  it("returns status and progress", async () => {
    const res = await fetch(`${base}/v1/ingestion/11111111-2222-4333-8444-555555555555`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "queued", total: 0, done: 0 });
  });

  it("rejects an id that is not a UUID", async () => {
    expect((await fetch(`${base}/v1/ingestion/123`)).status).toBe(400);
  });

  it("returns 404 for an unknown job", async () => {
    expect((await fetch(`${base}/v1/ingestion/99999999-2222-4333-8444-555555555555`)).status).toBe(404);
  });
});
