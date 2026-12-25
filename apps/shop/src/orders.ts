// Pure order helpers for the shop app: what needs the shop's attention,
// list filters, deadlines and server-error messages. No React/native
// imports so they are unit-testable.
import { isFeeFirst, refundOpen, type DaySales as ServerDaySales, type Order, type OrderState } from '@rythulink/api';
import type { TranslationKey } from '@rythulink/i18n';

export type OrderFilter = 'all' | 'new' | 'payment' | 'pack' | 'handover';

export const FILTER_STATES: Record<Exclude<OrderFilter, 'all'>, readonly OrderState[]> = {
  new: ['requested', 'accepted'],
  payment: ['awaiting_driver', 'awaiting_payment'],
  pack: ['paid'],
  handover: ['ready', 'out_for_delivery', 'returning'],
};

export const FILTER_LABEL: Record<OrderFilter, TranslationKey> = {
  all: 'filterAll',
  new: 'filterNew',
  payment: 'filterPayment',
  pack: 'filterPack',
  handover: 'filterHandover',
};

/** Fee first: the farmer says the bags are paid at the door, so a farmer and
 *  a driver are standing there until the shop answers. */
export const doorMoneyToCheck = (o: Order) =>
  isFeeFirst(o) && o.state === 'out_for_delivery' && !o.bagsPaidAt && Boolean(o.paymentDeclared);

/** Fee first: the bag money has still to come to the shop. */
export const bagsUnpaid = (o: Pick<Order, 'payPlan' | 'bagsPaidAt'>) => isFeeFirst(o) && !o.bagsPaidAt;

/** True when the shop has to do something now (not waiting on others). */
export function needsShopAction(o: Order): boolean {
  if (refundOpen(o)) return true; // the farmer's money has to go back (#710)
  if (o.state === 'requested' || o.state === 'paid' || o.state === 'ready' || o.state === 'returning') return true;
  if (doorMoneyToCheck(o)) return true;
  // Fee first, this payment is the driver's to check, not the shop's.
  return o.state === 'awaiting_payment' && !isFeeFirst(o) && Boolean(o.paymentDeclared);
}

/** The shop's next step for an order, or null when it waits on others. */
export function nextStepKey(o: Order): TranslationKey | null {
  switch (o.state) {
    case 'requested': return 'stepAcceptOrReject';
    case 'awaiting_driver': return 'stepWaitDriver';
    case 'awaiting_payment': if (isFeeFirst(o)) return 'stepWaitFee';
      return o.paymentDeclared ? 'stepCheckPayment' : 'stepWaitPayment';
    case 'paid': return isFeeFirst(o) ? 'stepPackDoor' : 'stepPack';
    case 'ready': return o.fulfilment === 'delivery' ? 'stepHandoverDriver' : 'stepHandoverFarmer';
    case 'out_for_delivery':
      if (doorMoneyToCheck(o)) return 'stepCheckDoorMoney';
      return bagsUnpaid(o) ? 'stepWaitDoorMoney' : 'stepWithDriver';
    case 'returning': return 'confirmReturn';
    default: return refundOpen(o) ? 'stepGiveRefund' : null;
  }
}

const PRIORITY: Partial<Record<OrderState, number>> = {
  requested: 0, awaiting_payment: 1, paid: 2, ready: 3, returning: 3,
};

/** Most urgent first (new requests, then payments to check, packing,
 *  handover); keeps the server's newest-first order within each group. */
export function sortByUrgency(orders: Order[]): Order[] {
  const rank = (o: Order) => (doorMoneyToCheck(o) ? -1 : needsShopAction(o) ? (PRIORITY[o.state] ?? 4) : 5);
  return orders
    .map((o, i) => ({ o, i }))
    .sort((a, b) => rank(a.o) - rank(b.o) || a.i - b.i)
    .map((x) => x.o);
}

/**
 * Total weight to show the owner, or null when it is not fully known
 * (#510). Product weight defaults to 0 for catalogue items whose pack
 * weight was never recorded, so summing blindly prints "0 kg" — or a
 * partial sum dressed as the total — for a load the shop must pack and
 * hand over. Unknown weight is omitted, never shown as a real number.
 */
export function knownOrderWeightKg(order: Pick<Order, 'items'>): number | null {
  if (order.items.length === 0) return null;
  let total = 0;
  for (const item of order.items) {
    if (!Number.isFinite(item.weightKg) || item.weightKg <= 0) return null;
    total += item.weightKg * (item.qty || 0);
  }
  return total > 0 ? total : null;
}

export function filterOrders(orders: Order[], filter: OrderFilter): Order[] {
  if (filter === 'all') return orders;
  const states = FILTER_STATES[filter];
  return orders.filter((o) => states.includes(o.state) || (filter === 'payment' && (refundOpen(o) || doorMoneyToCheck(o))));
}

/** Orders the shop may still call off: accepted, with the bags in the shop. */
const SHOP_CANCELLABLE: readonly OrderState[] = ['accepted', 'awaiting_driver', 'awaiting_payment', 'paid', 'ready'];
export const canShopCancel = (o: Pick<Order, 'state'>) => SHOP_CANCELLABLE.includes(o.state);

/** What the shop must know or answer about the money before cancelling
 *  (#710): `owed` it confirmed the payment, `ask` the farmer says they paid,
 *  `none` nothing was paid, `fee` only the driver's fee was: the driver
 *  keeps it, so the shop that cancels gives it back. */
export function cancelMoneyStep(
  o: Pick<Order, 'state' | 'paymentDeclared' | 'payPlan' | 'feeReceived'>,
): 'owed' | 'ask' | 'none' | 'fee' {
  if (isFeeFirst(o)) return o.feeReceived || o.paymentDeclared ? 'fee' : 'none';
  if (o.state === 'paid' || o.state === 'ready') return 'owed';
  return o.paymentDeclared ? 'ask' : 'none';
}

/** Bags that are gone or damaged do not go back on sale (server rule). */
export const cancelRestocks = (reasonCode: string | null) =>
  reasonCode !== 'out_of_stock' && reasonCode !== 'damaged';

/** Count for an "All (n)" escape action, or null when none should show:
 * only when a non-All filter is empty while other active orders exist
 * (#380 — a deep-linked empty bucket must not be a dead end). */
export function allOrdersFallbackCount(
  filter: OrderFilter, activeCount: number, filteredCount: number,
): number | null {
  return filter !== 'all' && filteredCount === 0 && activeCount > 0 ? activeCount : null;
}

/**
 * True while the shop may still accept/reject a new order (#442). Past
 * shopDeadline the backend rejects accept ('accept window expired') and the
 * worker expires the order, so the actions must not be offered. Unknown or
 * unparseable deadline keeps today's behaviour (server decides).
 */
export function canAccept(o: Order, now = Date.now()): boolean {
  if (o.state !== 'requested' && o.state !== 'accepted') return false;
  if (!o.shopDeadline) return true;
  const at = new Date(o.shopDeadline).getTime();
  return !Number.isFinite(at) || at > now;
}

/** Whole minutes left until an ISO deadline; null when unknown, 0 when past. */
export function minutesLeft(deadline: string | undefined, now = Date.now()): number | null {
  if (!deadline) return null;
  const at = new Date(deadline).getTime();
  if (!Number.isFinite(at)) return null;
  return Math.max(0, Math.ceil((at - now) / 60_000));
}

/** Days until a YYYY-MM-DD licence expiry (negative once expired). */
export function daysUntil(dateText: string | null | undefined, now = new Date()): number | null {
  if (!dateText || !/^\d{4}-\d{2}-\d{2}$/.test(dateText)) return null;
  const end = new Date(`${dateText}T23:59:59`).getTime();
  if (!Number.isFinite(end)) return null;
  return Math.floor((end - now.getTime()) / 86_400_000);
}

export function isToday(createdAt: string, now = new Date()): boolean {
  if (createdAt.startsWith('today')) return true;
  const d = new Date(createdAt);
  return Number.isFinite(d.getTime()) && d.toDateString() === now.toDateString();
}

/** Order states that count as a sale (paid, whether or not handed over yet). */
export const SALE_STATES: readonly OrderState[] = ['paid', 'ready', 'collected', 'delivered', 'out_for_delivery'];
/** Bags still to be paid for at the door are not sold yet. */
export const isSale = (o: Order) => SALE_STATES.includes(o.state) && !(bagsUnpaid(o) && o.state !== 'delivered');

const WEEKDAY_KEYS = ['daySun', 'dayMon', 'dayTue', 'dayWed', 'dayThu', 'dayFri', 'daySat'] as const;

export interface DaySales {
  /** Translation key for the bar label: a weekday, or todayShort for the last bar. */
  labelKey: TranslationKey;
  paise: number;
}

/**
 * Paid sales per local day for the last 7 days (oldest first, today last),
 * from the orders the app has loaded. Orders with no real date (demo
 * "today 8:50 AM" strings count as today) or older than the window are left out.
 */
export function salesByDay(orders: Order[], now = new Date()): DaySales[] {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const days: DaySales[] = [];
  for (let back = 6; back >= 0; back -= 1) {
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() - back);
    days.push({ labelKey: back === 0 ? 'todayShort' : WEEKDAY_KEYS[d.getDay()]!, paise: 0 });
  }
  for (const o of orders) {
    if (!isSale(o)) continue;
    let index: number;
    if (o.createdAt.startsWith('today')) {
      index = 6;
    } else {
      const t = new Date(o.createdAt);
      if (!Number.isFinite(t.getTime())) continue;
      const day = new Date(t.getFullYear(), t.getMonth(), t.getDate());
      const diff = Math.round((start.getTime() - day.getTime()) / 86_400_000);
      if (diff < 0 || diff > 6) continue;
      index = 6 - diff;
    }
    days[index]!.paise += o.itemTotalPaise;
  }
  return days;
}

/**
 * Server 7-day sales (#351/#357) as chart bars: weekday labels from the
 * server's IST date strings, last day labelled today. Dates are parsed as
 * UTC calendar dates so the device timezone cannot shift a bar to the
 * neighbouring weekday. Rows without a real date are dropped, never
 * invented; the caller falls back to salesByDay when this is empty.
 */
export function serverWeekSales(days: Pick<ServerDaySales, 'date' | 'salesPaise'>[]): DaySales[] {
  const valid = days.filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d.date)
    && Number.isFinite(Date.parse(`${d.date}T00:00:00Z`)));
  return valid.map((d, i) => ({
    labelKey: i === valid.length - 1
      ? 'todayShort'
      : WEEKDAY_KEYS[new Date(`${d.date}T00:00:00Z`).getUTCDay()]!,
    paise: Math.max(0, d.salesPaise || 0),
  }));
}

/**
 * True when the loaded list may not reach back 7 days: the server returned a
 * full page and even its oldest order is inside the window.
 */
export function salesWindowMayBeShort(orders: Order[], pageSize = 100, now = new Date()): boolean {
  if (orders.length < pageSize) return false;
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6).getTime();
  return orders.every((o) => {
    const t = new Date(o.createdAt).getTime();
    return !Number.isFinite(t) || t >= start;
  });
}

/** Turn a server rejection into a message the shop owner can act on. */
export function syncErrorKey(status: number | undefined, message: string | undefined): TranslationKey {
  const m = (message ?? '').toLowerCase();
  if (status === 429) return 'errTooManyCodes';
  if (m.includes('wrong code')) return 'wrongOtp';
  if (m.includes('insufficient stock')) return 'errStockShort';
  if (m.includes('not declared payment') || m.includes('has not declared')) return 'errNotPaidYet';
  if (m.includes('accept window expired')) return 'errAcceptExpired';
  if (m.includes('authorisation expired') || m.includes('suspended')) return 'errShopNotAllowed';
  if (m.includes('above mrp')) return 'errPriceAboveMrp';
  if (m.includes('printed on the bag')) return 'errPriceAbovePrinted';
  if (status === 409) return 'errOrderChanged';
  return 'errorGeneric';
}

/** 0–24 hour -> "8:00 AM" style label (24 = midnight close). */
export function hourLabel(hour: number): string {
  const h = ((Math.round(hour) % 24) + 24) % 24;
  const suffix = h < 12 ? 'AM' : 'PM';
  const twelve = h % 12 === 0 ? 12 : h % 12;
  return `${twelve}:00 ${suffix}`;
}

export const openingHoursText = (open: number, close: number) =>
  `${hourLabel(open)} – ${hourLabel(close)}`;

/**
 * Claim submit hours (#434): display text AND numeric open/close. Sending
 * only the text left the backend on its 8-20 default, so the 30-minute
 * accept deadline used hours the shop never declared.
 */
export const claimHours = (openHour: number, closeHour: number) => ({
  openingHours: openingHoursText(openHour, closeHour),
  openHour,
  closeHour,
});

/**
 * Licence-expiry validation for Register (#438): the error key to show, or
 * null when the date is usable. JS Date rolls impossible dates over
 * (2027-02-30 -> Mar 2), so round-trip the parts instead of trusting it —
 * otherwise the form accepts the typo and the backend 422s generically.
 * A real past date is 'licenceExpired', not a format error; expires-today
 * is still valid.
 */
export function expiryDateError(
  value: string, now = new Date(),
): 'expiryInvalid' | 'licenceExpired' | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return 'expiryInvalid';
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(y, mo - 1, d);
  if (date.getFullYear() !== y || date.getMonth() !== mo - 1 || date.getDate() !== d) {
    return 'expiryInvalid';
  }
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return date < today ? 'licenceExpired' : null;
}

/** Auto-insert dashes while typing a YYYY-MM-DD date on a number pad. */
export type ExpiryDateState = 'empty' | 'incomplete' | 'invalid' | 'expired' | 'ok';

/**
 * Licence expiry as the owner types it (#414): a half-typed date is
 * 'incomplete' (no error shown), a complete but impossible calendar date
 * is 'invalid' (never silently rolled over, e.g. 2027-02-30), and only a
 * real past date is 'expired'. Expiring today is still 'ok'.
 */
export function expiryDateState(text: string, now = new Date()): ExpiryDateState {
  if (!text) return 'empty';
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!m) return 'incomplete';
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const end = new Date(year, month - 1, day, 23, 59, 59);
  if (end.getFullYear() !== year || end.getMonth() !== month - 1 || end.getDate() !== day) {
    return 'invalid';
  }
  return end >= now ? 'ok' : 'expired';
}

export function formatDateInput(text: string): string {
  const digits = text.replace(/\D/g, '').slice(0, 8);
  if (digits.length <= 4) return digits;
  if (digits.length <= 6) return `${digits.slice(0, 4)}-${digits.slice(4)}`;
  return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6)}`;
}

/** Read back "8:00 AM – 8:00 PM" (what openingHoursText writes). Falls back to 8–20. */
export function parseOpeningHours(text: string | undefined): [number, number] {
  const found = [...(text ?? '').matchAll(/(\d{1,2})(?::\d{2})?\s*(AM|PM)/gi)].map((m) => {
    const h = Number(m[1]) % 12;
    return (m[2] ?? '').toUpperCase() === 'PM' ? h + 12 : h;
  });
  const [open, closeRaw] = found;
  if (open === undefined || closeRaw === undefined) return [8, 20];
  const close = closeRaw === 0 ? 24 : closeRaw;
  return close > open ? [open, close] : [8, 20];
}

export const UPI_PATTERN = /^[\w.\-]{2,}@[a-zA-Z]{2,}$/;

/**
 * Home layout (#255): when any order waits on the shop, its list goes
 * before the stats so the most urgent order (30-minute accept window) is on
 * the first screen. With nothing to do, stats lead as before.
 */
export function actionsFirst(todo: readonly unknown[]): boolean {
  return todo.length > 0;
}

/**
 * What the open/closed switch does after its PATCH settles (#474):
 * a server refusal reverts the switch; a queued offline change keeps the
 * optimistic position but must say it has not reached the server yet —
 * otherwise the owner believes the shop is open/closed when farmers
 * still see the old state until the queue flushes.
 */
export function openSyncOutcome(result: 'ok' | 'queued' | 'error'): {
  revert: boolean; messageKey: 'errorGeneric' | 'queuedAction' | null;
} {
  if (result === 'error') return { revert: true, messageKey: 'errorGeneric' };
  if (result === 'queued') return { revert: false, messageKey: 'queuedAction' };
  return { revert: false, messageKey: null };
}

export type ShopWaitingState = 'approved' | 'pending' | 'suspended';

/**
 * Why a shop is on the waiting screen (#422). `approved` alone cannot tell
 * a pending licence check from an admin suspension — both are false — so
 * the profile `status` the API already returns decides. Suspension wins
 * over a stale approved flag.
 */
export function shopWaitingState(profile: { approved: boolean; status?: string }): ShopWaitingState {
  if (profile.status === 'suspended') return 'suspended';
  return profile.approved || profile.status === 'approved' ? 'approved' : 'pending';
}

/**
 * Error notice for a failed Waiting-screen approval check (#635). The
 * arrival check used to be quiet, so a network/server failure left the
 * default "pending approval" copy standing as if confirmed — a suspended
 * shop was told to keep waiting and nobody knew a re-check was needed.
 * Every failure is announced now, manual or arrival; 404 (no shop yet)
 * returns null because the caller routes to claim instead.
 */
export function waitingCheckErrorKey(input: {
  network: boolean;
  status?: number;
}): 'networkError' | 'errorGeneric' | null {
  if (input.status === 404) return null;
  return input.network ? 'networkError' : 'errorGeneric';
}
