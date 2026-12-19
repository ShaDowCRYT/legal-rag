import type { ChatMessage } from "./prompt.js";

// Answer provider. The real one calls DeepSeek's OpenAI-compatible
// /chat/completions with plain fetch. Settings confirmed on the live DeepSeek
// docs (api-docs.deepseek.com, "Create Chat Completion" and "Thinking Mode"):
// - "thinking": {"type": "disabled"} turns thinking (reasoning) mode off; it is
//   ON by default when omitted;
// - temperature 0 (temperature has no effect in thinking mode, so thinking must be off);
// - usage has prompt_tokens, completion_tokens, prompt_cache_hit_tokens and
//   prompt_cache_miss_tokens; reasoning appears as message.reasoning_content.
// Errors never contain the API key or the provider's raw response body.

export const PROVIDER_TIMEOUT_MS = 20_000;

export type Usage = {
  promptTokens: number;
  completionTokens: number;
  cacheHitTokens: number;
  cacheMissTokens: number;
  /** From usage.completion_tokens_details.reasoning_tokens; 0 or absent when thinking is off. */
  reasoningTokens: number;
  /** Length of message.reasoning_content; 0 when thinking is off. */
  reasoningContentChars: number;
};

export type Completion = { content: string; usage: Usage; model: string };

export interface AnswerProvider {
  readonly model: string;
  complete(messages: ChatMessage[]): Promise<Completion>;
}

export class ProviderError extends Error {
  override readonly name = "ProviderError";
  constructor(
    readonly kind: "timeout" | "upstream" | "bad_response" | "not_configured",
    message: string,
    readonly upstreamStatus?: number,
  ) {
    super(message);
  }
  /** 504 for a timeout, 503 when not configured, 502 for everything else. */
  get httpStatus(): number {
    if (this.kind === "timeout") return 504;
    if (this.kind === "not_configured") return 503;
    return 502;
  }
}

type DeepSeekResponse = {
  model?: string;
  choices?: { message?: { content?: string | null; reasoning_content?: string | null } }[];
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_cache_hit_tokens?: number;
    prompt_cache_miss_tokens?: number;
    completion_tokens_details?: { reasoning_tokens?: number };
  };
};

export class DeepSeekProvider implements AnswerProvider {
  constructor(
    private readonly options: {
      baseUrl: string;
      apiKey: string;
      model: string;
      timeoutMs?: number;
      fetchImpl?: typeof fetch;
    },
  ) {}

  get model(): string {
    return this.options.model;
  }

  /** The exact JSON body sent to DeepSeek (exported for tests). */
  requestBody(messages: ChatMessage[]): Record<string, unknown> {
    return {
      model: this.options.model,
      messages,
      temperature: 0,
      thinking: { type: "disabled" },
      stream: false,
    };
  }

  async complete(messages: ChatMessage[]): Promise<Completion> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.options.timeoutMs ?? PROVIDER_TIMEOUT_MS);
    const url = `${this.options.baseUrl.replace(/\/+$/, "")}/chat/completions`;
    let res: Response;
    try {
      res = await (this.options.fetchImpl ?? fetch)(url, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${this.options.apiKey}` },
        body: JSON.stringify(this.requestBody(messages)),
        signal: controller.signal,
      });
    } catch (error) {
      if (controller.signal.aborted) {
        throw new ProviderError("timeout", "The answer model did not respond in time.");
      }
      // Network errors carry no secrets, but we keep only a fixed message anyway.
      throw new ProviderError("upstream", `Could not reach the answer model (${(error as Error).name}).`);
    } finally {
      clearTimeout(timer);
    }

    if (!res.ok) {
      // The provider's body may echo request details, so it is never passed on.
      throw new ProviderError("upstream", `The answer model returned HTTP ${res.status}.`, res.status);
    }

    let body: DeepSeekResponse;
    try {
      body = (await res.json()) as DeepSeekResponse;
    } catch {
      throw new ProviderError("bad_response", "The answer model returned a response that is not JSON.");
    }
    const message = body.choices?.[0]?.message;
    const content = message?.content;
    const u = body.usage;
    if (typeof content !== "string" || !u || typeof u.prompt_tokens !== "number" || typeof u.completion_tokens !== "number") {
      throw new ProviderError("bad_response", "The answer model returned an unexpected response.");
    }
    return {
      content,
      model: body.model ?? this.options.model,
      usage: {
        promptTokens: u.prompt_tokens,
        completionTokens: u.completion_tokens,
        cacheHitTokens: u.prompt_cache_hit_tokens ?? 0,
        cacheMissTokens: u.prompt_cache_miss_tokens ?? 0,
        reasoningTokens: u.completion_tokens_details?.reasoning_tokens ?? 0,
        reasoningContentChars: (message?.reasoning_content ?? "").length,
      },
    };
  }
}

/**
 * Recognises a ProviderError by its name and fields, not only by `instanceof`.
 * The proof and evaluation scripts load server modules through tsx, which can
 * give two separate copies of this file; an error from one copy is then not
 * `instanceof` the other copy's class. (Found in the full evaluation run
 * eval-final-1: timeouts were not retried.)
 */
export function asProviderError(error: unknown): { kind: ProviderError["kind"]; upstreamStatus?: number; httpStatus: number; message: string } | null {
  if (error instanceof ProviderError) return error;
  if (error instanceof Error && error.name === "ProviderError" && typeof (error as { kind?: unknown }).kind === "string") {
    const e = error as Error & { kind: ProviderError["kind"]; upstreamStatus?: number };
    const httpStatus = e.kind === "timeout" ? 504 : e.kind === "not_configured" ? 503 : 502;
    return { kind: e.kind, upstreamStatus: e.upstreamStatus, httpStatus, message: e.message };
  }
  return null;
}

/** Fake provider for unit tests: returns a fixed answer and records every call. */
export class FakeAnswerProvider implements AnswerProvider {
  readonly model = "fake-provider";
  readonly calls: ChatMessage[][] = [];
  constructor(private readonly reply: string | ((messages: ChatMessage[]) => string) = "The answer [1].") {}
  async complete(messages: ChatMessage[]): Promise<Completion> {
    this.calls.push(messages);
    const content = typeof this.reply === "function" ? this.reply(messages) : this.reply;
    return {
      content,
      model: this.model,
      usage: { promptTokens: 100, completionTokens: 20, cacheHitTokens: 0, cacheMissTokens: 100, reasoningTokens: 0, reasoningContentChars: 0 },
    };
  }
}
