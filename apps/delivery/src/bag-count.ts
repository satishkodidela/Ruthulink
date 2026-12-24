/**
 * #771 (from #731): the bag check used to be one tick per order line, so a
 * line of 6 bags was "checked" with a single tap and a short load was easy
 * to miss. The driver now counts bags one by one per line; these helpers
 * keep that count honest. UI-only: the /loaded payload still sends the
 * order's total bag count, and only once every line is counted in full.
 */
export interface BagLine { qty: number }

/** A line's counted bags, clamped to 0..qty (never negative, never over). */
export function clampCounted(counted: number | undefined, qty: number): number {
  const total = Number.isFinite(qty) ? Math.max(0, Math.floor(qty)) : 0;
  const value = typeof counted === 'number' && Number.isFinite(counted)
    ? Math.floor(counted) : 0;
  return Math.min(total, Math.max(0, value));
}

/** True only when every line has been counted bag-by-bag in full. */
export function allBagsCounted(
  items: readonly BagLine[],
  counted: Readonly<Record<number, number>>,
): boolean {
  const total = items.reduce(
    (sum, item) => sum + (Number.isFinite(item.qty) ? Math.max(0, Math.floor(item.qty)) : 0), 0);
  return total > 0
    && items.every((item, n) => clampCounted(counted[n], item.qty)
      >= (Number.isFinite(item.qty) ? Math.max(0, Math.floor(item.qty)) : 0));
}

/** Total bags counted so far across all lines (for the progress line). */
export function countedBagTotal(
  items: readonly BagLine[],
  counted: Readonly<Record<number, number>>,
): number {
  return items.reduce((sum, item, n) => sum + clampCounted(counted[n], item.qty), 0);
}
