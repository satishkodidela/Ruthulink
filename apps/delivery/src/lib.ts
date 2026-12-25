import {
  ApiError, api, apiOrQueue, DEMO_MODE, demoDrivers, demoShops, haversineKm, inferMimeType, queueAction, rupees, uploadFile,
  type Order, type OrderState, type RejectedAction,
} from '@rythulink/api';
import type { TranslationKey } from '@rythulink/i18n';

export const MY_DRIVER = demoDrivers.find((d) => d.id === 'd1') ?? demoDrivers[0]!;
export const DEMO_PHONE = '9000000011';
/**
 * Vehicle types sent to the backend as `vehicle_type` — these strings are
 * the wire format (backend VEHICLE_CAPACITY_CAPS_KG keys on 'Two-wheeler'),
 * so compare against the constants, never a retyped literal.
 */
export const VEHICLE_TYPES = ['Tractor trolley', 'Mini truck', 'Auto rickshaw', 'Pickup van', 'Two-wheeler'] as const;
export type VehicleType = (typeof VEHICLE_TYPES)[number];
export const TWO_WHEELER: VehicleType = 'Two-wheeler';
/** Server-enforced cap (#53): a two-wheeler takes small orders only. */
export const TWO_WHEELER_MAX_KG = 40;
/**
 * Generous per-type sanity caps (#775), mirrored server-side in
 * VEHICLE_CAPACITY_CAPS_KG. These are product bounds that stop a typo
 * (extra zero) declaring capacity trip matching would trust — they are
 * NOT legal load limits, and sit well above what these vehicles carry
 * in practice so real drivers are not blocked.
 */
export const VEHICLE_CAPACITY_CAPS_KG: Record<VehicleType, number> = {
  'Tractor trolley': 10000,
  'Mini truck': 5000,
  'Auto rickshaw': 1000,
  'Pickup van': 2500,
  'Two-wheeler': TWO_WHEELER_MAX_KG,
};
/** True when a declared capacity is positive and within the type's cap. */
export function capacityWithinCap(vehicleType: VehicleType | null, capacityKg: number): boolean {
  return vehicleType !== null && Number.isFinite(capacityKg)
    && capacityKg > 0 && capacityKg <= VEHICLE_CAPACITY_CAPS_KG[vehicleType];
}

export const money = (paise: number) => `₹${rupees(paise)}`;

export const stateKey: Record<OrderState, TranslationKey> = {
  requested: 'state_requested',
  accepted: 'state_accepted',
  awaiting_driver: 'state_awaiting_driver',
  awaiting_payment: 'state_awaiting_payment',
  paid: 'state_paid',
  ready: 'state_ready',
  collected: 'state_collected',
  out_for_delivery: 'state_out_for_delivery',
  delivered: 'state_delivered',
  rejected: 'state_rejected',
  cancelled: 'state_cancelled',
  expired: 'state_expired',
  disputed: 'state_disputed',
  returning: 'state_returning',
  returned: 'state_returned',
};

/**
 * Fee label for a trip (#542): "You earn ₹…" only while the trip can still
 * pay the driver (offer, active, delivered). A cancelled / expired /
 * rejected / disputed / returning / returned trip earned nothing, so it
 * gets the neutral "Delivery fee ₹…" label instead of an earnings claim
 * that contradicts the History totals.
 */
export function tripFeeKey(state: OrderState): 'tripFee' | 'deliveryFee' {
  return state === 'cancelled' || state === 'expired' || state === 'rejected'
    || state === 'disputed' || state === 'returning' || state === 'returned'
    ? 'deliveryFee' : 'tripFee';
}

export function stateTone(state: OrderState): 'ok' | 'warn' | 'danger' | 'neutral' {
  if (state === 'rejected' || state === 'cancelled' || state === 'expired' || state === 'disputed'
    || state === 'returning' || state === 'returned') return 'danger';
  if (state === 'requested' || state === 'awaiting_driver' || state === 'awaiting_payment') return 'warn';
  if (state === 'paid' || state === 'ready' || state === 'collected' || state === 'delivered') return 'ok';
  return 'neutral';
}

/**
 * Shop-to-drop distance for a trip. Live orders carry it from the server
 * (shop pin to farmer's pin or village centre); demo orders fall back to the
 * demo shop distance. Earlier, live offers always read the demo list and
 * showed no distance.
 */
export function tripDistanceKm(order: Order): number {
  if (typeof order.distanceKm === 'number' && Number.isFinite(order.distanceKm)) return order.distanceKm;
  if (!DEMO_MODE) return 0;
  return demoShops.find((s) => s.id === order.shopId)?.distanceKm ?? 0;
}

const directions = (lat: number, lng: number) =>
  `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}&travelmode=driving`;
const search = (q: string) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`;

/** Google Maps directions to the pickup shop, from the server's shop pin. */
export function shopMapsUrl(order: Order): string {
  if (order.shopLat && order.shopLng) return directions(order.shopLat, order.shopLng);
  const shop = DEMO_MODE ? demoShops.find((s) => s.id === order.shopId) : undefined;
  return shop ? directions(shop.lat, shop.lng) : search(order.shopName);
}

/**
 * Google Maps directions to the farmer: the drop pin saved on the order
 * (farmer's pin or village centre), else a search for the address/village.
 */
export function farmerMapsUrl(order: Order): string {
  if (order.dropLat && order.dropLng) return directions(order.dropLat, order.dropLng);
  return search([order.address, order.villageName].filter(Boolean).join(', ') || order.villageName);
}

/** Where to navigate now: the shop before pickup, the farmer after. */
export function mapsUrl(order: Order): string {
  return order.state === 'out_for_delivery' || order.state === 'delivered'
    ? farmerMapsUrl(order) : shopMapsUrl(order);
}

/**
 * What the waiting screen should say (#472): a driver admin suspended is
 * paused, not awaiting a licence check — both arrive as approved=false,
 * so the profile status decides. Approved wins over any stale status.
 */
export type DriverWaitingState = 'approved' | 'suspended' | 'pending';
export function driverWaitingState(profile: { approved: boolean; status?: string }): DriverWaitingState {
  if (profile.approved) return 'approved';
  return profile.status === 'suspended' ? 'suspended' : 'pending';
}

/** Driver-facing message for a queued action the server refused on replay. */
export function queuedRejectionMessage(
  r: RejectedAction,
  t: (key: TranslationKey, params?: Record<string, string | number>) => string,
): string {
  if (r.action.path.endsWith('/deliver')) {
    return r.status === 429 ? t('errTooManyAttempts') : t('queuedRejectedDeliver');
  }
  if (r.action.path.endsWith('/driver-accept')) {
    const key = errorKey(r.status, r.message);
    return key === 'errTripTaken' || key === 'errorGeneric' ? t('queuedRejectedAccept') : t(key);
  }
  // Server text is English; show only translated reasons in the app.
  return t('queuedRejectedOther', { reason: t(errorKey(r.status, r.message)) });
}

/** Auto-assign (#49): whole seconds left in which only this driver can take
 *  the trip, or null when it is open to everyone (or the window has ended). */
export function heldForMeSeconds(order: Pick<Order, 'offerForYouUntil'>, now = Date.now()): number | null {
  if (!order.offerForYouUntil) return null;
  const until = Date.parse(order.offerForYouUntil);
  if (!Number.isFinite(until)) return null;
  const left = Math.ceil((until - now) / 1000);
  return left > 0 ? left : null;
}

/** Translation key for a server error, so drivers see what actually went wrong. */
export function errorKey(status: number | undefined, message = ''): TranslationKey {
  const m = message.toLowerCase();
  if (status === undefined) return 'errNoNetwork';
  if (status === 429) return 'errTooManyAttempts';
  if (m.includes('wrong code')) return 'wrongOtp';
  if (m.includes('upi id')) return 'errAddUpiId';
  if (m.includes('bag money')) return 'errBagMoneyFirst';
  if (m.includes('bags are paid')) return 'errBagsSaidPaid';
  if (m.includes('fee back')) return 'errFeeBackFirst';
  if (m.includes('capacity cannot exceed')) return 'errVehicleCapacityTooHigh';
  if (m.includes('capacity')) return 'errVehicleTooSmall';
  if (m.includes('not approved')) return 'errNotApproved';
  if (m.includes('go online')) return 'errGoOnline';
  if (m.includes('outside your area')) return 'errOutsideArea';
  if (m.includes('bag count')) return 'errBagCount';
  if (m.includes('own order')) return 'errOwnOrder';
  if (m.includes('home village')) return 'errChooseVillage';
  if (m.includes('vehicle registration')) return 'errVehicleNumber';
  if (m.includes('licence number')) return 'errLicenceNumber';
  if (m.includes('photo of the driving licence') || m.includes('uploaded file')) return 'errLicencePhoto';
  if (m.includes('licence has expired')) return 'errLicenceExpired';
  if (m.includes('licence_expiry')) return 'invalidDate';
  if (m.startsWith('wait ')) return 'errWaitMore';
  if (m.includes('another driver')) return 'errOfferedToOther';
  if (m.includes('not waiting for your answer')) return 'errTripTaken';
  if (status === 409 && (m.includes('taken') || m.includes('not available'))) return 'errTripTaken';
  return 'errorGeneric';
}

/**
 * Sync an action to the real API. Demo mode is a no-op (local state is the
 * source of truth). Returns:
 *  - 'ok'     server accepted (or demo)
 *  - 'queued' network down; queued for retry, optimistic UI may stay
 *  - 'error'  server rejected it; caller must revert optimistic UI and
 *             show an error (queueing would replay a doomed action)
 * Never throws.
 */
export type SyncResult = 'ok' | 'queued' | 'error';
export interface SyncOutcome { result: SyncResult; status?: number; message?: string; errorKey?: TranslationKey; }
export async function syncActionDetailed(
  path: string,
  method: 'POST' | 'PATCH' | 'PUT' | 'DELETE' = 'POST',
  body?: unknown,
  opts: { queue?: boolean } = {},
): Promise<SyncOutcome> {
  if (DEMO_MODE) return { result: 'ok' };
  const queue = opts.queue ?? true;
  try {
    if (method === 'POST' && queue) {
      const res = await apiOrQueue(path, body);
      return { result: res.queued ? 'queued' : 'ok' };
    }
    await api(path, { method, body: body ? JSON.stringify(body) : undefined });
    return { result: 'ok' };
  } catch (e) {
    if (e instanceof ApiError) {
      return { result: 'error', status: e.status, message: e.message, errorKey: errorKey(e.status, e.message) };
    }
    if (!queue) return { result: 'error', errorKey: 'errNoNetwork' };
    try { queueAction({ path, method, body }); return { result: 'queued' }; } catch {
      return { result: 'error', errorKey: 'errorGeneric' };
    }
  }
}
export async function syncAction(
  path: string,
  method: 'POST' | 'PATCH' | 'PUT' | 'DELETE' = 'POST',
  body?: unknown,
): Promise<SyncResult> {
  return (await syncActionDetailed(path, method, body)).result;
}

interface ImagePickerModule {
  requestCameraPermissionsAsync: () => Promise<{ status: string }>;
  requestMediaLibraryPermissionsAsync: () => Promise<{ status: string }>;
  launchCameraAsync: (opts: { quality: number }) => Promise<{ canceled: boolean; assets?: { uri: string; fileName?: string | null; mimeType?: string | null }[] }>;
  launchImageLibraryAsync: (opts: { quality: number }) => Promise<{ canceled: boolean; assets?: { uri: string; fileName?: string | null; mimeType?: string | null }[] }>;
}

export interface PickedPhoto { uri: string; name: string; mimeType: string; }

/** Where a photo comes from (#765): the Register licence photo offers both. */
export type PhotoSource = 'camera' | 'gallery';

/**
 * Outcome of a photo pick (#765). `cancelled` is a deliberate choice and
 * stays quiet; `failed` (permission denied for the chosen source, or the
 * picker itself failing) must be announced — it used to return the same
 * `null` as a cancel, so the tap looked dead.
 */
export type PhotoPickOutcome =
  | { kind: 'picked'; photo: PickedPhoto }
  | { kind: 'cancelled' }
  | { kind: 'failed' };

/**
 * Pick a photo and upload it to the backend's private storage. Returns the
 * stored file URL to send to the server, or null if cancelled or failed;
 * `pickFailed` separates "could not open camera/photos" (permission denied)
 * from an upload failure so the screen can say which. Demo mode returns
 * the file name without uploading. No `source` keeps the old behaviour for
 * existing callers (trip photos): camera first, gallery only when the
 * camera is refused or errors.
 */
export async function pickAndUploadPhoto(
  source?: PhotoSource,
): Promise<{ url: string | null; cancelled: boolean; pickFailed: boolean }> {
  const outcome = await pickPhotoAsset(source);
  if (outcome.kind === 'cancelled') return { url: null, cancelled: true, pickFailed: false };
  if (outcome.kind === 'failed') return { url: null, cancelled: false, pickFailed: true };
  if (DEMO_MODE) return { url: outcome.photo.name, cancelled: false, pickFailed: false };
  return { url: await uploadFile(outcome.photo), cancelled: false, pickFailed: false };
}

/**
 * Licence-photo state after a pick/upload attempt on Register (#573).
 * A failed replacement upload (url null, not cancelled) keeps the photo
 * already uploaded — clearing it blocked Submit with "licence photo
 * required" until the driver uploaded again from scratch. Cancelling
 * likewise keeps the current photo. A pick failure (#765, permission
 * denied for the chosen camera/gallery) also keeps it, but reports
 * `pickFailed` so Register shows the permission notice, not silence.
 */
export function nextLicencePhoto(
  current: string | null,
  result: { url: string | null; cancelled: boolean; pickFailed?: boolean },
): { photo: string | null; state: '' | 'failed' | 'pickFailed' } {
  if (result.cancelled) return { photo: current, state: '' };
  if (result.url) return { photo: result.url, state: '' };
  return { photo: current, state: result.pickFailed ? 'pickFailed' : 'failed' };
}

/**
 * Photo pick returning the local uri and type, for upload. With a `source`
 * (#765) only that source is opened — cancelling it is a quiet cancel, not
 * a fall-through to the other source. Without one, the old camera-first
 * flow with gallery fallback on camera refusal/error is kept.
 */
export async function pickPhotoAsset(source?: PhotoSource): Promise<PhotoPickOutcome> {
  try {
    const ImagePicker = require('expo-image-picker') as ImagePickerModule;
    let result: { canceled: boolean; assets?: { uri: string; fileName?: string | null; mimeType?: string | null }[] } | null = null;
    if (source === 'gallery') {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (perm.status !== 'granted') return { kind: 'failed' };
      result = await ImagePicker.launchImageLibraryAsync({ quality: 0.6 });
    } else {
      try {
        const perm = await ImagePicker.requestCameraPermissionsAsync();
        if (perm.status === 'granted') result = await ImagePicker.launchCameraAsync({ quality: 0.6 });
        else if (source === 'camera') return { kind: 'failed' };
      } catch {
        if (source === 'camera') return { kind: 'failed' };
        result = null;
      }
      if (!result) {
        const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
        if (perm.status !== 'granted') return { kind: 'failed' };
        result = await ImagePicker.launchImageLibraryAsync({ quality: 0.6 });
      }
    }
    if (result.canceled) return { kind: 'cancelled' };
    const asset = result.assets?.[0];
    if (!asset) return { kind: 'failed' };
    const name = asset.fileName ?? asset.uri.split('/').pop() ?? 'photo.jpg';
    const mimeType = inferMimeType(name, asset.mimeType);
    return { kind: 'picked', photo: { uri: asset.uri, name, mimeType } };
  } catch {
    return { kind: 'failed' };
  }
}

/** Fallback wait when the server doesn't send returnAfter (older backend). */
export const DEFAULT_RETURN_WAIT_MINUTES = 10;

/**
 * Minutes left before the driver may take the bags back after reporting the
 * farmer not available, or null when that report isn't on the trip. Uses the
 * server's returnAfter, so the countdown follows RETURN_WAIT_MINUTES (#61).
 */
export function returnWaitLeftMin(
  order: Pick<Order, 'reportKind' | 'reportAt' | 'returnAfter'>, now = Date.now(),
): number | null {
  if (order.reportKind !== 'farmer_unavailable' || !order.reportAt) return null;
  let until = order.returnAfter ? new Date(order.returnAfter).getTime() : NaN;
  if (!Number.isFinite(until)) {
    const at = new Date(order.reportAt).getTime();
    if (!Number.isFinite(at)) return null;
    until = at + DEFAULT_RETURN_WAIT_MINUTES * 60_000;
  }
  return Math.max(0, Math.ceil((until - now) / 60_000));
}

/**
 * Handover code entry (#536): the farmer's delivery code is 4 digits, the
 * one-time support code 6. Keep digits only (a pasted code with spaces must
 * not reach the server) and never submit another length — every mismatch
 * the server sees counts toward its 5-attempt / 15-minute lockout.
 */
export const cleanHandoverCode = (v: string): string => v.replace(/[^0-9]/g, '').slice(0, 6);
export const isHandoverCode = (v: string): boolean => /^\d{4}$/.test(v) || /^\d{6}$/.test(v);

/** Whole minutes from now until an ISO time (rounded up, never below 0); null when missing or unreadable. */
export function minutesUntil(iso: string | undefined, now = Date.now()): number | null {
  if (!iso) return null;
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return null;
  return Math.max(0, Math.ceil((t - now) / 60_000));
}

const WEEKDAY_KEYS = ['daySun', 'dayMon', 'dayTue', 'dayWed', 'dayThu', 'dayFri', 'daySat'] as const;

/** Bar label for a server day (YYYY-MM-DD): weekday, or todayShort for the last day. */
export function earningsDayLabel(date: string, isLast: boolean): TranslationKey {
  if (isLast) return 'todayShort';
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return 'todayShort';
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return WEEKDAY_KEYS[d.getUTCDay()]!;
}

/**
 * Was this trip delivered today (local day)? Home's fallback "trips/earned
 * today" sum (#647) must follow the delivery day — the server summary counts
 * that way (#44) — not the day the farmer ordered: a trip ordered yesterday
 * and delivered this morning is today's work and fee. Demo orders carry no
 * deliveredAt, only a "today …" / "yesterday …" createdAt label, so those
 * (and any unreadable deliveredAt) keep the createdAt behaviour.
 */
export function deliveredToday(
  order: Pick<Order, 'createdAt' | 'deliveredAt'>, now = new Date(),
): boolean {
  const at = order.deliveredAt ? new Date(order.deliveredAt) : null;
  if (at && Number.isFinite(at.getTime())) return at.toDateString() === now.toDateString();
  if (order.createdAt.startsWith('today')) return true;
  const created = new Date(order.createdAt);
  return Number.isFinite(created.getTime()) && created.toDateString() === now.toDateString();
}

/** Problems a driver can report on a trip (server REPORT_KINDS, #45). */
export type ReportKind =
  | 'damage' | 'farmer_unavailable' | 'bag_mismatch'
  | 'breakdown' | 'wrong_items' | 'shop_closed' | 'road_blocked' | 'accident' | 'fee_dispute' | 'emergency';

/** Extra problems offered under "Report another problem", by trip stage. */
export function otherProblems(stage: string): Exclude<ReportKind, 'damage' | 'farmer_unavailable' | 'bag_mismatch' | 'emergency'>[] {
  if (stage === 'toShop' || stage === 'bags') return ['breakdown', 'wrong_items', 'shop_closed', 'accident'];
  if (stage === 'handover') return ['breakdown', 'road_blocked', 'accident', 'fee_dispute'];
  return [];
}

/** The emergency button shows on every stage of an active trip. */
/**
 * Label for a report kind on the confirm card (#502): the same string the
 * driver tapped, so the confirmation names exactly what will be sent.
 */
export function reportLabelKey(kind: ReportKind): TranslationKey {
  if (kind === 'damage') return 'reportDamage';
  if (kind === 'bag_mismatch') return 'bagsMismatch';
  if (kind === 'farmer_unavailable') return 'farmerUnavailable';
  if (kind === 'emergency') return 'emergencyCall'; // never gated; label only
  return `problem_${kind}` as TranslationKey;
}

export function showEmergency(stage: string): boolean {
  return stage === 'toShop' || stage === 'bags' || stage === 'handover' || stage === 'returning';
}

const pin = (lat?: number, lng?: number): [number, number] | null =>
  Number.isFinite(lat) && Number.isFinite(lng) ? [lat as number, lng as number] : null;

/** #41: the order to show active trips in when the driver carries several.
 *  Trips still to be picked up come first (bags must be loaded before any
 *  drop), then loaded trips nearest-first: each next drop is the closest
 *  drop pin to the previous stop, starting at the shop. Trips without a drop
 *  pin follow, then trips on the way back to a shop. Uses only the pins the
 *  server sends, so it needs no location permission. `stageOf` is passed in
 *  to keep this free of the store. */
export function orderActiveStops(active: Order[], stageOf: (o: Order) => string): Order[] {
  const pickups = active.filter((o) => stageOf(o) === 'toShop' || stageOf(o) === 'bags');
  const loaded = active.filter((o) => stageOf(o) === 'handover');
  const returning = active.filter((o) => stageOf(o) === 'returning');
  const rest = active.filter((o) => !pickups.includes(o) && !loaded.includes(o) && !returning.includes(o));
  const withPin = loaded.filter((o) => pin(o.dropLat, o.dropLng));
  const noPin = loaded.filter((o) => !pin(o.dropLat, o.dropLng));
  const route: Order[] = [];
  let here = withPin.map((o) => pin(o.shopLat, o.shopLng)).find(Boolean) ?? null;
  const left = [...withPin];
  while (left.length) {
    let best = 0;
    if (here) {
      const from = here;
      const dist = (o: Order) => { const p = pin(o.dropLat, o.dropLng)!; return haversineKm(from[0], from[1], p[0], p[1]); };
      left.forEach((o, i) => { if (dist(o) < dist(left[best]!)) best = i; });
    }
    const next = left.splice(best, 1)[0]!;
    route.push(next);
    here = pin(next.dropLat, next.dropLng);
  }
  return [...pickups, ...route, ...noPin, ...returning, ...rest];
}

/**
 * Total weight to show the driver, or null when it is not fully known
 * (#514, mirror of shop #510). Product weight defaults to 0 for catalogue
 * items whose pack weight was never recorded, so summing blindly prints
 * "0 kg" — or a partial sum dressed as the total — for a load the driver
 * must judge against their vehicle. Unknown weight is omitted, never
 * shown as a real number.
 */
export function knownOrderWeightKg(order: Pick<Order, 'items'>): number | null {
  if (!order.items?.length) return null;
  let total = 0;
  for (const item of order.items) {
    if (!Number.isFinite(item.weightKg) || item.weightKg <= 0) return null;
    total += item.weightKg * (item.qty || 0);
  }
  return total > 0 ? total : null;
}

/** #41: offers from one shop that a single run could carry. */
export interface OfferBatch {
  shopId: string; shopName: string; orders: Order[];
  /** Combined weight, or null when any order's weight is unknown (#514). */
  weightKg: number | null;
  /** Free capacity the server reported, or null when unknown. */
  freeKg: number | null; fits: boolean;
}
/** Group offers by shop (two or more only). `fallbackFreeKg` covers demo
 *  mode, where the server sends no free capacity. Without a known free
 *  capacity a batch never "fits": the driver can still accept one by one
 *  and the server checks each accept against the vehicle. */
export function offerBatches(offers: Order[], fallbackFreeKg: number | null = null): OfferBatch[] {
  const groups = new Map<string, Order[]>();
  for (const o of offers) {
    if (!o.shopId) continue;
    groups.set(o.shopId, [...(groups.get(o.shopId) ?? []), o]);
  }
  const out: OfferBatch[] = [];
  for (const [shopId, orders] of groups) {
    if (orders.length < 2) continue;
    const knownWeights = orders.map((o) => knownOrderWeightKg(o));
    const weightKg = knownWeights.every((w): w is number => w !== null)
      ? knownWeights.reduce((s, w) => s + w, 0) : null;
    const known = orders.map((o) => o.remainingCapacityKg).filter((n): n is number => Number.isFinite(n));
    const freeKg = known.length ? Math.min(...known) : fallbackFreeKg;
    const fits = freeKg !== null && weightKg !== null && weightKg > 0 && weightKg <= freeKg
      && orders.every((o) => o.capacityFits !== false);
    out.push({ shopId, shopName: orders[0]!.shopName, orders, weightKg, freeKg, fits });
  }
  return out;
}

/** #478: may Home/Trips claim "No trips right now"? Only when zero offers is
 *  actually known: demo mode (seeded store), orders already loaded, or the
 *  first live fetch has settled. While that fetch is loading or has errored
 *  with nothing known yet, the skeleton / error+Retry speaks instead — the
 *  driver must not read "no work" when offers were never loaded. */
export function noOffersKnown(opts: {
  demoMode: boolean; knownOrders: number; offers: number;
  isLoading: boolean; isError: boolean;
}): boolean {
  if (opts.offers > 0) return false;
  return opts.demoMode || opts.knownOrders > 0 || (!opts.isLoading && !opts.isError);
}

/** #561: which Home stat cards may show a figure yet. Offers are known in
 *  demo mode (seeded store), once orders are already loaded, or once the
 *  first live trips fetch has settled (a settled zero is a real zero).
 *  Today's trips/earnings are known only from the server's earnings bucket
 *  for today (counted on the day delivered, #44) or the demo seed — never
 *  from a local sum over known orders, which counts creation day and only
 *  the loaded page, so it understates a real day. Unknown shows "—". */
export function homeStatsKnown(opts: {
  demoMode: boolean; knownOrders: number; tripsSettled: boolean; hasTodayEarnings: boolean;
}): { offers: boolean; today: boolean } {
  return {
    offers: opts.demoMode || opts.knownOrders > 0 || opts.tripsSettled,
    today: opts.demoMode || opts.hasTodayEarnings,
  };
}

/** Demo-only fallback for today's Home figures (no earnings endpoint in
 *  demo mode): delivered trips created today in the seeded store. Live
 *  mode must not use this — see homeStatsKnown. */
export function localTodayStats(orders: Order[]): { trips: number; earnedPaise: number } {
  // Delivery day, not order day (#647).
  const delivered = orders.filter((o) => o.state === 'delivered' && deliveredToday(o));
  return {
    trips: delivered.length,
    earnedPaise: delivered.reduce((sum, o) => sum + o.deliveryFeePaise, 0),
  };
}

/** #591: offers the driver can act on right now, for the Home Offers stat.
 *  Offline, stored offers stay in the store but the list below is replaced
 *  by the go-online empty state — counting them advertised trips the driver
 *  cannot see or accept, contradicting that state (and the #567 tab badge).
 *  Online, the stat matches the offers list under it. */
export function visibleOfferCount(isOnline: boolean, offers: number): number {
  return isOnline ? offers : 0;
}

/** Licence expiry must be a real calendar date in the future (YYYY-MM-DD). */
export function isFutureDate(v: string, now = new Date()): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return false;
  const d = new Date(`${v}T23:59:59`);
  // JS rolls impossible dates forward (2027-02-31 -> 3 Mar) instead of
  // rejecting them, so the parsed parts must match what was typed (#466).
  if (!Number.isFinite(d.getTime())) return false;
  if (d.getFullYear() !== Number(m[1]) || d.getMonth() + 1 !== Number(m[2])
    || d.getDate() !== Number(m[3])) return false;
  return d >= now;
}
