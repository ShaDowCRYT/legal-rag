// Database errors. We throw a DbError with a short, safe message and keep the
// real Postgres error (with its code, detail, constraint, ...) in error.cause.
// The message never contains the connection string or query parameters.

export type PgErrorShape = {
  code?: string; // SQLSTATE, e.g. "23505" unique_violation
  detail?: string;
  constraint?: string;
  table?: string;
  message: string;
};

export class DbError extends Error {
  override readonly name = "DbError";

  constructor(message: string, options: { cause: unknown }) {
    super(message, options);
  }

  /** The SQLSTATE code of the underlying Postgres error, if there is one. */
  get pgCode(): string | undefined {
    const cause = this.cause as Partial<PgErrorShape> | undefined;
    return typeof cause?.code === "string" ? cause.code : undefined;
  }
}

/** The Postgres code of a DbError, recognised by name too (see asProviderError for why), or null. */
export function dbErrorCode(error: unknown): string | null | undefined {
  if (error instanceof DbError) return error.pgCode ?? null;
  if (error instanceof Error && error.name === "DbError") {
    const code = (error.cause as { code?: unknown } | undefined)?.code;
    return typeof code === "string" ? code : null;
  }
  return undefined; // not a database error
}

export const PG_UNIQUE_VIOLATION = "23505";
export const PG_UNDEFINED_TABLE = "42P01";

export function wrapDbError(what: string, error: unknown): DbError {
  if (error instanceof DbError) return error;
  return new DbError(`Database error while ${what}`, { cause: error });
}
