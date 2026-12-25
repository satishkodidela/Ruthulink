import type { Product } from '@rythulink/api';
import { productMatchesQuery } from './productSearch';

/**
 * Farmer shop-page stock search (#777): a claimed shop can list dozens of
 * products, each a full card — checking "does this shop have Gromor DAP?"
 * meant scrolling the whole list. The Products screen already searches
 * the way a farmer asks a shopkeeper (`productMatchesQuery`, #315/#482);
 * the shop page reuses it on the shop's own rows only, so a match can
 * never surface another shop's stock or price under this shop's name.
 *
 * The search bar only appears once the list is long enough that scanning
 * it card by card is real work; a handful of rows stays uncluttered.
 */
export const SHOP_STOCK_SEARCH_MIN_ROWS = 7;

export function showShopStockSearch(rowCount: number): boolean {
  return rowCount >= SHOP_STOCK_SEARCH_MIN_ROWS;
}

export function filterShopStockRows<R extends { product: Product }>(
  rows: R[],
  query: string,
): R[] {
  if (!query.trim()) return rows;
  return rows.filter((r) => productMatchesQuery(r.product, query));
}
