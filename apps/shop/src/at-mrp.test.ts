import { isPriceAtMrp } from './at-mrp';

describe('shop at-MRP notice (#761)', () => {
  const base = { mrpPaise: 135000, availabilityOnly: false };

  it('shows when the entered price is exactly the MRP (the prefill)', () => {
    expect(isPriceAtMrp({ ...base, priceText: '1350' })).toBe(true);
    expect(isPriceAtMrp({ ...base, priceText: '1350.00' })).toBe(true);
  });

  it('hides below MRP — the owner already lowered it', () => {
    expect(isPriceAtMrp({ ...base, priceText: '1349' })).toBe(false);
    expect(isPriceAtMrp({ ...base, priceText: '1200' })).toBe(false);
  });

  it('hides above MRP — that is the blocking priceAboveMrp error', () => {
    expect(isPriceAtMrp({ ...base, priceText: '1351' })).toBe(false);
  });

  it('compares paise exactly for a fractional MRP', () => {
    const ureaLike = { mrpPaise: 26650, availabilityOnly: false };
    expect(isPriceAtMrp({ ...ureaLike, priceText: '266.50' })).toBe(true);
    expect(isPriceAtMrp({ ...ureaLike, priceText: '266.49' })).toBe(false);
  });

  it('never shows for an unknown (null) MRP', () => {
    expect(isPriceAtMrp({ priceText: '1350', mrpPaise: null, availabilityOnly: false })).toBe(false);
    expect(isPriceAtMrp({ priceText: '1350', mrpPaise: undefined, availabilityOnly: false })).toBe(false);
    expect(isPriceAtMrp({ priceText: '0', mrpPaise: 0, availabilityOnly: false })).toBe(false);
  });

  it('never shows for availability-only (urea) rows', () => {
    expect(isPriceAtMrp({ priceText: '266.50', mrpPaise: 26650, availabilityOnly: true })).toBe(false);
  });

  it('never shows for an empty price', () => {
    expect(isPriceAtMrp({ ...base, priceText: '' })).toBe(false);
    expect(isPriceAtMrp({ ...base, priceText: '  ' })).toBe(false);
  });
});
