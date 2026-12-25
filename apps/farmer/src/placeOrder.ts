// Sending an order so that one tap makes one order (#709).
//
// The phone cannot tell "the server never got it" from "the server saved it
// and the reply was lost", so every checkout attempt carries a key. Sending
// the same key again returns the order the server already has. No
// React/native imports, so this is unit-testable.
import { apiOrQueue, normaliseOrder, queueAction, type Order } from '@rythulink/api';

/** What the farmer is ordering, as sent to POST /orders (without the key). */
export interface OrderBody {
  shop_id: string;
  fulfilment: 'pickup' | 'delivery';
  village_id?: string;
  address?: string;
  delivery_slot?: string;
  /** Delivery: the fee before the trip, the bags at the door. */
  pay_plan?: 'fee_first';
  contact_phone?: string;
  drop_lat?: number;
  drop_lng?: number;
  items: { product_id: string; qty: number }[];
}

export interface OrderAttempt { key: string; fingerprint: string }

/** Same cart and same delivery details = same attempt. The map pin is left
 *  out: it is not kept when the app closes, and a retry after a restart must
 *  still count as the same order. The payment plan is the same for every
 *  delivery, so it is left out too. */
export function orderFingerprint(body: OrderBody): string {
  return JSON.stringify([
    body.shop_id, body.fulfilment, body.village_id ?? '', body.address ?? '',
    body.delivery_slot ?? '', body.contact_phone ?? '',
    body.items.map((i) => `${i.product_id}x${i.qty}`).sort(),
  ]);
}

const randomPart = () => Math.random().toString(36).slice(2, 12).padEnd(10, '0');

/** Keep the key while the farmer retries the same order; new key otherwise. */
export function attemptFor(previous: OrderAttempt | null, body: OrderBody): OrderAttempt {
  const fingerprint = orderFingerprint(body);
  if (previous && previous.fingerprint === fingerprint) return previous;
  return { key: `o-${Date.now().toString(36)}-${randomPart()}${randomPart()}`, fingerprint };
}

/** An attempt read back from storage, or null when it is not usable. */
export function savedAttempt(raw: unknown): OrderAttempt | null {
  const a = raw as Partial<OrderAttempt> | null | undefined;
  return a && typeof a.key === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(a.key)
    && typeof a.fingerprint === 'string' ? { key: a.key, fingerprint: a.fingerprint } : null;
}

/**
 * Send the order. `null` means it waits in the send queue: no signal, no
 * reply in time, or a reply that was cut off before the order could be read.
 * The queued copy carries the same key, so it can never become a second
 * order. A refusal from the server is thrown for the screen to show.
 */
export async function placeOrder(body: OrderBody, attempt: OrderAttempt): Promise<Order | null> {
  const keyed = { ...body, client_key: attempt.key };
  const res = await apiOrQueue<Record<string, unknown>>('/orders', keyed);
  if (res.queued) return null;
  const order = res.data ? normaliseOrder(res.data) : null;
  if (!order) queueAction({ path: '/orders', method: 'POST', body: keyed });
  return order;
}
