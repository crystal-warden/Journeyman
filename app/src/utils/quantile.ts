/** The value at quantile `q` (0 to 1) of numbers already sorted ascending, taking the lower of two neighbours. 0 when empty. */
export function quantile(sorted: number[], q: number): number {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor(q * (sorted.length - 1)));
  return sorted[idx];
}
