/** Parse a seconds field into whole ms; empty/invalid/non-positive → undefined. */
export function parseTimeoutMs(seconds: string): number | undefined {
  const trimmed = seconds.trim();
  if (!trimmed) {
    return undefined;
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value <= 0) {
    return undefined;
  }
  const ms = Math.round(value * 1000);
  return ms > 0 ? ms : undefined;
}
