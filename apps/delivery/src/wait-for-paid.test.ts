import { waitForPayment } from './lib';

// #757: after a driver accepts, the farmer still has to pay (driver-before-pay
// rule). Until Paid, the trip screen must guide the driver to wait instead of
// pulling them to the shop with an "I reached the shop" primary action.
describe('waitForPayment (#757)', () => {
  it('is true for an accepted-but-unpaid trip', () => {
    expect(waitForPayment({ state: 'awaiting_payment', driverName: 'Ravi' })).toBe(true);
  });

  it('is false once the farmer has paid', () => {
    expect(waitForPayment({ state: 'paid', driverName: 'Ravi' })).toBe(false);
    expect(waitForPayment({ state: 'ready', driverName: 'Ravi' })).toBe(false);
  });

  it('is false before a driver has accepted (offer, not a wait)', () => {
    expect(waitForPayment({ state: 'awaiting_payment' })).toBe(false);
    expect(waitForPayment({ state: 'awaiting_driver' })).toBe(false);
    expect(waitForPayment({ state: 'requested' })).toBe(false);
  });

  it('is false for closed trips', () => {
    expect(waitForPayment({ state: 'expired', driverName: 'Ravi' })).toBe(false);
    expect(waitForPayment({ state: 'cancelled', driverName: 'Ravi' })).toBe(false);
    expect(waitForPayment({ state: 'delivered', driverName: 'Ravi' })).toBe(false);
  });
});
