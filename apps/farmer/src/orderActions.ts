// What a farmer can do on an order, matching the server's rules
// (backend/app/routes.py cancel_order and dispute_order). Pure so it is
// unit-tested; the order screen only reads these.
import { refundOpen, type Order, type OrderState } from '@rythulink/api';
import type { TranslationKey } from '@rythulink/i18n';

/** States the order screen stops polling in (nothing more will change). */
export const TERMINAL_STATES: OrderState[] = [
  'delivered', 'collected', 'rejected', 'cancelled', 'expired', 'disputed', 'returned',
];

/** Keep checking the order while something on it can still change: money to
 *  come back, a refund to confirm, or a complaint being looked at (#710). */
export function stopPolling(order: Pick<Order, 'state' | 'refundStatus'>): boolean {
  if (order.state === 'disputed' || refundOpen(order) || order.refundStatus === 'given') return false;
  return TERMINAL_STATES.includes(order.state);
}

const CANCELLABLE: OrderState[] = ['requested', 'accepted', 'awaiting_driver', 'awaiting_payment'];
const DISPUTABLE: OrderState[] = [
  'paid', 'ready', 'collected', 'out_for_delivery', 'delivered', 'returning', 'returned',
];

/** #134: cancel is allowed until payment is declared. */
export function canCancel(order: Pick<Order, 'state' | 'paymentDeclared'>): boolean {
  return CANCELLABLE.includes(order.state) && !order.paymentDeclared;
}

/** #710: "I have paid" tapped by mistake. The farmer can take it back and
 *  cancel, as long as the shop has not confirmed the money. */
export function canCancelNotPaid(order: Pick<Order, 'state' | 'paymentDeclared'>): boolean {
  return order.state === 'awaiting_payment' && Boolean(order.paymentDeclared);
}

/** #135: a farmer who paid but whose shop never confirmed must have a remedy.
 *  #710: also when the shop says no money came, when the time ran out while
 *  paying, and while money still has to come back. */
export function canDispute(
  order: Pick<Order, 'state' | 'paymentDeclared' | 'paymentRefused' | 'paymentDeadline' | 'refundStatus' | 'feeBackAt'>,
): boolean {
  // Fee first: a driver said the fee was sent back, and it may not have come.
  if (order.feeBackAt && ['awaiting_driver', 'awaiting_payment', 'expired', 'cancelled'].includes(order.state)) return true;
  if (order.state === 'awaiting_payment') return Boolean(order.paymentDeclared || order.paymentRefused);
  if (order.state === 'expired') return Boolean(order.paymentDeadline);
  if (order.state === 'cancelled') {
    return Boolean(order.paymentRefused) || refundOpen(order) || order.refundStatus === 'given';
  }
  return DISPUTABLE.includes(order.state);
}

/** #136: whole minutes left to pay from the server deadline; 0 once it has
 *  passed; null when the server sent no deadline. */
export function payMinutesLeft(order: Pick<Order, 'paymentDeadline'>, now = Date.now()): number | null {
  if (!order.paymentDeadline) return null;
  const at = new Date(order.paymentDeadline).getTime();
  if (!Number.isFinite(at)) return null;
  return Math.max(0, Math.ceil((at - now) / 60_000));
}

export type CancelStep = 'idle' | 'confirming';

/** #424: cancelling is irreversible and the button sits next to other
 *  actions, so it takes two taps. The first tap only opens the confirm
 *  step; only the explicit Yes inside it cancels. A stale confirm event
 *  with no confirm step open (double-tap race, poll re-render) is a no-op. */
export function nextCancelStep(
  step: CancelStep,
  event: 'tap-cancel' | 'keep' | 'confirm',
): { step: CancelStep; cancel: boolean } {
  if (event === 'tap-cancel') return { step: 'confirming', cancel: false };
  if (step !== 'confirming') return { step: 'idle', cancel: false };
  return { step: 'idle', cancel: event === 'confirm' };
}

/** #436: payment actions only while the server window is open. Past the
 *  deadline /pay rejects with 409 and the worker expires the order, so
 *  offering the UPI deep link then can take real money for a closing order.
 *  No deadline from the server = window treated as open (payLeft null). */
export function canPay(
  order: Pick<Order, 'state' | 'paymentDeclared' | 'paymentDeadline'>,
  now = Date.now(),
): boolean {
  if (order.state !== 'awaiting_payment' || order.paymentDeclared) return false;
  return payMinutesLeft(order, now) !== 0;
}

const SLOT_LABELS: Record<string, TranslationKey> = {
  asap: 'slotAsap', morning: 'slotMorning', evening: 'slotEvening',
};

/** #155: label key for the delivery slot the farmer chose, so the order
 *  screen can show it back (shop/driver already do). Undefined for pickup
 *  orders — including a local switch-to-pickup that has not refetched yet,
 *  where deliverySlot may still be set — and when no slot was chosen. */
export function slotLabelKey(order: Pick<Order, 'fulfilment' | 'deliverySlot'>): TranslationKey | undefined {
  if (order.fulfilment !== 'delivery' || !order.deliverySlot) return undefined;
  return SLOT_LABELS[order.deliverySlot];
}

export type OrderBadgeTone = 'ok' | 'warn' | 'danger' | 'neutral';
export type OrderBadgeIcon =
  | 'clock-outline' | 'truck-outline' | 'cash' | 'storefront-outline'
  | 'check-circle-outline' | 'truck-delivery-outline' | 'close-circle-outline'
  | 'clock-alert-outline' | 'alert-circle-outline' | 'undo-variant';

/**
 * #337: badge tone + icon for an order state on the farmer Orders list and
 * order detail. Mirrors shop/delivery stateTone(); before this every farmer
 * order showed the same amber waiting badge, so Delivered and Rejected
 * looked like still-pending. Icon names are MaterialCommunityIcons glyphs.
 */
export function orderStateBadge(state: OrderState): { tone: OrderBadgeTone; icon: OrderBadgeIcon } {
  switch (state) {
    case 'requested': return { tone: 'warn', icon: 'clock-outline' };
    case 'awaiting_driver': return { tone: 'warn', icon: 'truck-outline' };
    case 'awaiting_payment': return { tone: 'warn', icon: 'cash' };
    case 'accepted': return { tone: 'neutral', icon: 'storefront-outline' };
    case 'paid': return { tone: 'ok', icon: 'check-circle-outline' };
    case 'ready': return { tone: 'ok', icon: 'storefront-outline' };
    case 'collected': return { tone: 'ok', icon: 'check-circle-outline' };
    case 'out_for_delivery': return { tone: 'neutral', icon: 'truck-delivery-outline' };
    case 'delivered': return { tone: 'ok', icon: 'check-circle-outline' };
    case 'rejected': return { tone: 'danger', icon: 'close-circle-outline' };
    case 'cancelled': return { tone: 'danger', icon: 'close-circle-outline' };
    case 'expired': return { tone: 'danger', icon: 'clock-alert-outline' };
    case 'disputed': return { tone: 'danger', icon: 'alert-circle-outline' };
    case 'returning': return { tone: 'danger', icon: 'undo-variant' };
    case 'returned': return { tone: 'danger', icon: 'undo-variant' };
  }
}

/**
 * #408: which stars a rating card shows and submits. The rating already
 * given wins over the 5-star default (shop card ignored order.rating, and
 * the driver card showed driverRating but submitted the untouched 5), and
 * `unchanged` lets the screen disable submit so one accidental tap cannot
 * overwrite a real rating. Picking a different value re-enables it.
 */
export function ratingSelection(
  existing: number | undefined,
  picked: number | null,
): { selected: number; unchanged: boolean } {
  const selected = picked ?? existing ?? 5;
  return { selected, unchanged: existing !== undefined && selected === existing };
}
