import { z } from "zod";
import { parsePeakHours } from "./peakHours.js";
import { assertStartupGuard } from "./startupGuard.js";

// Every environment variable the server reads is listed and validated here.
// Values that only later phases need are optional for now.

const optionalPrice = z.coerce.number().nonnegative().optional();

export const envSchema = z.object({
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

  // Local embedding model.
  EMBEDDING_MODEL: z.string().min(1).optional(),
  MODEL_CACHE_DIR: z.string().min(1).optional(),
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
