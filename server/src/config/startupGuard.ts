// Startup guard: stops the app if it is pointed at a port that belongs to
// another project, or if any Redis setting is present. legal-rag uses only
// Postgres on host port 5442. See the ports block in AGENTS.md.

export const FORBIDDEN_DATABASE_PORTS = ["5432", "5433", "5440", "5441"] as const;

export type GuardResult = { ok: true } | { ok: false; reason: string };

type EnvLike = Record<string, string | undefined>;

/** Port of a postgres URL. A URL with no port means the default 5432. */
function databasePort(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.port === "" ? "5432" : parsed.port;
  } catch {
    return null;
  }
}

export function checkStartupGuard(env: EnvLike): GuardResult {
  // Any variable whose name contains REDIS_URL counts (REDIS_URL, UPSTASH_REDIS_URL, ...).
  const redisKey = Object.keys(env).find(
    (key) => /REDIS_URL/i.test(key) && (env[key] ?? "").trim() !== "",
  );
  if (redisKey) {
    return {
      ok: false,
      reason: `${redisKey} is set. legal-rag does not use Redis. Remove ${redisKey} from your environment or .env file.`,
    };
  }

  const databaseUrl = env.DATABASE_URL;
  if (databaseUrl !== undefined && databaseUrl.trim() !== "") {
    const port = databasePort(databaseUrl);
    if (port === null) {
      return { ok: false, reason: "DATABASE_URL is not a valid URL." };
    }
    if ((FORBIDDEN_DATABASE_PORTS as readonly string[]).includes(port)) {
      return {
        ok: false,
        reason: `DATABASE_URL uses port ${port}, which belongs to another project. legal-rag's local Postgres is on port 5442.`,
      };
    }
  }

  return { ok: true };
}

/** Throws a clear error if the guard fails. Call this before anything else at startup. */
export function assertStartupGuard(env: EnvLike): void {
  const result = checkStartupGuard(env);
  if (!result.ok) {
    throw new Error(`Startup guard: ${result.reason}`);
  }
}
