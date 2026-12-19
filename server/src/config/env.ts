import { z } from "zod";
import { parsePeakHours } from "./peakHours.js";
import { DEFAULT_EMBEDDING_MODEL, DEFAULT_SIMILARITY_THRESHOLD, MODEL_MAX_TOKENS, SPECIAL_TOKENS } from "./limits.js";
import { assertStartupGuard } from "./startupGuard.js";

// Every environment variable the server reads is listed and validated here.
// Values that only later phases need are optional for now.

const optionalPrice = z.coerce.number().nonnegative().optional();

export const envObjectSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(3300),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),

  // Answer model (DeepSeek). No default model name: it must be set from DeepSeek's docs.
  DEEPSEEK_API_KEY: z.string().min(1).optional(),
  DEEPSEEK_BASE_URL: z.url().optional(),
  ANSWER_MODEL: z.string().min(1).optional(),

  // Prices in US dollars per 1 million tokens, copied from DeepSeek's pricing page.
  // DeepSeek has peak and off-peak prices. "Input" means cache-miss input tokens.
  PRICE_INPUT_PER_MTOK_PEAK: optionalPrice,
  PRICE_INPUT_PER_MTOK_OFFPEAK: optionalPrice,
  PRICE_CACHE_HIT_PER_MTOK_PEAK: optionalPrice,
  PRICE_CACHE_HIT_PER_MTOK_OFFPEAK: optionalPrice,
  PRICE_OUTPUT_PER_MTOK_PEAK: optionalPrice,
  PRICE_OUTPUT_PER_MTOK_OFFPEAK: optionalPrice,
  // Peak hours in UTC, for example "01:00-04:00,06:00-10:00" (weekdays only).
  PRICE_PEAK_HOURS_UTC: z
    .string()
    .transform((text, ctx) => {
      const windows = parsePeakHours(text);
      if (windows === null) {
        ctx.addIssue({ code: "custom", message: 'Use the format "HH:MM-HH:MM,HH:MM-HH:MM"' });
        return z.NEVER;
      }
      return windows;
    })
    .optional(),

  // Local embedding model. The project's model is fixed in AGENTS.md.
  EMBEDDING_MODEL: z.string().min(1).default(DEFAULT_EMBEDDING_MODEL),
  MODEL_CACHE_DIR: z.string().min(1).optional(),

  // Fixed-size chunking (strategy A), measured in tokens of the embedding model.
  CHUNK_SIZE_TOKENS: z.coerce.number().int().positive().default(400),
  CHUNK_OVERLAP_TOKENS: z.coerce.number().int().nonnegative().default(50),

  // Ingestion: which manifest to read, and whether this process runs the job worker.
  INGESTION_MANIFEST: z.string().min(1).default("data/documents.json"),
  INGESTION_WORKER: z.enum(["on", "off"]).default("on"),

  // Retrieval for /v1/chat when the request does not say: "vector" (baseline) or "hybrid".
  RETRIEVAL_MODE: z.enum(["vector", "hybrid"]).default("vector"),

  // Chat (Phase 2).
  // If the best retrieved chunk's cosine SIMILARITY is below this, the answer is
  // "I do not know based on these documents." and the model is not called.
  // The default is PROVISIONAL (see ARCHITECTURE.md); the owner picks the final value.
  SIMILARITY_THRESHOLD: z.coerce.number().min(0).max(1).default(DEFAULT_SIMILARITY_THRESHOLD),
  // Postgres-based rate limit on POST /v1/chat: RATE_LIMIT_MAX questions per window per client.
  RATE_LIMIT_MAX: z.coerce.number().int().positive().default(20),
  RATE_LIMIT_WINDOW_SECONDS: z.coerce.number().int().min(1).max(86_400).default(600),
  // Proxies in front of the server (0 locally, 1 on Render), so the client IP is right.
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
});


// The model reads at most MODEL_MAX_TOKENS tokens, and 2 of them are the special
// [CLS] and [SEP] tokens. A fixed-size chunk is overlap + size + 2 tokens.
export const envSchema = envObjectSchema.superRefine((env, ctx) => {
  const total = env.CHUNK_SIZE_TOKENS + env.CHUNK_OVERLAP_TOKENS + SPECIAL_TOKENS;
  if (total > MODEL_MAX_TOKENS) {
    ctx.addIssue({
      code: "custom",
      path: ["CHUNK_SIZE_TOKENS"],
      message: `CHUNK_SIZE_TOKENS + CHUNK_OVERLAP_TOKENS + ${SPECIAL_TOKENS} must be at most ${MODEL_MAX_TOKENS}`,
    });
  }
  if (env.CHUNK_OVERLAP_TOKENS >= env.CHUNK_SIZE_TOKENS) {
    ctx.addIssue({
      code: "custom",
      path: ["CHUNK_OVERLAP_TOKENS"],
      message: "CHUNK_OVERLAP_TOKENS must be smaller than CHUNK_SIZE_TOKENS",
    });
  }
});

export type Env = z.infer<typeof envSchema>;

// Old single-price names from Phase 0. They are rejected so a value is never silently ignored.
const RENAMED_VARIABLES: Record<string, string> = {
  PRICE_INPUT_PER_MTOK: "PRICE_INPUT_PER_MTOK_PEAK and PRICE_INPUT_PER_MTOK_OFFPEAK",
  PRICE_CACHE_HIT_PER_MTOK: "PRICE_CACHE_HIT_PER_MTOK_PEAK and PRICE_CACHE_HIT_PER_MTOK_OFFPEAK",
  PRICE_OUTPUT_PER_MTOK: "PRICE_OUTPUT_PER_MTOK_PEAK and PRICE_OUTPUT_PER_MTOK_OFFPEAK",
};

/**
 * Runs the startup guard, then validates the environment.
 * The error lists variable names only, never their values.
 */
export function loadEnv(source: Record<string, string | undefined>): Env {
  assertStartupGuard(source);
  // An empty line in .env (for example "ANSWER_MODEL=") means "not set".
  const cleaned = Object.fromEntries(
    Object.entries(source).filter(([, value]) => value !== undefined && value.trim() !== ""),
  );
  const renamed = Object.keys(RENAMED_VARIABLES).filter((name) => name in cleaned);
  if (renamed.length > 0) {
    const hints = renamed.map((name) => `${name} -> ${RENAMED_VARIABLES[name]}`);
    throw new Error(`Renamed environment variables, please update .env: ${hints.join("; ")}`);
  }
  const parsed = envSchema.safeParse(cleaned);
  if (!parsed.success) {
    const names = [...new Set(parsed.error.issues.map((issue) => issue.path.join(".")))];
    throw new Error(`Invalid environment variables: ${names.join(", ")}`);
  }
  return parsed.data;
}
