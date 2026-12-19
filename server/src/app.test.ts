import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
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
    expect(await res.json()).toMatchObject({ status: "ok" });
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

describe("Phase 5B: health memory and the web app", () => {
  it("GET /health also reports the process memory (rss_mb)", async () => {
    const body = (await (await fetch(`${base}/health`)).json()) as { status: string; rss_mb: number };
    expect(body.status).toBe("ok");
    expect(body.rss_mb).toBeGreaterThan(10);
    expect(body.rss_mb).toBeLessThan(100_000);
  });

  it("serves the built web app: /, assets and other pages; /v1 paths stay JSON", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "web-"));
    fs.writeFileSync(path.join(dir, "index.html"), "<!doctype html><title>legal-rag</title>");
    fs.mkdirSync(path.join(dir, "assets"));
    fs.writeFileSync(path.join(dir, "assets", "app.js"), "console.log(1)");
    const server = createApp({ webDir: dir }).listen(0);
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const home = await fetch(`${url}/`);
      expect(home.status).toBe(200);
      expect(await home.text()).toContain("<title>legal-rag</title>");
      expect((await fetch(`${url}/assets/app.js`)).headers.get("content-type")).toMatch(/javascript/);
      expect(await (await fetch(`${url}/ingestion`)).text()).toContain("<title>legal-rag</title>");
      const api = await fetch(`${url}/v1/nothing`);
      expect(api.status).toBe(404);
      expect(await api.json()).toEqual({ error: "Not found." });
      expect(await (await fetch(`${url}/health`)).json()).toMatchObject({ status: "ok" });
    } finally {
      server.close();
    }
  });

  // Negative control: without webDir there is no web page, and a webDir without index.html is refused.
  it("without webDir, / is not served; a webDir with no index.html is refused", async () => {
    expect((await fetch(`${base}/`)).status).toBe(404);
    expect(() => createApp({ webDir: fs.mkdtempSync(path.join(os.tmpdir(), "empty-")) })).toThrow(/index\.html/);
  });

  it("without a job store, the ingestion API is not mounted (production: INGESTION_WORKER=off)", async () => {
    const server = createApp({}).listen(0);
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      expect((await fetch(`${url}/v1/ingestion`, { method: "POST" })).status).toBe(404);
    } finally {
      server.close();
    }
  });
});
