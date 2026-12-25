import { mapOrder } from './client';
import { isFeeFirst, orderStateKey } from './types';
import { isUpiId } from './upi';

const raw = (over: object) => ({ id: 'o', state: 'paid', fulfilment: 'delivery', items: [], ...over });

describe('fee first, bags at the door', () => {
  it('reads the plan and what it adds from the server', () => {
    const o = mapOrder(raw({
      pay_plan: 'fee_first', driver_upi_id: 'ravi@okbank', bags_paid_at: '2026-12-25T10:00:00Z',
      refuse_reason: 'damaged', refuse_note: 'torn', fee_back_at: null,
    }));
    expect(o).toMatchObject({ payPlan: 'fee_first', driverUpiId: 'ravi@okbank', refuseReason: 'damaged', refuseNote: 'torn' });
    expect(o.feeBackAt).toBeUndefined();
  });

  it('never calls bags paid when only the delivery fee is', () => {
    expect(orderStateKey(mapOrder(raw({ pay_plan: 'fee_first' })))).toBe('state_fee_paid');
    expect(orderStateKey(mapOrder(raw({ pay_plan: 'fee_first', state: 'awaiting_payment' })))).toBe('state_awaiting_fee');
    expect(orderStateKey(mapOrder(raw({ pay_plan: null })))).toBe('state_paid');
    expect(isFeeFirst(mapOrder(raw({ pay_plan: 'something_new' })))).toBe(false);
  });

  it.each([['ravi@okbank', true], [' ravi.k@ybl ', true], ['ravi', false], ['ravi@ok bank', false], ['', false]])(
    'UPI ID %s: %s', (id, ok) => { expect(isUpiId(id)).toBe(ok); });
});
