import { allBagsCounted, clampCounted, countedBagTotal } from './bag-count';

// #771: one tick per line let a 6-bag line pass with a single tap. Counting
// is now per bag; these tests pin the gate that enables Confirm.
describe('bag counting per bag (#771)', () => {
  const items = [{ qty: 6 }, { qty: 2 }];

  it('clamps a line count to 0..qty', () => {
    expect(clampCounted(undefined, 6)).toBe(0);
    expect(clampCounted(-1, 6)).toBe(0);
    expect(clampCounted(3, 6)).toBe(3);
    expect(clampCounted(9, 6)).toBe(6);
    expect(clampCounted(Number.NaN, 6)).toBe(0);
  });

  it('one tap on a multi-bag line does not complete the check', () => {
    expect(allBagsCounted(items, { 0: 1, 1: 2 })).toBe(false);
    expect(allBagsCounted(items, { 0: 6 })).toBe(false);
    expect(allBagsCounted(items, {})).toBe(false);
  });

  it('completes only when every line is counted in full', () => {
    expect(allBagsCounted(items, { 0: 6, 1: 2 })).toBe(true);
    expect(allBagsCounted(items, { 0: 6, 1: 1 })).toBe(false);
  });

  it('never completes for an empty or zero-bag order', () => {
    expect(allBagsCounted([], {})).toBe(false);
    expect(allBagsCounted([{ qty: 0 }], { 0: 0 })).toBe(false);
  });

  it('totals counted bags across lines, clamped per line', () => {
    expect(countedBagTotal(items, { 0: 4, 1: 2 })).toBe(6);
    expect(countedBagTotal(items, { 0: 99, 1: -1 })).toBe(6);
    expect(countedBagTotal(items, {})).toBe(0);
  });
});
