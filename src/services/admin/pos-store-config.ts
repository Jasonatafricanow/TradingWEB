export function parsePosTaxRateBps(value: unknown): number {
  if (typeof value !== "string" && typeof value !== "number") return 0;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  const bps = Math.round(parsed < 1 ? parsed * 10_000 : parsed * 100);
  return Math.min(bps, 10_000);
}

export function parseUnapprovedDiscountBps(value: unknown): number {
  const number = typeof value === 'number' || typeof value === 'string' ? Number(value) : NaN;
  return Number.isInteger(number) && number >= 0 && number <= 10000 ? number : 0;
}

export function parseStoreMetadata(value: unknown): Record<string, unknown> {
  let current: unknown = value;
  for (let depth = 0; depth < 2 && typeof current === "string"; depth++) {
    try {
      current = JSON.parse(current);
    } catch {
      return {};
    }
  }
  return current && typeof current === "object" && !Array.isArray(current)
    ? (current as Record<string, unknown>)
    : {};
}
