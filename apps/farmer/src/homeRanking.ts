import type { Order, OrderState, Product, ShopWithDistance } from '@rythulink/api';

/**
 * Home dashboard ranking (Sathish, 2026-12-19): a farmer opens the app with
 * a need or a repeat purchase from his trusted shop. Relationship beats
 * pure distance, so purchased shops/products lead; a guest or new farmer
 * has no history, so nearest shops + popular staples carry the home.
 * Everything here is derived client-side from the farmer's own orders —
 * no fake popularity data.
 */

/** States where money/goods actually changed hands (a real purchase). */
export const PURCHASED_STATES: ReadonlySet<OrderState> = new Set([
  'paid', 'ready', 'collected', 'out_for_delivery', 'delivered',
]);

export function purchasedOrders(orders: Order[]): Order[] {
  return orders
    .filter((o) => PURCHASED_STATES.has(o.state))
    .sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
}

export interface BuyAgainItem {
  product: Product;
  shopId: string;
  shopName: string;
  timesBought: number;
  lastQty: number;
  lastPricePaise: number;
  lastBoughtAt: string;
}

/** Recent/frequent products from purchase history, deduped by product. */
export function buyAgainItems(
  orders: Order[], products: Product[], limit = 8,
): BuyAgainItem[] {
  const byId = new Map(products.map((p) => [p.id, p]));
  const agg = new Map<string, BuyAgainItem>();
  for (const order of purchasedOrders(orders)) {
    for (const item of order.items ?? []) {
      const product = byId.get(item.productId);
      if (!product) continue; // product left the catalogue; cannot reorder it
      const existing = agg.get(item.productId);
      if (existing) {
        existing.timesBought += 1;
      } else {
        // purchasedOrders is newest-first, so first sighting is the latest.
        agg.set(item.productId, {
          product,
          shopId: order.shopId,
          shopName: order.shopName,
          timesBought: 1,
          lastQty: item.qty || 1,
          lastPricePaise: item.pricePaise,
          lastBoughtAt: order.createdAt ?? '',
        });
      }
    }
  }
  return [...agg.values()]
    .sort((a, b) => b.timesBought - a.timesBought
      || b.lastBoughtAt.localeCompare(a.lastBoughtAt))
    .slice(0, limit);
}

/** Shop ids the farmer bought from, most recent purchase first. */
export function recentPurchasedShopIds(orders: Order[]): string[] {
  const seen: string[] = [];
  for (const order of purchasedOrders(orders)) {
    if (order.shopId && !seen.includes(order.shopId)) seen.push(order.shopId);
  }
  return seen;
}

export interface RankedShop {
  shop: ShopWithDistance;
  boughtHere: boolean;
  /** Approved in the live directory (same rule as the "Order here" badge). */
  orderable: boolean;
}

/**
 * Top shops for home (#744, slice of #723): orderable shops first so the
 * top-10 is not filled with unclaimed directory shops he cannot order
 * from, then trust (bought-here, recent first), then nearest. Tiers:
 * bought+orderable, orderable nearest, bought, nearest — existing order
 * is preserved inside each tier. `shops` must already be nearest-first
 * (shopsByDistance order). `orderableIds` comes from the live directory
 * status home already fetches for badges; undefined/empty (fetch failed,
 * demo, or no approved shop yet) collapses to bought-then-nearest, so
 * unknown status never promotes or demotes anyone.
 */
export function topShops(
  shops: ShopWithDistance[], orders: Order[], limit = 10,
  orderableIds?: ReadonlySet<string>,
): RankedShop[] {
  const orderable = (id: string) => orderableIds?.has(id) ?? false;
  const recentIds = recentPurchasedShopIds(orders);
  const byId = new Map(shops.map((s) => [s.id, s]));
  const bought: RankedShop[] = recentIds
    .map((id) => byId.get(id))
    .filter((s): s is ShopWithDistance => Boolean(s))
    .map((shop) => ({ shop, boughtHere: true, orderable: orderable(shop.id) }));
  const boughtIds = new Set(bought.map((r) => r.shop.id));
  const nearest: RankedShop[] = shops
    .filter((s) => !boughtIds.has(s.id))
    .map((shop) => ({ shop, boughtHere: false, orderable: orderable(shop.id) }));
  return [
    ...bought.filter((r) => r.orderable),
    ...nearest.filter((r) => r.orderable),
    ...bought.filter((r) => !r.orderable),
    ...nearest.filter((r) => !r.orderable),
  ].slice(0, limit);
}

/** His most-bought products (frequency, then recency). */
export function mostBoughtProducts(
  orders: Order[], products: Product[], limit = 10,
): Product[] {
  return buyAgainItems(orders, products, limit).map((i) => i.product);
}

/**
 * Curated seasonal staples for farmers with no history — the bags a
 * Suryapet farmer asks for by name. Honestly labelled "Popular products"
 * in the UI; this is curation, not sales data.
 */
export const CURATED_POPULAR_IDS = [
  'gromor-bharat-urea-45',
  'gromor-bharat-dap-50',
  'gromor-bharat-npks-20-20-0-13-50',
  'jaikisaan-npk-14-35-14-50',
  'gromor-bharat-npk-10-26-26-50',
  'gromor-bharat-npk-28-28-0-50',
  'gromor-bharat-mop-50',
  'gromor-ssp-50',
  'iffco-zinc-sulphate-33-5',
  'paramfos-16-20-0-13-50',
] as const;

export function popularProducts(products: Product[], limit = 10): Product[] {
  const byId = new Map(products.map((p) => [p.id, p]));
  const curated = CURATED_POPULAR_IDS
    .map((id) => byId.get(id))
    .filter((p): p is Product => Boolean(p));
  if (curated.length >= limit) return curated.slice(0, limit);
  const chosen = new Set(curated.map((p) => p.id));
  // Fill with other branded shelf products so the rail never looks empty
  // if catalogue ids change.
  const fill = products.filter((p) => p.brand && !chosen.has(p.id));
  return [...curated, ...fill].slice(0, limit);
}

/**
 * Which offer a one-tap Buy-again reorder may add to cart (#412).
 * The farmer's last shop wins only while it is open, in stock and priced;
 * a closed / out-of-stock / unpriced row must never be added silently,
 * because checkout would reject it after the farmer thinks he reordered.
 * Same orderable rule as the product page (#404). None = product page.
 */
export interface ReorderOfferLike {
  shop: { id: string; isOpen: boolean };
  stock: { outOfStock: boolean; qty: number; pricePaise: number; companyUnknown?: boolean };
}

export function reorderOffer<T extends ReorderOfferLike>(
  offers: T[], lastShopId: string,
): T | undefined {
  const orderable = (o: T) => o.shop.isOpen && !o.stock.outOfStock
    && o.stock.qty > 0 && o.stock.pricePaise > 0 && !o.stock.companyUnknown;
  return offers.find((o) => o.shop.id === lastShopId && orderable(o))
    ?? offers.find(orderable);
}
