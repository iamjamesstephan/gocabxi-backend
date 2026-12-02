/** PostgreSQL SQLSTATE of an error, looking through Drizzle's wrapping (`cause`). */
export function pgErrorCode(error: unknown): string | undefined {
  for (let e: any = error; e; e = e.cause) {
    if (typeof e?.code === 'string' && /^[0-9A-Z]{5}$/.test(e.code)) {
      return e.code;
    }
  }
  return undefined;
}

/** A unique constraint was violated (insert or update of a duplicate). */
export const isUniqueViolation = (error: unknown) =>
  pgErrorCode(error) === '23505';
