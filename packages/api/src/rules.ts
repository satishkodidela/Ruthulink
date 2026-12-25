import type { Fulfilment, OrderState, Product } from './types';

// Shared business rules — backend enforces the same rules server-side.
export const ORDER_TRANSITIONS: Record<OrderState, OrderState[]> = {
  requested: ['accepted', 'rejected', 'cancelled', 'expired'],
  accepted: ['awaiting_driver', 'awaiting_payment', 'cancelled', 'expired'],
  awaiting_driver: ['awaiting_payment', 'accepted', 'cancelled', 'expired'],
  awaiting_payment: ['paid', 'cancelled', 'expired', 'disputed'],
  // The shop can call an order off until the bags leave it (#710).
  paid: ['ready', 'cancelled', 'disputed'],
  ready: ['collected', 'out_for_delivery', 'cancelled', 'disputed'],
  collected: ['disputed'],
  out_for_delivery: ['delivered', 'returning', 'disputed'],
  delivered: ['disputed'],
  returning: ['returned', 'disputed'],
  returned: ['disputed'],
  // An admin decides where a complaint goes next, so it is not listed here.
  rejected: [], cancelled: ['disputed'], expired: ['disputed'], disputed: [],
};
/** Unknown/future server states must not crash the app. */
export const canTransition = (from: OrderState, to: OrderState) =>
  (ORDER_TRANSITIONS[from] ?? []).includes(to);

/** Delivery fee: base ₹100 + ₹20/km, rounded to ₹10. Shown before ordering, paid to driver. */
export function deliveryFeePaise(distanceKm: number): number {
  const km = Number.isFinite(distanceKm) ? Math.max(0, distanceKm) : 0;
  const rupeesFee = Math.round((100 + 20 * km) / 10) * 10;
  return rupeesFee * 100;
}
export function fulfilmentAllowed(product: Product, fulfilment: Fulfilment): { ok: boolean; reason?: 'urea' | 'subsidised' } {
  if (product.availabilityOnly) return { ok: false, reason: 'urea' };
  if (product.subsidised && fulfilment === 'delivery') return { ok: false, reason: 'subsidised' };
  return { ok: true };
}
/** Null MRP (55/57 live products) means "printed bag MRP" — any positive
 *  price passes locally; the backend enforces the same rule. */
export const priceWithinMrp = (pricePaise: number, product: Product) =>
  Number.isFinite(pricePaise) && pricePaise > 0
  && (product.mrpPaise === null || pricePaise <= product.mrpPaise);
/** Pending/unclaimed shops have no expiry yet: not orderable, never crash. */
export const shopVisible = (
  authorisationExpiry: string | null | undefined,
  approved: boolean,
  today = new Date(),
) => {
  if (!approved || !authorisationExpiry) return false;
  const expiry = new Date(`${authorisationExpiry.slice(0, 10)}T23:59:59`);
  return Number.isFinite(expiry.getTime()) && expiry >= today;
};
export const vehicleFits = (capacityKg: number, orderWeightKg: number) =>
  Number.isFinite(capacityKg) && Number.isFinite(orderWeightKg) && capacityKg >= orderWeightKg;
/** Normalise pasted numbers: +91 / 91 / 0 prefixes and spaces are stripped. */
export function normaliseIndianPhone(p: string): string {
  let d = (p ?? '').replace(/[^0-9]/g, '');
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  else if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  return d;
}
export const isValidIndianPhone = (p: string) => /^[6-9]\d{9}$/.test(normaliseIndianPhone(p));

/** After this many days a bag photo may show a batch that is sold out (#803). */
export const BAG_PHOTO_OLD_DAYS = 14;
/** An unreadable date counts as old: better one call too many than a stale bag. */
export const bagPhotoIsOld = (takenAt: string, now = Date.now()) =>
  !(now - new Date(takenAt).getTime() <= BAG_PHOTO_OLD_DAYS * 86_400_000);
