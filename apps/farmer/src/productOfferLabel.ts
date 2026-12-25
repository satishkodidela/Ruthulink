/**
 * One composed screen-reader label for a product-page shop offer (#681):
 * the pressable card had no label and the chosen shop was shown only
 * visually (border/tint/"Selected" badge), so a screen-reader farmer
 * could not compare offers or tell which shop Add to cart would use.
 * Parts are existing EN/TE strings composed by the caller; unknown or
 * blank parts are dropped — never guessed.
 */
export function productOfferA11yLabel(parts: {
  name: string;
  place?: string;
  priceLabel: string;
  stockLabel: string;
  openLabel: string;
  /** Company, batch and printed price from the shop's bag photo. */
  bagLabel?: string;
  selectedLabel?: string;
}): string {
  return [
    parts.name, parts.selectedLabel, parts.place,
    parts.priceLabel, parts.stockLabel, parts.openLabel, parts.bagLabel,
  ]
    .map((p) => p?.trim())
    .filter((p): p is string => Boolean(p))
    .join(', ');
}
