// Typed API client + offline action queue.
//
// Live mode is the default (ruthulink.17211a04a5.workers.dev). Demo mode is opt-in
// via EXPO_PUBLIC_DEMO_MODE=1 only — a failed live request must surface as an
// error+retry in the UI, never silently swap in demo products/prices/orders.
//
// Render free tier cold-starts in ~30-60s, so requests get a generous
// timeout (default 75s) instead of hanging forever on a spinner; callers
// show skeletons meanwhile and an error+retry when this fires.
import type {
  BagPhoto, BagPhotoState, Driver, DriverEarnings, EarningsBucket, MyBagPhoto, Order, OrderState, Product, ProductShopOffer, SalesBucket, Shop, ShopSales, ShopStock, ShopStockRow,
} from './types';

declare const process: { env?: Record<string, string | undefined> } | undefined;
export const API_BASE =
  (typeof process !== 'undefined' && process.env?.EXPO_PUBLIC_API_URL) || 'https://ruthulink.17211a04a5.workers.dev/api/v1';
export const DEMO_MODE =
  typeof process !== 'undefined' && process.env?.EXPO_PUBLIC_DEMO_MODE === '1';

let token: string | null = null;
export const setToken = (t: string | null) => { token = t; };
export const getToken = () => token;

/**
 * Session-expiry hook (issue #25). JWTs last 7 days; when a request that
 * carried a bearer token gets 401 (expired / account deleted / secret
 * rotated), the token is cleared and this hook fires ONCE per token so the
 * app can log the session out, toast "please sign in again" and route to
 * sign-in — instead of every screen erroring while half logged in.
 * Credential endpoints (/auth/*) never fire it: a wrong password is also
 * 401 and must stay a login-form error. Requests without a token (guest
 * browsing hitting a private endpoint) never fire it either.
 */
let onUnauthorized: (() => void) | null = null;
let unauthorizedFiredForToken: string | null = null;
export function registerOnUnauthorized(fn: (() => void) | null) {
  onUnauthorized = fn;
}
const isAuthPath = (path: string) => (path.split('?')[0] ?? path).startsWith('/auth/');

export class ApiError extends Error { constructor(public status: number, msg: string) { super(msg); } }
/** Network unreachable / timed out (as opposed to the server saying no). */
export class NetworkError extends Error {
  constructor(public timedOut: boolean) {
    super(timedOut ? 'Request timed out' : 'Network unavailable');
  }
}
export const isNetworkError = (e: unknown): e is NetworkError => e instanceof NetworkError;

export const DEFAULT_TIMEOUT_MS = 75_000;

function detailMessage(body: unknown, fallback: string): string {
  const detail = (body as { detail?: unknown } | null)?.detail;
  if (typeof detail === 'string' && detail) return detail;
  // FastAPI 422 validation errors: detail is an array of {msg, loc, ...}.
  if (Array.isArray(detail)) {
    const msgs = detail
      .map((d) => (d as { msg?: unknown })?.msg)
      .filter((m): m is string => typeof m === 'string' && m.length > 0);
    if (msgs.length) return msgs.join('; ');
  }
  return fallback;
}

export async function api<T>(
  path: string,
  init: RequestInit & { timeoutMs?: number } = {},
): Promise<T> {
  const { timeoutMs = DEFAULT_TIMEOUT_MS, signal: callerSignal, ...rest } = init;
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  let timedOut = false;
  const timer = controller
    ? setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs)
    : null;
  if (callerSignal && controller) {
    if (callerSignal.aborted) controller.abort();
    else callerSignal.addEventListener?.('abort', () => controller.abort(), { once: true });
  }
  // Capture the token this request actually carries: a 401 for a token
  // that has since been replaced (user already signed in again) must not
  // log out the new session.
  const requestToken = token;
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      ...rest,
      ...(controller ? { signal: controller.signal } : {}),
      headers: {
        'Content-Type': 'application/json',
        ...(requestToken ? { Authorization: `Bearer ${requestToken}` } : {}),
        ...(rest.headers ?? {}),
      },
    });
  } catch (e) {
    if (callerSignal?.aborted && !timedOut) throw e;
    throw new NetworkError(timedOut);
  } finally {
    if (timer) clearTimeout(timer);
  }
  const text = await res.text().catch(() => '');
  let body: unknown = null;
  if (text) { try { body = JSON.parse(text); } catch { body = null; } }
  if (!res.ok) {
    if (res.status === 401 && requestToken && token === requestToken
      && unauthorizedFiredForToken !== requestToken && !isAuthPath(path)) {
      unauthorizedFiredForToken = requestToken;
      token = null; // dead token: stop sending it even if no hook is registered
      try { onUnauthorized?.(); } catch { /* hook must never mask the 401 */ }
    }
    throw new ApiError(res.status, detailMessage(body, res.statusText || `HTTP ${res.status}`));
  }
  return body as T; // 204/empty body -> null, never a JSON parse crash
}

// --- Offline queue: mutations made offline are persisted and retried. ---
export interface QueuedAction { id: string; path: string; method: string; body?: unknown; queuedAt: number; }
const KEY = 'rythulink.queue';
const MAX_QUEUE = 50;
let memoryQueue: QueuedAction[] = [];
/** Native persistence hook, registered by persist.ts (expo-secure-store). */
let queuePersister: ((q: QueuedAction[]) => void) | null = null;
export function registerQueuePersister(fn: ((q: QueuedAction[]) => void) | null) {
  queuePersister = fn;
}
export function hydrateQueue(q: unknown) {
  if (Array.isArray(q)) {
    memoryQueue = q.filter(
      (a): a is QueuedAction => !!a && typeof a === 'object'
        && typeof (a as QueuedAction).path === 'string'
        && typeof (a as QueuedAction).method === 'string',
    ).slice(-MAX_QUEUE);
  }
}
function load(): QueuedAction[] {
  try {
    const raw = (globalThis as { localStorage?: Storage }).localStorage?.getItem(KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed as QueuedAction[];
    }
  } catch { /* native: memory + secure-store persister */ }
  return memoryQueue;
}
function save(q: QueuedAction[]) {
  memoryQueue = q.slice(-MAX_QUEUE);
  try { (globalThis as { localStorage?: Storage }).localStorage?.setItem(KEY, JSON.stringify(memoryQueue)); } catch { /* ignore */ }
  try { queuePersister?.(memoryQueue); } catch { /* ignore */ }
}
let queueSeq = 0;
export const queueAction = (a: Omit<QueuedAction, 'id' | 'queuedAt'>) => {
  const q = load();
  // De-dupe identical pending actions (double-tap / retry storms).
  const fingerprint = `${a.method} ${a.path} ${JSON.stringify(a.body ?? null)}`;
  if (q.some((x) => `${x.method} ${x.path} ${JSON.stringify(x.body ?? null)}` === fingerprint)) {
    return q.length;
  }
  queueSeq += 1;
  q.push({ ...a, id: `${Date.now()}-${queueSeq}`, queuedAt: Date.now() });
  save(q);
  return q.length;
};
export const queuedCount = () => load().length;
/** A queued action the server refused when it was replayed. */
export interface RejectedAction { action: QueuedAction; status: number; message: string; }
type RejectionListener = (rejected: RejectedAction) => void;
const rejectionListeners = new Set<RejectionListener>();
/**
 * Hear about queued actions the server refused on replay (e.g. an offline
 * handover with a wrong OTP, or a trip another driver took meanwhile).
 * Returns an unsubscribe function.
 */
export function onQueuedActionRejected(fn: RejectionListener): () => void {
  rejectionListeners.add(fn);
  return () => { rejectionListeners.delete(fn); };
}
/** Whether an action for this path is still waiting to sync. */
export const isQueued = (path: string) => load().some((a) => a.path === path);
/**
 * Retry queued actions. Server rejections (4xx other than 408/429) are
 * removed, not retried forever — a poison entry (e.g. an order the backend
 * refused) must not block the queue on every launch — but listeners are
 * told, so the app can warn the user instead of losing the action silently.
 * Exception: 401 means the session expired, not that the action is invalid.
 * Keep this action and everything after it queued and stop replaying, so
 * they sync after the user signs in again (issue #25 review finding: an
 * offline handover confirmation must not be silently lost to an expired
 * token). The onUnauthorized hook has already fired for the sign-in route.
 * Transient failures (network, 408/429, 5xx) stop the replay the same way
 * (#229): queued actions are often dependent steps (accept -> ready,
 * loaded -> deliver), so sending a later step after an earlier one failed
 * transiently gets it refused with a state 409 and dropped as poison,
 * even though the earlier step succeeds on the next flush.
 */
let flushing: Promise<number> | null = null;
export function flushQueue(): Promise<number> {
  // One replay at a time: launch, the 20s timer and "back online" can overlap.
  if (!flushing) flushing = doFlush().finally(() => { flushing = null; });
  return flushing;
}
async function doFlush(): Promise<number> {
  const q = load(); const remaining: QueuedAction[] = []; const rejected: RejectedAction[] = [];
  for (let i = 0; i < q.length; i += 1) {
    const a = q[i]!;
    try {
      await api(a.path, { method: a.method, body: a.body ? JSON.stringify(a.body) : undefined });
    } catch (e) {
      if (e instanceof ApiError && e.status >= 400 && e.status < 500
        && e.status !== 401 && e.status !== 408 && e.status !== 429) {
        // Genuine refusal: drop it (listeners told) and keep replaying —
        // later actions may still be valid on their own.
        rejected.push({ action: a, status: e.status, message: e.message });
      } else {
        // 401 or transient: stop here, preserving order for the next flush.
        remaining.push(...q.slice(i));
        break;
      }
    }
  }
  save(remaining);
  for (const r of rejected) {
    for (const fn of rejectionListeners) { try { fn(r); } catch { /* listener bug */ } }
  }
  return q.length - remaining.length;
}
/** POST that queues instead of failing when the network is down. */
export async function apiOrQueue<T>(path: string, body?: unknown): Promise<{ queued: boolean; data?: T }> {
  try {
    return { queued: false, data: await api<T>(path, { method: 'POST', body: body ? JSON.stringify(body) : undefined }) };
  } catch (e) {
    if (e instanceof ApiError) throw e; // server said no — surface it
    queueAction({ path, method: 'POST', body });
    return { queued: true };
  }
}

/** Absolute URL for a server path like "/api/v1/uploads/..". */
export function serverUrl(path: string): string {
  if (/^https?:\/\//.test(path)) return path;
  const origin = /^(https?:\/\/[^/]+)/.exec(API_BASE)?.[1] ?? '';
  return `${origin}${path}`;
}

/** Picker-reported types the API's allow-list spells differently (#31). */
const MIME_ALIASES: Record<string, string> = {
  'image/heif': 'image/heic', 'image/heic-sequence': 'image/heic', 'image/heif-sequence': 'image/heic',
  'image/jpg': 'image/jpeg', 'image/pjpeg': 'image/jpeg',
};

/**
 * Media type for an upload. Trusts the picker's type (normalised to the
 * API's spelling), else infers from the file name. iPhone photos are often
 * HEIC; defaulting them to JPEG made the server store a mismatched file
 * (issue #15). Shared by the shop and driver apps (#62).
 */
export function inferMimeType(name: string, reported?: string | null): string {
  const r = (reported ?? '').trim().toLowerCase();
  if (r) return MIME_ALIASES[r] ?? r;
  if (/\.hei[cf]$/i.test(name)) return 'image/heic';
  if (/\.png$/i.test(name)) return 'image/png';
  if (/\.webp$/i.test(name)) return 'image/webp';
  if (/\.pdf$/i.test(name)) return 'application/pdf';
  return 'image/jpeg';
}

/**
 * Upload a local file (photo uri) to the backend's private storage:
 * POST /uploads, then PUT the bytes to the signed upload URL. Returns the
 * stored file URL to send with a form, or null if any step failed.
 */
export async function uploadFile(file: { uri: string; name: string; mimeType: string }): Promise<string | null> {
  return (await uploadFileWithId(file))?.url ?? null;
}

/** uploadFile for callers that name the upload instead of its URL (#803). */
export async function uploadFileWithId(
  file: { uri: string; name: string; mimeType: string },
): Promise<{ id: string; url: string } | null> {
  try {
    const created = await api<{ id: string; upload_url: string; file_url: string }>('/uploads', {
      method: 'POST',
      body: JSON.stringify({ filename: file.name.slice(0, 200), content_type: file.mimeType }),
    });
    const blob = await (await fetch(file.uri)).blob();
    const res = await fetch(serverUrl(created.upload_url), {
      method: 'PUT', body: blob, headers: { 'Content-Type': file.mimeType },
    });
    if (!res.ok) return null;
    return { id: created.id, url: created.file_url };
  } catch {
    return null;
  }
}

export interface VillageOption { id: string; name: string; nameTe: string; mandal: string; lat: number; lng: number; }
export async function fetchVillages(): Promise<VillageOption[]> {
  const rows = await api<unknown>('/villages?limit=1000');
  if (!Array.isArray(rows)) return [];
  return rows.map((raw) => {
    const r = asRow(raw);
    return {
      id: str(r.id), name: str(r.name), nameTe: str(r.nameTe ?? r.name_te) || str(r.name),
      mandal: str(r.mandal), lat: num(r.lat), lng: num(r.lng),
    };
  }).filter((v) => v.id && v.name);
}

// --- Live-shape normalisers -------------------------------------------------
// Backend rows use camelCase aliases but nullable fields stay null. Every
// normaliser tolerates null/missing/wrong-typed fields instead of crashing
// a screen or rendering "undefined"/₹0.
type Row = Record<string, unknown>;
const asRow = (v: unknown): Row => (v && typeof v === 'object' ? v as Row : {});
const str = (v: unknown, fallback = ''): string =>
  (typeof v === 'string' ? v : v === null || v === undefined ? fallback : String(v));
const num = (v: unknown, fallback = 0): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};
const numOrNull = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

export function normaliseProduct(raw: unknown): Product | null {
  const r = asRow(raw);
  const id = str(r.id);
  const name = str(r.name);
  if (!id || !name) return null;
  const mrpPaise = numOrNull(r.mrpPaise ?? r.mrp_paise);
  const availabilityOnly = Boolean(r.availabilityOnly ?? r.availability_only);
  // #750 best live offer: only a complete, sane offer survives — positive
  // price, named shop, stock on hand, never above MRP, never for urea
  // (availability-only). Anything else is null, not a guessed price.
  const bestPrice = numOrNull(r.bestPricePaise ?? r.best_price_paise);
  const bestShopId = str(r.bestPriceShopId ?? r.best_price_shop_id);
  const bestStockQty = Math.floor(num(r.bestPriceStockQty ?? r.best_price_stock_qty));
  const bestOffer = !availabilityOnly && bestPrice !== null && bestPrice > 0
    && bestShopId && bestStockQty > 0
    && (mrpPaise === null || bestPrice <= mrpPaise)
    ? {
      pricePaise: Math.round(bestPrice), shopId: bestShopId,
      shopName: str(r.bestPriceShopName ?? r.best_price_shop_name),
      stockQty: bestStockQty,
    }
    : null;
  return {
    id,
    name,
    nameTe: str(r.nameTe ?? r.name_te) || name,
    brand: str(r.brand), manufacturer: str(r.manufacturer), grade: str(r.grade),
    category: str(r.category) || 'fertiliser',
    unit: str(r.unit) || 'bag',
    weightKg: Math.max(0, num(r.weightKg ?? r.weight_kg)),
    mrpPaise,
    subsidised: Boolean(r.subsidised),
    availabilityOnly,
    description: str(r.description),
    bestOffer,
  };
}

export function normaliseShop(raw: unknown): Shop | null {
  const r = asRow(raw);
  const id = str(r.id);
  if (!id) return null;
  const rating = numOrNull(r.rating);
  return {
    id,
    name: str(r.name) || 'Shop',
    villageId: str(r.villageId ?? r.village_id),
    villageName: str(r.villageName ?? r.village_name ?? r.mandal),
    authorisationNo: str(r.authorisationNo ?? r.authorisation_no),
    authorisationExpiry: str(r.authorisationExpiry ?? r.authorisation_expiry) || '',
    upiId: str(r.upiId ?? r.upi_id),
    phone: str(r.phone),
    openingHours: str(r.openingHours ?? r.opening_hours),
    isOpen: Boolean(r.isOpen ?? r.is_open),
    approved: Boolean(r.approved) || r.status === 'approved',
    lat: num(r.lat), lng: num(r.lng),
    ...(numOrNull(r.distanceKm ?? r.distance_km) !== null
      ? { distanceKm: num(r.distanceKm ?? r.distance_km) } : {}),
    ...(rating !== null && rating > 0 ? { rating } : {}),
    status: str(r.status) || undefined,
    claimed: Boolean(r.claimed),
    mandal: str(r.mandal) || undefined,
    address: str(r.address) || undefined,
    locationPrecision: str(r.locationPrecision ?? r.location_precision) || undefined,
  };
}

export function normaliseStock(raw: unknown): ShopStock {
  const r = asRow(raw);
  return {
    shopId: str(r.shopId ?? r.shop_id),
    productId: str(r.productId ?? r.product_id),
    qty: Math.max(0, Math.floor(num(r.qty))),
    pricePaise: Math.max(0, Math.round(num(r.pricePaise ?? r.price_paise))),
    outOfStock: Boolean(r.outOfStock ?? r.out_of_stock),
    updatedAt: str(r.updatedAt ?? r.updated_at ?? r.stock_updated_at),
    bagPhoto: normaliseBagPhoto(r.bagPhoto),
    companyUnknown: r.companyUnknown === true,
  };
}

/** null unless everything a farmer compares is there: a photo without its
 *  company or price would say less than no photo. */
export function normaliseBagPhoto(raw: unknown): BagPhoto | null {
  const r = asRow(raw);
  const id = str(r.id);
  const company = str(r.company);
  const frontUrl = str(r.frontUrl);
  const printedPricePaise = Math.round(num(r.printedPricePaise));
  if (!id || !company || !frontUrl || printedPricePaise <= 0) return null;
  const labelUrl = str(r.labelUrl);
  return {
    id, company, printedPricePaise,
    shopId: str(r.shopId), productId: str(r.productId),
    batchNo: str(r.batchNo) || null, takenAt: str(r.takenAt),
    frontUrl: serverUrl(frontUrl), thumbUrl: serverUrl(str(r.thumbUrl) || frontUrl),
    labelUrl: labelUrl ? serverUrl(labelUrl) : null,
    ...(str(r.unit) ? { unit: str(r.unit) } : {}),
  };
}

const BAG_PHOTO_STATES: BagPhotoState[] = ['live', 'replaced', 'held', 'hidden'];
export function normaliseMyBagPhoto(raw: unknown): MyBagPhoto | null {
  const photo = normaliseBagPhoto(raw);
  if (!photo) return null;
  const r = asRow(raw);
  // An unknown state is one this app can't explain: say it is being checked
  // rather than claim that farmers see it.
  const state = BAG_PHOTO_STATES.find((x) => x === r.state) ?? 'held';
  return { ...photo, state, hideReason: str(r.hideReason) || null, unclear: Boolean(r.unclear) };
}

const ORDER_STATES: OrderState[] = [
  'requested', 'accepted', 'awaiting_driver', 'awaiting_payment', 'paid',
  'ready', 'collected', 'out_for_delivery', 'delivered',
  'rejected', 'cancelled', 'expired', 'disputed', 'returning', 'returned',
];

/** Cancel and refund fields (#710). Left out when the server sent none, so a
 *  local patch on an older server is not wiped. */
function cancelAndRefundOf(r: Row): Partial<Order> {
  const status = str(r.refund_status);
  const method = str(r.refund_method);
  const by = str(r.cancelled_by);
  return {
    cancelReason: str(r.cancel_reason) || undefined,
    ...(by === 'farmer' || by === 'shop' || by === 'admin' ? { cancelledBy: by } : {}),
    paymentRefused: Boolean(r.payment_refused),
    ...(status === 'due' || status === 'given' || status === 'received' || status === 'not_received'
      ? { refundStatus: status, refundPaise: Math.max(0, Math.round(num(r.refund_paise))) } : {}),
    ...(method === 'upi' || method === 'cash' ? { refundMethod: method } : {}),
  };
}

const REFUSE_REASONS = ['damaged', 'wrong_item', 'expired', 'changed_mind'];

/** Fee first, bags at the door. Always set, so a cleared value clears. */
function feeFirstOf(r: Row): Partial<Order> {
  if (r.pay_plan !== 'fee_first') return {};
  const reason = str(r.refuse_reason);
  return {
    payPlan: 'fee_first',
    driverUpiId: str(r.driver_upi_id) || undefined,
    bagsPaidAt: str(r.bags_paid_at) || undefined,
    refuseReason: REFUSE_REASONS.includes(reason) ? reason as Order['refuseReason'] : undefined,
    refuseNote: str(r.refuse_note) || undefined,
    feeBackAt: str(r.fee_back_at) || undefined,
  };
}

export function normaliseOrder(raw: unknown): Order | null {
  const r = asRow(raw);
  const id = str(r.id);
  if (!id) return null;
  const itemsRaw = Array.isArray(r.items) ? r.items : [];
  const payment = str(r.paymentMethod ?? r.payment_method);
  const feeMethod = str(r.feeMethod ?? r.fee_method);
  return {
    id,
    farmerName: str(r.farmerName ?? r.farmer_name),
    farmerPhone: str(r.farmerPhone ?? r.farmer_phone), // null for Google users
    shopId: str(r.shopId ?? r.shop_id),
    shopName: str(r.shopName ?? r.shop_name),
    villageId: str(r.villageId ?? r.village_id),
    villageName: str(r.villageName ?? r.village_name),
    fulfilment: r.fulfilment === 'delivery' ? 'delivery' : 'pickup',
    ...(['asap', 'morning', 'evening'].includes(str(r.deliverySlot ?? r.delivery_slot))
      ? { deliverySlot: str(r.deliverySlot ?? r.delivery_slot) as Order['deliverySlot'] } : {}),
    state: ORDER_STATES.includes(r.state as OrderState) ? r.state as OrderState : 'requested',
    items: itemsRaw.map((it) => {
      const i = asRow(it);
      const bagPhoto = normaliseBagPhoto(i.bagPhoto);
      return {
        productId: str(i.productId ?? i.product_id),
        productName: str(i.productName ?? i.product_name),
        qty: Math.max(0, Math.floor(num(i.qty))),
        pricePaise: Math.max(0, Math.round(num(i.pricePaise ?? i.price_paise))),
        weightKg: Math.max(0, num(i.weightKg ?? i.weight_kg)),
        ...(bagPhoto ? { bagPhoto } : {}),
        // #773 shop-only stock on hand; null stays null (unknown).
        stockQty: numOrNull(i.stockQty ?? i.stock_qty) === null
          ? null : Math.max(0, Math.floor(num(i.stockQty ?? i.stock_qty))),
        stockOutOfStock: typeof (i.stockOutOfStock ?? i.stock_out_of_stock) === 'boolean'
          ? Boolean(i.stockOutOfStock ?? i.stock_out_of_stock) : null,
      };
    }).filter((i) => i.productId || i.productName),
    itemTotalPaise: Math.max(0, Math.round(num(r.itemTotalPaise ?? r.item_total_paise))),
    deliveryFeePaise: Math.max(0, Math.round(num(r.deliveryFeePaise ?? r.delivery_fee_paise))),
    ...(payment === 'upi' || payment === 'cash' ? { paymentMethod: payment } : {}),
    paymentDeclared: Boolean(r.payment_declared ?? r.paymentDeclared),
    pickupCode: str(r.pickupCode ?? r.pickup_code),
    deliveryOtp: str(r.deliveryOtp ?? r.delivery_otp),
    driverName: str(r.driverName ?? r.driver_name) || undefined,
    address: str(r.address) || undefined,
    createdAt: str(r.createdAt ?? r.created_at),
    billPhotoUrl: str(r.billPhotoUrl ?? r.bill_photo_url) || undefined,
    shopUpiId: str(r.shop_upi_id ?? r.shopUpiId) || undefined,
    shopPhone: str(r.shop_phone ?? r.shopPhone) || undefined,
    ...cancelAndRefundOf(r),
    ...feeFirstOf(r),
    rejectReason: str(r.reject_reason ?? r.rejectReason) || undefined,
    disputeReason: str(r.dispute_reason ?? r.disputeReason) || undefined,
    ...(numOrNull(r.rating) !== null ? { rating: num(r.rating) } : {}),
    driverPhone: str(r.driverPhone ?? r.driver_phone) || undefined,
    shopDeadline: str(r.shopDeadline ?? r.shop_deadline) || undefined,
    paymentDeadline: str(r.paymentDeadline ?? r.payment_deadline) || undefined,
    driverDeadline: str(r.driverDeadline ?? r.driver_deadline) || undefined,
    ...optNum('shopLat', r.shopLat ?? r.shop_lat),
    ...optNum('shopLng', r.shopLng ?? r.shop_lng),
    ...optNum('dropLat', r.dropLat ?? r.drop_lat),
    ...optNum('dropLng', r.dropLng ?? r.drop_lng),
    ...optNum('distanceKm', r.distanceKm ?? r.distance_km),
    ...(typeof (r.capacityFits ?? r.capacity_fits) === 'boolean'
      ? { capacityFits: Boolean(r.capacityFits ?? r.capacity_fits) } : {}),
    ...optNum('remainingCapacityKg', r.remainingCapacityKg ?? r.remaining_capacity_kg),
    ...optNum('driverRating', r.driverRating ?? r.driver_rating),
    addressFlag: str(r.addressFlag ?? r.address_flag) || undefined,
    addressFlagNote: str(r.addressFlagNote ?? r.address_flag_note) || undefined,
    ...priorAddressFlagOf(r.priorAddressFlag ?? r.prior_address_flag),
    deliveredAt: str(r.deliveredAt ?? r.delivered_at) || undefined,
    handoverPhotoUrl: str(r.handoverPhotoUrl ?? r.handover_photo_url) || undefined,
    ...handoverPointOf(r.handoverLocation ?? r.handover_location),
    reportKind: str(r.reportKind ?? r.report_kind) || undefined,
    reportNote: str(r.reportNote ?? r.report_note) || undefined,
    reportAt: str(r.reportAt ?? r.report_at) || undefined,
    returnAfter: str(r.returnAfter ?? r.return_after) || undefined,
    reportPhotoUrl: str(r.reportPhotoUrl ?? r.report_photo_url) || undefined,
    ...driverLocationOf(r.driverLocation ?? r.driver_location),
    loadedAt: str(r.loadedAt ?? r.loaded_at) || undefined,
    feeReceived: Boolean(r.feeReceived ?? r.fee_received),
    ...(feeMethod === 'cash' || feeMethod === 'upi' ? { feeMethod } : {}),
  };
}

/** {driverLocation} when the server sent a usable point, else {}. */
function driverLocationOf(raw: unknown): { driverLocation?: { lat: number; lng: number; at?: string } } {
  if (!raw || typeof raw !== 'object') return {};
  const r = raw as Row;
  const lat = Number(r.lat); const lng = Number(r.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return {};
  if (lat === 0 && lng === 0) return {};
  const at = str(r.at);
  return { driverLocation: at ? { lat, lng, at } : { lat, lng } };
}

function priorAddressFlagOf(raw: unknown): { priorAddressFlag?: { kind: string; note: string; at?: string } } {
  if (!raw || typeof raw !== 'object') return {};
  const r = raw as Row;
  const kind = str(r.kind);
  if (!kind) return {};
  const at = str(r.at);
  return { priorAddressFlag: at ? { kind, note: str(r.note), at } : { kind, note: str(r.note) } };
}

function handoverPointOf(raw: unknown): { handoverLat?: number; handoverLng?: number } {
  const p = driverLocationOf(raw).driverLocation;
  return p ? { handoverLat: p.lat, handoverLng: p.lng } : {};
}

/** {key: n} for a finite number (0 counts as missing for pins), else {}. */
function optNum<K extends string>(key: K, v: unknown): Partial<Record<K, number>> {
  const n = numOrNull(v);
  return n === null || (key !== 'distanceKm' && n === 0) ? {} : { [key]: n } as Record<K, number>;
}

export function normaliseDriver(raw: unknown): Driver | null {
  const r = asRow(raw);
  const id = str(r.id);
  if (!id) return null;
  return {
    id,
    name: str(r.name),
    phone: str(r.phone),
    vehicleType: str(r.vehicleType ?? r.vehicle_type),
    capacityKg: Math.max(0, num(r.capacityKg ?? r.capacity_kg)),
    isOnline: Boolean(r.isOnline ?? r.is_online),
    approved: Boolean(r.approved) || r.status === 'approved',
    villageId: str(r.villageId ?? r.village_id),
    status: str(r.status) || undefined,
    vehicleNumber: str(r.vehicleNumber ?? r.vehicle_number) || undefined,
    licenceNumber: str(r.licenceNumber ?? r.licence_number) || undefined,
    licenceExpiry: str(r.licenceExpiry ?? r.licence_expiry) || undefined,
    upiId: str(r.upi_id) || undefined,
    licencePhotoUrl: str(r.licencePhotoUrl ?? r.licence_photo_url) || undefined,
    ...optNum('rating', r.rating),
    ...optNum('ratingCount', r.ratingCount ?? r.rating_count),
  };
}

// --- Live fetchers (throw on failure; callers show error+retry) -------------
export async function fetchProducts(): Promise<Product[]> {
  const rows = await api<unknown>('/products?limit=200');
  if (!Array.isArray(rows)) throw new Error('Unexpected products response');
  return rows.map(normaliseProduct).filter((p): p is Product => p !== null);
}

export async function fetchProduct(id: string): Promise<Product> {
  const row = await api<unknown>(`/products/${encodeURIComponent(id)}`);
  const product = normaliseProduct(row);
  if (!product) throw new ApiError(404, 'Product not found');
  return product;
}

/** Approved shops stocking a product (empty until shops claim + stock). */
export async function fetchProductShops(
  id: string,
  point?: { lat: number; lng: number } | null,
): Promise<ProductShopOffer[]> {
  const qs = point ? `?lat=${point.lat}&lng=${point.lng}` : '';
  const rows = await api<unknown>(`/products/${encodeURIComponent(id)}/shops${qs}`);
  if (!Array.isArray(rows)) return [];
  const offers: ProductShopOffer[] = [];
  for (const raw of rows) {
    const r = asRow(raw);
    const shop = normaliseShop(r.shop);
    if (!shop) continue;
    offers.push({
      shop,
      stock: normaliseStock(r.stock),
      distanceKm: Math.max(0, num(r.distanceKm ?? r.distance_km ?? shop.distanceKm)),
    });
  }
  // Nearest shop first (Sathish, 2026-12-19); price breaks distance ties,
  // exact pins beat approximate ones at the same distance.
  const rank = (o: ProductShopOffer) =>
    o.shop.locationPrecision === 'exact' ? 0
      : o.shop.locationPrecision === 'village' ? 1 : 2;
  return offers.sort((a, b) =>
    Math.round(a.distanceKm * 2) - Math.round(b.distanceKm * 2)
    || rank(a) - rank(b)
    || a.distanceKm - b.distanceKm
    || a.stock.pricePaise - b.stock.pricePaise);
}

/**
 * A shop's public live stock for its farmer shop page (#416). The backend
 * returns rows only for approved + licence-valid shops (empty otherwise,
 * urea excluded), in-stock/branded first. Throws on failure so the page
 * shows error+retry, never a false "no stock".
 */
export async function fetchShopStock(shopId: string): Promise<ShopStockRow[]> {
  const rows = await api<unknown>(`/shops/${encodeURIComponent(shopId)}/stock`);
  if (!Array.isArray(rows)) throw new Error('Unexpected shop stock response');
  const out: ShopStockRow[] = [];
  for (const raw of rows) {
    const r = asRow(raw);
    const product = normaliseProduct(r.product);
    if (!product || product.availabilityOnly) continue;
    out.push({ product, stock: normaliseStock(r.stock) });
  }
  return out;
}

export interface DeliveryFeeQuote { feePaise: number; distanceKm: number; }

/**
 * POST /delivery-fee/quote (#118): the fee the server will charge, from the
 * admin fee rule and shop->village distance. Checkout must show this, not a
 * hard-coded client rule that can drift from the charged fee. Pass the same
 * shop/village/weight order creation will use. Throws on failure.
 */
export async function fetchDeliveryFeeQuote(
  shopId: string,
  villageId?: string,
  weightKg = 0,
): Promise<DeliveryFeeQuote> {
  const row = asRow(await api<unknown>('/delivery-fee/quote', {
    method: 'POST',
    body: JSON.stringify({
      shop_id: shopId,
      village_id: villageId || undefined,
      weight_kg: Number.isFinite(weightKg) ? Math.max(0, weightKg) : 0,
    }),
  }));
  if (row.feePaise == null && row.fee_paise == null) throw new Error('Unexpected fee quote response');
  const feePaise = num(row.feePaise ?? row.fee_paise, Number.NaN);
  if (!Number.isFinite(feePaise) || feePaise < 0) throw new Error('Unexpected fee quote response');
  return { feePaise: Math.round(feePaise), distanceKm: Math.max(0, num(row.distanceKm ?? row.distance_km)) };
}

export const ORDERS_PAGE_SIZE = 100;

/** Newest-first orders page path; backend caps limit at 200, offset pages older. */
export function ordersPagePath(offset = 0): string {
  const safe = Number.isFinite(offset) ? Math.max(0, Math.floor(offset)) : 0;
  return `/orders?limit=${ORDERS_PAGE_SIZE}&offset=${safe}`;
}

export async function fetchOrders(offset = 0): Promise<Order[]> {
  const rows = await api<unknown>(ordersPagePath(offset));
  if (!Array.isArray(rows)) throw new Error('Unexpected orders response');
  return rows.map(normaliseOrder).filter((o): o is Order => o !== null);
}

export async function fetchOrder(id: string): Promise<Order> {
  const row = await api<unknown>(`/orders/${encodeURIComponent(id)}`);
  const order = normaliseOrder(row);
  if (!order) throw new ApiError(404, 'Order not found');
  return order;
}

/** Driver trip offers (awaiting_driver, unassigned). 403 until approved. */
export async function fetchDriverOffers(): Promise<Order[]> {
  const rows = await api<unknown>('/driver/offers');
  if (!Array.isArray(rows)) return [];
  return rows.map(normaliseOrder).filter((o): o is Order => o !== null);
}

export async function fetchMyShop(): Promise<Shop> {
  const shop = normaliseShop(await api<unknown>('/shops/me'));
  if (!shop) throw new ApiError(404, 'Shop profile not registered');
  return shop;
}

/** Public directory incl. unclaimed listings — the claim search source. */
export async function fetchDirectoryShops(): Promise<Shop[]> {
  const rows = await api<unknown>('/shops/directory?limit=500'); // = DIRECTORY_LIMIT (directory.ts)
  if (!Array.isArray(rows)) throw new Error('Unexpected directory response');
  return rows.map(normaliseShop).filter((s): s is Shop => s !== null);
}

export interface ShopClaimInput {
  authorisationNo: string;
  authorisationExpiry: string; // YYYY-MM-DD
  upiId: string;
  openingHours?: string;
  openHour?: number;
  closeHour?: number;
  documentUrl?: string;
  lat?: number;
  lng?: number;
  phone?: string;
}

/** Claim an unclaimed directory shop. Throws ApiError 409 if already
 * claimed (or the user already owns a shop), 422 on expired licence. */
export async function claimShop(shopId: string, input: ShopClaimInput): Promise<Shop> {
  const row = await api<unknown>(`/shops/${encodeURIComponent(shopId)}/claim`, {
    method: 'POST',
    body: JSON.stringify({
      authorisation_no: input.authorisationNo.trim(),
      authorisation_expiry: input.authorisationExpiry,
      upi_id: input.upiId.trim(),
      opening_hours: input.openingHours,
      open_hour: input.openHour,
      close_hour: input.closeHour,
      document_url: input.documentUrl,
      lat: input.lat,
      lng: input.lng,
      phone: input.phone,
    }),
  });
  const shop = normaliseShop(row);
  if (!shop) throw new ApiError(500, 'Unexpected claim response');
  return shop;
}

export async function fetchMyStock(): Promise<ShopStock[]> {
  const rows = await api<unknown>('/shops/me/stock');
  if (!Array.isArray(rows)) return [];
  return rows.map(normaliseStock).filter((s) => s.productId);
}

/** The newest bag photo per product, whatever its state (#803). */
export async function fetchMyBagPhotos(): Promise<MyBagPhoto[]> {
  const rows = await api<unknown>('/shops/me/bag-photos');
  if (!Array.isArray(rows)) return [];
  return rows.map(normaliseMyBagPhoto).filter((b): b is MyBagPhoto => b !== null);
}

export async function saveBagPhoto(productId: string, input: {
  uploadId: string; labelUploadId: string | null; company: string;
  batchNo: string | null; printedPricePaise: number;
}): Promise<MyBagPhoto> {
  const photo = normaliseMyBagPhoto(await api<unknown>(`/shops/me/stock/${productId}/bag-photo`, {
    method: 'POST',
    body: JSON.stringify({
      upload_id: input.uploadId,
      ...(input.labelUploadId ? { label_upload_id: input.labelUploadId } : {}),
      company: input.company,
      ...(input.batchNo ? { batch_no: input.batchNo } : { no_batch: true }),
      printed_price_paise: input.printedPricePaise,
    }),
  }));
  if (!photo) throw new ApiError(500, 'Unexpected bag photo response');
  return photo;
}

export async function fetchMyDriver(): Promise<Driver> {
  const driver = normaliseDriver(await api<unknown>('/drivers/me'));
  if (!driver) throw new ApiError(404, 'Driver profile not registered');
  return driver;
}

function normaliseBucket(raw: unknown): EarningsBucket {
  const r = asRow(raw);
  const n = (a: unknown, b: unknown) => Math.max(0, num(a ?? b));
  return {
    trips: n(r.trips, 0),
    earnedPaise: n(r.earnedPaise, r.earned_paise),
    receivedPaise: n(r.receivedPaise, r.received_paise),
    pendingPaise: n(r.pendingPaise, r.pending_paise),
    cashPaise: n(r.cashPaise, r.cash_paise),
    upiPaise: n(r.upiPaise, r.upi_paise),
  };
}

/** GET /drivers/me/earnings: per-day delivery fees from the server's records (#44). */
export function normaliseEarnings(raw: unknown): DriverEarnings {
  const r = asRow(raw);
  const days = Array.isArray(r.days) ? r.days : [];
  return {
    from: str(r.from), to: str(r.to),
    days: days.map((d) => ({ ...normaliseBucket(d), date: str(asRow(d).date) })).filter((d) => d.date),
    totals: normaliseBucket(r.totals),
  };
}

export async function fetchDriverEarnings(days = 7): Promise<DriverEarnings> {
  return normaliseEarnings(await api<unknown>(`/drivers/me/earnings?days=${days}`));
}

function normaliseSalesBucket(raw: unknown): SalesBucket {
  const r = asRow(raw);
  const n = (a: unknown, b: unknown) => Math.max(0, num(a ?? b));
  return { orders: n(r.orders, 0), salesPaise: n(r.salesPaise, r.sales_paise) };
}

/** GET /shops/me/sales: per-day item sales from the server's records (#351). */
export function normaliseShopSales(raw: unknown): ShopSales {
  const r = asRow(raw);
  const days = Array.isArray(r.days) ? r.days : [];
  return {
    from: str(r.from), to: str(r.to),
    days: days.map((d) => ({ ...normaliseSalesBucket(d), date: str(asRow(d).date) })).filter((d) => d.date),
    totals: normaliseSalesBucket(r.totals),
  };
}

export async function fetchShopSales(days = 7): Promise<ShopSales> {
  return normaliseShopSales(await api<unknown>(`/shops/me/sales?days=${days}`));
}

/** Send the assigned driver's current point for an active trip (#39). Never queued: a stale point is worse than none. */
export async function postDriverLocation(orderId: string, lat: number, lng: number): Promise<boolean> {
  try {
    await api(`/orders/${orderId}/driver-location`, { method: 'POST', body: JSON.stringify({ lat, lng }) });
    return true;
  } catch {
    return false;
  }
}

// Aliases used by screens/tests that expect a non-null mapped row.
export function mapProduct(raw: unknown): Product {
  return normaliseProduct(raw) ?? {
    id: '', name: '', nameTe: '', category: 'fertiliser', unit: 'bag',
    weightKg: 0, mrpPaise: null, subsidised: false, availabilityOnly: false,
    description: '',
  };
}
export function mapShop(raw: unknown): Shop {
  return normaliseShop(raw) ?? {
    id: '', name: '', villageId: '', villageName: '', authorisationNo: '',
    authorisationExpiry: '', upiId: '', phone: '', openingHours: '',
    isOpen: false, approved: false, lat: 0, lng: 0,
  };
}
export function mapOrder(raw: unknown): Order {
  return normaliseOrder(raw) ?? {
    id: '', farmerName: '', farmerPhone: '', shopId: '', shopName: '',
    villageId: '', villageName: '', fulfilment: 'pickup', state: 'requested',
    items: [], itemTotalPaise: 0, deliveryFeePaise: 0,
    pickupCode: '', deliveryOtp: '', createdAt: '',
  };
}
export const mapStock = normaliseStock;
export const mapDriver = normaliseDriver;
