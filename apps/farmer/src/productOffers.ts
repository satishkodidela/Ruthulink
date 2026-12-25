/**
 * Which shop offer the product page may choose for Add to cart (#404).
 * A closed shop (isOpen false) stays visible with its Closed badge and
 * call button, but checkout rejects closed shops, so it must never be
 * auto-chosen or selected into enabling Add — same for out-of-stock.
 */
export interface OfferLike {
  shop: { id: string; isOpen: boolean };
  stock: { outOfStock: boolean; qty: number; pricePaise: number; companyUnknown?: boolean };
}

export function offerOrderable(offer: OfferLike): boolean {
  return offer.shop.isOpen && !offer.stock.outOfStock
    && offer.stock.qty > 0 && offer.stock.pricePaise > 0
    && !offer.stock.companyUnknown; // the server refuses it too (#814)
}

/** Offers exist but none can take the order (#782): every listed shop is
 * closed, out of stock, or has no price. Distinct from "no offers at
 * all" — the page must say so instead of "Choose a shop" over a
 * permanently disabled Add button. */
export function noOrderableOffer(offers: OfferLike[]): boolean {
  return offers.length > 0 && !offers.some(offerOrderable);
}

export function chooseOffer<T extends OfferLike>(
  offers: T[], selectedShopId: string | null,
): T | undefined {
  const selected = offers.find((o) => o.shop.id === selectedShopId);
  if (selected && offerOrderable(selected)) return selected;
  return offers.find(offerOrderable);
}
