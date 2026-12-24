import type { Order, OrderItem } from '@rythulink/api';

/**
 * Stock on hand vs ordered qty for a requested order (#773, slice of
 * #726). Display only: Accept still reserves stock server-side and can
 * fail; this just lets the owner see a shortfall before tapping Accept.
 * Only meaningful while `requested` — after Accept the server has
 * already decremented stock, so callers must not show it then.
 * Unknown stock (null/absent) stays unknown, never a guessed number.
 */
export type LineStockKind = 'ok' | 'short' | 'markedOut' | 'unknown';

export interface LineStock {
  kind: LineStockKind;
  /** Stock on hand, or null when unknown. */
  have: number | null;
  /** Total ordered qty for this product across all lines. */
  need: number;
}

export function lineStockStates(order: Pick<Order, 'items'>): LineStock[] {
  const needByProduct = new Map<string, number>();
  for (const item of order.items) {
    needByProduct.set(item.productId, (needByProduct.get(item.productId) ?? 0) + item.qty);
  }
  return order.items.map((item) => lineStock(item, needByProduct.get(item.productId) ?? item.qty));
}

function lineStock(item: OrderItem, need: number): LineStock {
  const have = typeof item.stockQty === 'number' && Number.isFinite(item.stockQty)
    ? item.stockQty : null;
  if (item.stockOutOfStock) return { kind: 'markedOut', have, need };
  if (have === null) return { kind: 'unknown', have: null, need };
  return { kind: have >= need ? 'ok' : 'short', have, need };
}

export function hasStockShortfall(order: Pick<Order, 'items'>): boolean {
  return lineStockStates(order).some((s) => s.kind === 'short' || s.kind === 'markedOut');
}
