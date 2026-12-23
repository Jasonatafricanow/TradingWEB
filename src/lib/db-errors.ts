/**
 * Detect MySQL duplicate-key / unique-constraint errors (`ER_DUP_ENTRY` / errno `1062`),
 * including wrapped Drizzle `cause` errors.
 */
export function isDuplicateKeyError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as {
    code?: unknown;
    errno?: unknown;
    cause?: { code?: unknown; errno?: unknown } | null;
  };
  return (
    candidate.code === "ER_DUP_ENTRY" ||
    candidate.errno === 1062 ||
    candidate.cause?.code === "ER_DUP_ENTRY" ||
    candidate.cause?.errno === 1062
  );
}
