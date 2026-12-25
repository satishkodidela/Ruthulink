// #788: the cart is one-shop-only, so "Add more" must return to that
// shop's stock list — not Home, where the farmer has to find the shop
// again and risks a cart-switch that clears this cart. Unknown shop
// (stale/partial state) falls back to All products, never /shop/null.
export function cartAddMoreTarget(cartShopId: string | null | undefined): string {
  const id = cartShopId?.trim();
  return id ? `/shop/${id}` : '/products';
}

/** Label key + shop param: name the destination when the shop is known. */
export function cartAddMoreLabel(
  cartShopName: string | null | undefined,
): { key: 'addMoreFromShop'; shop: string } | { key: 'addMore' } {
  const shop = cartShopName?.trim();
  return shop ? { key: 'addMoreFromShop', shop } : { key: 'addMore' };
}
