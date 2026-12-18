// Startup guard: stops the app if it is pointed at a LOCAL port that belongs to
// another project, or if any Redis setting is present. legal-rag's local
// Postgres is on port 5442. See the ports block in AGENTS.md.
//
// The forbidden ports only apply to local hosts (localhost, 127.0.0.1, ::1).
// Hosted Postgres (for example Neon) normally uses port 5432 and its URLs
// usually leave the port out, so remote hosts are allowed on any port.

export const FORBIDDEN_DATABASE_PORTS = ["5432", "5433", "5440", "5441"] as const;

// new URL() returns IPv6 hosts in brackets, so both spellings are listed.
export const LOCAL_HOSTS = ["localhost", "127.0.0.1", "::1", "[::1]"] as const;

export type GuardResult = { ok: true } | { ok: false; reason: string };

type EnvLike = Record<string, string | undefined>;

/** Host and port of a postgres URL. A URL with no port means the default 5432. */
function parseDatabaseUrl(url: string): { host: string; port: string } | null {
  try {
    const parsed = new URL(url);
    return { host: parsed.hostname.toLowerCase(), port: parsed.port === "" ? "5432" : parsed.port };
  } catch {
    return null;
  }
}

export function isLocalHost(host: string): boolean {
  return (LOCAL_HOSTS as readonly string[]).includes(host);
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
    const target = parseDatabaseUrl(databaseUrl);
    if (target === null) {
      return { ok: false, reason: "DATABASE_URL is not a valid URL." };
    }
    if (
      isLocalHost(target.host) &&
      (FORBIDDEN_DATABASE_PORTS as readonly string[]).includes(target.port)
    ) {
      return {
        ok: false,
        reason: `DATABASE_URL points to local port ${target.port}, which belongs to another project. legal-rag's local Postgres is on port 5442.`,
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
