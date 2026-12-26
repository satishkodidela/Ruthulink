export type StockFilter = 'all' | 'inStock' | 'lowStock' | 'outOfStock' | 'notListed';

/**
 * Same low threshold StockBar already colour-codes coral (qty <= 5) in
 * @rythulink/ui, so the filter and the bar agree on what "low" means.
 */
export const LOW_STOCK_MAX = 5;

export interface StockFilterRow {
  qty: number;
  listed: boolean;
  outOfStock: boolean;
  /** Urea: availability-only, never stocked or sold here (#430). */
  availabilityOnly?: boolean;
}

export const matchesStockFilter = (r: StockFilterRow, f: StockFilter): boolean => {
  // Availability-only rows are not stock: All only, never counted as
  // in/low/out/not-listed (#430).
  if (r.availabilityOnly) return f === 'all';
  // Listed required, like low/out below (#540): an unlisted row with a
  // draft quantity is not orderable until saved, so it belongs only to
  // All + Not listed — never double-counted as In stock too.
  if (f === 'inStock') return r.listed && r.qty > 0 && !r.outOfStock;
  // Running low but still sellable; qty 0 belongs to Out of stock only.
  if (f === 'lowStock') return r.listed && !r.outOfStock && r.qty > 0 && r.qty <= LOW_STOCK_MAX;
  if (f === 'outOfStock') return r.listed && (r.qty === 0 || r.outOfStock);
  if (f === 'notListed') return !r.listed;
  return true;
};

/**
 * Collapsed-row summary kind (#540): an unlisted row reads Not listed
 * even with a draft quantity typed in — "bags in stock" is only true
 * once the row is saved and farmers can order it.
 */
export type StockSummaryKind = 'notListed' | 'inStock' | 'outOfStock';

export const stockSummaryKind = (r: StockFilterRow): StockSummaryKind => {
  if (!r.listed) return 'notListed';
  return r.qty > 0 && !r.outOfStock ? 'inStock' : 'outOfStock';
};

/**
 * Saving qty 0 forces out_of_stock=true on the server even if the owner
 * never touched the toggle, so restocking (qty 0 -> >0) must clear the
 * flag or the shop stays unorderable while the owner thinks they
 * restocked. A deliberate mark-out at qty > 0 is left untouched.
 */
export const qtyPatch = (
  row: { qty: number; outOfStock: boolean },
  qty: number,
): { qty: number; outOfStock: boolean } => ({
  qty,
  outOfStock: row.qty === 0 && qty > 0 ? false : row.outOfStock,
});

export interface StockDraft {
  qty: number;
  priceText: string;
  outOfStock: boolean;
}

/**
 * After a successful save, the row's `initial` snapshot must be what was
 * actually PUT (captured at save tap), not the row's current draft: the
 * owner can keep editing while the request is in flight, and rebuilding
 * `initial` from the live draft would mark those unsent edits saved
 * (#547). Current draft fields are preserved, so mid-save edits stay
 * dirty and Save offers them again. Only an untouched draft is
 * normalised for the qty-0 forcing (saving qty 0 stores
 * out_of_stock=true server-side), matching the previous behaviour.
 */
export const markSaved = <T extends StockDraft & { listed: boolean; initial: StockDraft }>(
  row: T,
  sent: StockDraft,
): T => {
  const sentOutOfStock = sent.outOfStock || sent.qty === 0;
  const untouched = row.qty === sent.qty
    && row.priceText === sent.priceText
    && row.outOfStock === sent.outOfStock;
  return {
    ...row,
    listed: true,
    outOfStock: untouched ? sentOutOfStock : row.outOfStock,
    initial: { qty: sent.qty, priceText: sent.priceText, outOfStock: sentOutOfStock },
  };
};

type EditableRow = StockDraft & { initial: StockDraft };

/**
 * Put unsaved edits on top of a fresh server row (#838), field by field.
 * Only what the owner really changed is kept: a price edit must not carry
 * the old stock number along. An edited number keeps the number it started
 * from, so the server can tell that an order has moved the stock since.
 */
export const keepDraft = <T extends EditableRow>(fresh: T, draft: EditableRow): T => {
  const qtyEdited = draft.qty !== draft.initial.qty;
  return {
    ...fresh,
    qty: qtyEdited ? draft.qty : fresh.qty,
    priceText: draft.priceText !== draft.initial.priceText ? draft.priceText : fresh.priceText,
    outOfStock: draft.outOfStock !== draft.initial.outOfStock ? draft.outOfStock : fresh.outOfStock,
    initial: qtyEdited ? { ...fresh.initial, qty: draft.initial.qty } : fresh.initial,
  };
};

/** The server refused the number: forget it, keep a price edit (#838). */
export const dropQtyDraft = <T extends EditableRow>(row: T): T => ({
  ...row, qty: row.initial.qty, outOfStock: row.initial.outOfStock,
});
