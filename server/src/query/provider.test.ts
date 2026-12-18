import { describe, expect, it } from "vitest";
import { DeepSeekProvider, ProviderError } from "./provider.js";

// The DeepSeek provider with a fake fetch: no network, no real key.
const FAKE_KEY = "test-key-not-real";
const messages = [{ role: "user" as const, content: "Q" }];

function provider(fetchImpl: typeof fetch, timeoutMs = 20_000) {
  return new DeepSeekProvider({ baseUrl: "https://api.example.test/", apiKey: FAKE_KEY, model: "deepseek-flash", timeoutMs, fetchImpl });
}

const okBody = {
  model: "deepseek-flash",
  choices: [{ message: { role: "assistant", content: "Answer [1]." } }],
  usage: { prompt_tokens: 900, completion_tokens: 40, total_tokens: 940, prompt_cache_hit_tokens: 640, prompt_cache_miss_tokens: 260 },
};

describe("DeepSeek provider", () => {
  it("sends model, temperature 0 and thinking disabled to /chat/completions with the key in the header", async () => {
    let seen: { url: string; init: RequestInit } | undefined;
    const p = provider(async (url, init) => {
      seen = { url: String(url), init: init! };
      return new Response(JSON.stringify(okBody), { status: 200 });
    });
    const out = await p.complete(messages);
    expect(seen!.url).toBe("https://api.example.test/chat/completions");
    const body = JSON.parse(String(seen!.init.body));
    expect(body).toMatchObject({ model: "deepseek-flash", temperature: 0, thinking: { type: "disabled" }, stream: false });
    expect((seen!.init.headers as Record<string, string>).authorization).toBe(`Bearer ${FAKE_KEY}`);
    expect(out.content).toBe("Answer [1].");
    expect(out.usage).toEqual({
      promptTokens: 900, completionTokens: 40, cacheHitTokens: 640, cacheMissTokens: 260, reasoningTokens: 0, reasoningContentChars: 0,
    });
  });

  it("reports reasoning_content length (proof that thinking is on, if it ever is)", async () => {
    const body = { ...okBody, choices: [{ message: { content: "A [1].", reasoning_content: "thinking..." } }] };
    const out = await provider(async () => new Response(JSON.stringify(body))).complete(messages);
    expect(out.usage.reasoningContentChars).toBe(11);
  });

  it("an HTTP error becomes a safe 502 error: no key, no provider body", async () => {
    const p = provider(async () => new Response(`{"error":"invalid key ${FAKE_KEY}"}`, { status: 401 }));
    const error = (await p.complete(messages).catch((e: unknown) => e)) as ProviderError;
    expect(error).toBeInstanceOf(ProviderError);
    expect(error.httpStatus).toBe(502);
    expect(error.message).toBe("The answer model returned HTTP 401.");
    expect(error.message).not.toContain(FAKE_KEY);
    expect(error.message).not.toContain("invalid key");
  });

  it("a timeout becomes a 504 error (AbortController)", async () => {
    const hang: typeof fetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init!.signal!.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      });
    const error = (await provider(hang, 30).complete(messages).catch((e: unknown) => e)) as ProviderError;
    expect(error.kind).toBe("timeout");
    expect(error.httpStatus).toBe(504);
  });

  it("a network failure and a malformed body are 502 errors", async () => {
    const down = provider(async () => {
      throw new TypeError("fetch failed");
    });
    expect(((await down.complete(messages).catch((e: unknown) => e)) as ProviderError).httpStatus).toBe(502);
    const junk = provider(async () => new Response("not json"));
    expect(((await junk.complete(messages).catch((e: unknown) => e)) as ProviderError).kind).toBe("bad_response");
    const noUsage = provider(async () => new Response(JSON.stringify({ choices: [{ message: { content: "x" } }] })));
    expect(((await noUsage.complete(messages).catch((e: unknown) => e)) as ProviderError).kind).toBe("bad_response");
  });
});
