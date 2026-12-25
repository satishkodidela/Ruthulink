// At-MRP notice (#761): an unlisted product's price field is prefilled
// with the catalogue MRP, so a first-time owner can Save at the maximum
// price without noticing. The Stock screen shows a non-blocking notice
// only while the entered price is exactly a known MRP — saving at MRP
// stays allowed, and the notice disappears as soon as the price drops
// below it. Above MRP is already a blocking error (priceAboveMrp), so
// it gets no notice here.
import { paiseFromPriceText } from './price';

export function isPriceAtMrp(args: {
  priceText: string;
  mrpPaise: number | null | undefined;
  availabilityOnly: boolean;
}): boolean {
  const { priceText, mrpPaise, availabilityOnly } = args;
  // Urea/availability-only rows have no price editor at all (#430).
  if (availabilityOnly) return false;
  // Unknown MRP (most of the catalogue) — nothing to compare against,
  // and never invent one.
  if (mrpPaise === null || mrpPaise === undefined || !(mrpPaise > 0)) return false;
  if (priceText.trim() === '') return false;
  return paiseFromPriceText(priceText) === Math.round(mrpPaise);
}
