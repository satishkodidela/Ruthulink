import type { Order } from '@rythulink/api';
import { cancelBody } from './CancelOrder';
import { canShopCancel, cancelMoneyStep, cancelRestocks, filterOrders, needsShopAction, nextStepKey } from './orders';

const o = (over: Partial<Order>) => ({ state: 'paid', paymentDeclared: false, ...over }) as Order;

describe('shop cancel rules match the server (#710)', () => {
  it('only while the bags are in the shop', () => {
    for (const s of ['accepted', 'awaiting_driver', 'awaiting_payment', 'paid', 'ready'] as const) expect(canShopCancel(o({ state: s }))).toBe(true);
    for (const s of ['requested', 'out_for_delivery', 'collected', 'delivered', 'returning', 'disputed', 'cancelled'] as const) expect(canShopCancel(o({ state: s }))).toBe(false);
  });
  it('knows when to ask about the money', () => {
    expect(cancelMoneyStep(o({ state: 'ready' }))).toBe('owed');
    expect(cancelMoneyStep(o({ state: 'awaiting_payment', paymentDeclared: true }))).toBe('ask');
    expect(cancelMoneyStep(o({ state: 'awaiting_payment' }))).toBe('none');
    // #763: paid, then waiting for a new driver — already confirmed, so the
    // refund note shows and the money question is never asked again.
    expect(cancelMoneyStep(o({
      state: 'awaiting_driver', paymentDeclared: true, paymentConfirmed: true,
    }))).toBe('owed');
    expect(cancelMoneyStep(o({
      state: 'awaiting_driver', paymentDeclared: true, paymentConfirmed: false,
    }))).toBe('ask');
  });
  it('builds the request, or says what is missing', () => {
    const declared = o({ state: 'awaiting_payment', paymentDeclared: true });
    expect(cancelBody(declared, '  ', true)).toEqual({ missing: 'reason' });
    expect(cancelBody(declared, 'Truck broke', null)).toEqual({ missing: 'money' });
    expect(cancelBody(declared, ' Truck broke ', true)).toEqual({ body: { reason: 'Truck broke', payment_received: true } });
    expect(cancelBody(o({}), 'Out of stock', null)).toEqual({ body: { reason: 'out_of_stock' } });
    // #763: confirmed-awaiting-driver omits payment_received entirely (the
    // server treats confirmed as owed; a false would be refused with 409).
    const confirmed = o({ state: 'awaiting_driver', paymentDeclared: true, paymentConfirmed: true });
    expect(cancelBody(confirmed, 'Shop closed', null)).toEqual({ body: { reason: 'shop_closed' } });
    expect(cancelBody(confirmed, 'Shop closed', false)).toEqual({ body: { reason: 'shop_closed' } });
  });
  it('gone or damaged bags do not go back on sale', () => {
    expect(cancelRestocks('damaged')).toBe(false);
    expect(cancelRestocks('out_of_stock')).toBe(false);
    expect(cancelRestocks('shop_closed')).toBe(true);
    expect(cancelRestocks(null)).toBe(true);
  });
  it('money to give back stays on the to-do list after the order ended', () => {
    const due = o({ state: 'cancelled', refundStatus: 'due' });
    expect(needsShopAction(due)).toBe(true);
    expect(nextStepKey(due)).toBe('stepGiveRefund');
    expect(filterOrders([due], 'payment')).toHaveLength(1);
    expect(needsShopAction(o({ state: 'cancelled', refundStatus: 'received' }))).toBe(false);
  });
});
