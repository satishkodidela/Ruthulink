import { normaliseOrder } from './client';

describe('paymentConfirmed on orders (#763)', () => {
  it('maps the server flag (snake_case and camelCase)', () => {
    const base = { id: 'o1', state: 'awaiting_driver', items: [], payment_declared: true };
    expect(normaliseOrder({ ...base, payment_confirmed: true })?.paymentConfirmed).toBe(true);
    expect(normaliseOrder({ ...base, paymentConfirmed: true })?.paymentConfirmed).toBe(true);
    expect(normaliseOrder({ ...base, payment_confirmed: false })?.paymentConfirmed).toBe(false);
  });

  it('defaults to false when an older server omits it', () => {
    expect(normaliseOrder({ id: 'o1', state: 'paid', items: [] })?.paymentConfirmed).toBe(false);
  });
});
