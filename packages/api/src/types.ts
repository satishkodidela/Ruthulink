// Types mirror docs/API_CONTRACT.md and the backend OpenAPI schema.
// packages/api/scripts/generate-client.mjs regenerates src/generated.ts from
// a running backend's /openapi.json; these hand-checked types are the fallback.
//
// Live-shape notes (verified against backend serializers/seed):
// - Product.mrpPaise is null for 55 of 57 live products (only urea + DAP have
//   a statutory MRP). Never render it as ₹0.
// - Shop authorisationExpiry / phone / openingHours may be null or empty for
//   the 272 unclaimed directory shops; approved=false means pending.
// - Order farmerPhone/driverName may be null (Google-only users have no phone).
export type Role = 'farmer' | 'shop' | 'driver' | 'admin';
export type OrderState =
  | 'requested' | 'accepted' | 'awaiting_driver' | 'awaiting_payment' | 'paid'
  | 'ready' | 'collected' | 'out_for_delivery' | 'delivered'
  | 'rejected' | 'cancelled' | 'expired' | 'disputed'
  // Failed delivery: driver taking bags back, then shop confirms them back.
  | 'returning' | 'returned';
export type Fulfilment = 'pickup' | 'delivery';
/** Farmer's preferred delivery window (#50); a preference, not a promise. */
export type DeliverySlot = 'asap' | 'morning' | 'evening';
export type ApprovalStatus = 'pending' | 'approved' | 'suspended';

export interface Village { id: string; name: string; nameTe: string; mandal: string; lat: number; lng: number; }
/** Cheapest in-stock offer from an orderable shop (#750), live list only. */
export interface ProductBestOffer {
  pricePaise: number; shopId: string; shopName: string; stockQty: number;
}
export interface Product {
  id: string; name: string; nameTe: string; brand?: string; manufacturer?: string;
  grade?: string; category: string; unit: string;
  weightKg: number; mrpPaise: number | null; subsidised: boolean; availabilityOnly: boolean;
  description: string;
  descriptionTe?: string;
  /** Null/absent = no orderable shop stocks it (never an invented price).
   *  Stripped from the saved offline catalogue: a stale price must not
   *  pose as live. */
  bestOffer?: ProductBestOffer | null;
}
export interface Shop {
  id: string; name: string; villageId: string; villageName: string;
  authorisationNo: string; authorisationExpiry: string | null; upiId: string;
  phone: string; openingHours: string; isOpen: boolean; approved: boolean;
  lat: number; lng: number; distanceKm?: number; rating?: number;
  status?: string; claimed?: boolean; mandal?: string; address?: string;
  locationPrecision?: string;
}
export interface ShopStock {
  shopId: string; productId: string; qty: number; pricePaise: number;
  outOfStock: boolean; updatedAt: string;
  /** The shop's live bag photo (#801); null when it has none, or from an
   *  older server. */
  bagPhoto?: BagPhoto | null;
  /** The shop must say which company it is before it can be ordered (#814). */
  companyUnknown?: boolean;
}
/** One batch as the shop photographed it. Company, batch and price are the
 *  shop's own words: never show them as checked by us. */
export interface BagPhoto {
  id: string; shopId: string; productId: string; company: string;
  /** null = the shop says no batch number is on the bag. */
  batchNo: string | null;
  printedPricePaise: number; takenAt: string;
  thumbUrl: string; frontUrl: string; labelUrl: string | null;
  /** 'bag' or 'pack'; only on an order's photo. */
  unit?: string;
}
export type BagPhotoState = 'live' | 'replaced' | 'held' | 'hidden';
/** The shop's own view: also photos farmers can't see, and why. */
export interface MyBagPhoto extends BagPhoto {
  state: BagPhotoState; hideReason: string | null; unclear: boolean;
}
export interface ProductShopOffer {
  shop: Shop; stock: ShopStock; distanceKm: number;
}
/** One row of a shop's public live stock (#416). */
export interface ShopStockRow {
  product: Product; stock: ShopStock;
}
export interface OrderItem {
  productId: string; productName: string; qty: number; pricePaise: number; weightKg: number;
  /** The bag photo that was live when the farmer ordered (#810). */
  bagPhoto?: BagPhoto;
  /** Shop viewer only (#773): this shop's stock on hand for the line, so a
   *  requested order shows shortfall before Accept. null/absent = unknown
   *  (no stock row, older server, or not the shop) — never invented. */
  stockQty?: number | null;
  stockOutOfStock?: boolean | null;
}
export type RefundStatus = 'due' | 'given' | 'received' | 'not_received';
export type RefuseReason = 'damaged' | 'wrong_item' | 'expired' | 'changed_mind';
export interface Order {
  id: string; farmerName: string; farmerPhone: string; shopId: string; shopName: string;
  villageId: string; villageName: string; fulfilment: Fulfilment; state: OrderState;
  deliverySlot?: DeliverySlot;
  items: OrderItem[]; itemTotalPaise: number; deliveryFeePaise: number;
  paymentMethod?: 'upi' | 'cash'; paymentDeclared?: boolean;
  // Viewer-aware serializer: farmer sees both codes, driver never receives
  // deliveryOtp, shop never receives pickupCode ('' when stripped). Code
  // entry screens must rely on the server response, not local comparison.
  pickupCode: string; deliveryOtp: string;
  driverName?: string; address?: string; createdAt: string; billPhotoUrl?: string;
  shopUpiId?: string; shopPhone?: string;
  /** Who stopped an accepted order and why (#710). */
  cancelReason?: string; cancelledBy?: 'farmer' | 'shop' | 'admin';
  /** The shop said the payment the farmer declared has not come. */
  paymentRefused?: boolean;
  /** "fee_first": the delivery fee to the driver before the trip, the bags to
   *  the shop at the door. Absent: the shop is paid before the bags leave. */
  payPlan?: 'fee_first';
  /** Farmer only, while the fee is being paid. */
  driverUpiId?: string;
  /** Fee first: when the shop said the bag money came. No code before this. */
  bagsPaidAt?: string;
  /** Why the farmer sent the bags back at the door. */
  refuseReason?: RefuseReason; refuseNote?: string;
  /** A driver handed the trip back and said the fee was sent back. */
  feeBackAt?: string;
  /** Money the shop has to give back. The app only records it. */
  refundStatus?: RefundStatus; refundPaise?: number; refundMethod?: 'upi' | 'cash';
  rejectReason?: string; disputeReason?: string; rating?: number;
  /** Driver's phone once a driver is assigned (hidden from offer browsers). */
  driverPhone?: string;
  /** ISO deadlines from the server: shop must accept / farmer must pay by. */
  shopDeadline?: string; paymentDeadline?: string; driverDeadline?: string;
  /** Shop pin and drop point (farmer's pin or village centre) for navigation.
   *  The drop point is sent only to the farmer, admin and assigned driver. */
  shopLat?: number; shopLng?: number; dropLat?: number; dropLng?: number;
  /** Shop-to-drop distance from the server (km). */
  distanceKm?: number;
  /** Driver offers: whether the trip fits the vehicle's free capacity. */
  capacityFits?: boolean;
  /** Driver offers: free capacity (kg) left on the vehicle, from the server. */
  remainingCapacityKg?: number;
  /** Handover proof (#42): delivery time for all; photo and GPS point only
   *  for the farmer, the assigned driver and admin. */
  /** Farmer's 1-5 rating of the driver (#48), shown to the farmer and admin only. */
  driverRating?: number;
  /** #48: a driver's hard-to-reach note on this order, and the latest one an
   *  earlier driver left for the same farmer and village (driver/admin only). */
  addressFlag?: string; addressFlagNote?: string;
  priorAddressFlag?: { kind: string; note: string; at?: string };
  deliveredAt?: string; handoverPhotoUrl?: string; handoverLat?: number; handoverLng?: number;
  /** Latest driver report (damage, farmer not available, bag mismatch). */
  reportKind?: string; reportNote?: string; reportAt?: string; reportPhotoUrl?: string;
  /** Server time after which the driver may return the bags to the shop. */
  returnAfter?: string;
  /** Assigned driver's latest point during an active trip (#39). */
  driverLocation?: { lat: number; lng: number; at?: string };
  /** When the driver finished the bag check at the shop. */
  loadedAt?: string;
  feeReceived?: boolean; feeMethod?: 'cash' | 'upi';
}
export interface Driver {
  id: string; name: string; phone: string; vehicleType: string; capacityKg: number;
  isOnline: boolean; approved: boolean; villageId: string;
  status?: string;
  /** Where farmers send the fee when it is paid first. */
  upiId?: string;
  vehicleNumber?: string; licenceNumber?: string; licenceExpiry?: string;
  /** Signed /files link to the licence photo (admin and the driver only). */
  licencePhotoUrl?: string;
  /** Average of real farmer ratings (#48); absent until the first rating. */
  rating?: number; ratingCount?: number;
}
/** Delivery fees for one local day (or a period total) from the server. */
export interface EarningsBucket {
  trips: number; earnedPaise: number; receivedPaise: number; pendingPaise: number;
  cashPaise: number; upiPaise: number;
}
export interface DayEarnings extends EarningsBucket { date: string }
export interface DriverEarnings { from: string; to: string; days: DayEarnings[]; totals: EarningsBucket }
/** Item sales for one local day (or a period total) from the server (#351). */
export interface SalesBucket { orders: number; salesPaise: number }
export interface DaySales extends SalesBucket { date: string }
export interface ShopSales { from: string; to: string; days: DaySales[]; totals: SalesBucket }
export const isFeeFirst = (o: Pick<Order, 'payPlan'>) => o.payPlan === 'fee_first';
/** Words for an order's state. Fee first, "Paid" would tell a shop or a
 *  driver that the bags are paid for when only the delivery fee is. */
export function orderStateKey(o: Pick<Order, 'state' | 'payPlan'>): `state_${OrderState}` | 'state_awaiting_fee' | 'state_fee_paid' {
  if (isFeeFirst(o) && o.state === 'awaiting_payment') return 'state_awaiting_fee';
  if (isFeeFirst(o) && o.state === 'paid') return 'state_fee_paid';
  return `state_${o.state}`;
}
/** The shop still has to give the farmer's money back. */
export const refundOpen = (o: Pick<Order, 'refundStatus'>) =>
  o.refundStatus === 'due' || o.refundStatus === 'not_received';
/** Paise -> grouped rupees string, paise kept (#716): rounding showed
 *  urea's ₹266.50 MRP to the farmer as ₹267, above the MRP. Whole rupees
 *  stay short ("1,350"); a paise remainder renders two decimals
 *  ("266.50"). Null/NaN (unknown MRP etc.) renders 0; callers that must
 *  distinguish "unknown" check for null before calling. */
export const rupees = (paise: number | null | undefined): string => {
  const total = Number.isFinite(paise) ? Math.round(paise as number) : 0;
  const abs = Math.abs(total);
  const whole = Math.floor(abs / 100).toLocaleString('en-IN');
  const rem = abs % 100;
  const sign = total < 0 ? '-' : '';
  return rem ? `${sign}${whole}.${String(rem).padStart(2, '0')}` : `${sign}${whole}`;
};
export const orderWeightKg = (o: Pick<Order, 'items'>) =>
  (o.items ?? []).reduce((s, i) => s + (Number.isFinite(i.weightKg) ? i.weightKg : 0) * (i.qty || 0), 0);
export const orderBags = (o: Pick<Order, 'items'>) =>
  (o.items ?? []).reduce((s, i) => s + (i.qty || 0), 0);
