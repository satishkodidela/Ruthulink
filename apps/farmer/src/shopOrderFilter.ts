import type { ShopStatus } from './shopStatus';

/**
 * "Can order" filter for the farmer Shops list (#767, slice of #723).
 * Same rule as the status badge (#341): only a shop whose live directory
 * status is approved can take an order. Unknown status (directory load
 * pending or failed) is never treated as orderable — the filter shows
 * nothing rather than inventing orderable shops, and the empty state
 * says honestly whether that means "none yet", "still checking" or
 * "could not check".
 *
 * Demo mode gets no exception: the Shops list is the real directory
 * even in demo (demo stock shops live elsewhere), and demo never
 * fetches live status, so "Can order" there shows the honest joining
 * empty state instead of marking unclaimed shops orderable.
 */
export type ShopOrderFilter = 'all' | 'canOrder';

export type DirectoryState = 'ready' | 'loading' | 'error' | 'demo';

export function isOrderableShop(status: ShopStatus | undefined): boolean {
  return status?.approved === true;
}

export function filterShopsByOrder<T extends { id: string }>(
  shops: readonly T[],
  filter: ShopOrderFilter,
  statusMap: ReadonlyMap<string, ShopStatus>,
): T[] {
  if (filter === 'all') return [...shops];
  return shops.filter((s) => isOrderableShop(statusMap.get(s.id)));
}

/** Orderable shops in the full (pre-search) list, for honest empty states. */
export function countOrderableShops<T extends { id: string }>(
  shops: readonly T[],
  statusMap: ReadonlyMap<string, ShopStatus>,
): number {
  return shops.filter((s) => isOrderableShop(statusMap.get(s.id))).length;
}

export type ShopsEmptyKind =
  | 'none'
  | 'canOrderNone'
  | 'canOrderChecking'
  | 'canOrderCheckFailed'
  | 'search'
  | 'noShops';

/**
 * Which empty state the Shops screen shows — never a blank screen.
 * "canOrderNone" (shops are joining) is only claimed when the live
 * directory actually loaded and no shop is approved yet (demo shows
 * the same joining state: its list is the real, still-joining
 * directory). A pending or failed load says so instead of asserting
 * none exist. If orderable shops exist but the search text excluded
 * them all, it is a search empty state, not a "no shop can take
 * orders" claim.
 */
export function shopsEmptyKind(args: {
  filter: ShopOrderFilter;
  query: string;
  shownCount: number;
  orderableCount: number;
  directoryState: DirectoryState;
}): ShopsEmptyKind {
  const { filter, query, shownCount, orderableCount, directoryState } = args;
  if (shownCount > 0) return 'none';
  if (filter === 'canOrder') {
    if (orderableCount > 0) return 'search';
    if (directoryState === 'loading') return 'canOrderChecking';
    if (directoryState === 'error') return 'canOrderCheckFailed';
    return 'canOrderNone';
  }
  return query !== '' ? 'search' : 'noShops';
}
