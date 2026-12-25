import {
  countOrderableShops, filterShopsByOrder, isOrderableShop, shopsEmptyKind,
} from './shopOrderFilter';
import { shopStatusMap } from './shopStatus';

const shops = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }];
const status = shopStatusMap([
  { id: 'a', claimed: true, approved: true },
  { id: 'b', claimed: true, approved: false },
  { id: 'c', claimed: false, approved: false },
  // d: unknown — not in the live directory response
]);

describe('can-order filter (#767)', () => {
  it('only approved shops are orderable — same rule as the badge (#341)', () => {
    expect(isOrderableShop({ claimed: true, approved: true })).toBe(true);
    expect(isOrderableShop({ claimed: true, approved: false })).toBe(false);
    expect(isOrderableShop({ claimed: false, approved: false })).toBe(false);
  });

  it('unknown status is never orderable — failed load invents nothing', () => {
    expect(isOrderableShop(undefined)).toBe(false);
    expect(filterShopsByOrder(shops, 'canOrder', new Map())).toEqual([]);
    expect(countOrderableShops(shops, new Map())).toBe(0);
  });

  it('all filter keeps every shop, in order', () => {
    expect(filterShopsByOrder(shops, 'all', status)).toEqual(shops);
  });

  it('can-order keeps only approved shops, in order', () => {
    expect(filterShopsByOrder(shops, 'canOrder', status)).toEqual([{ id: 'a' }]);
    expect(countOrderableShops(shops, status)).toBe(1);
  });

  it('demo gets no exception: unclaimed directory shops stay unorderable', () => {
    // The Shops list is the real directory even in demo, and demo never
    // fetches live status, so the status map is empty there.
    expect(filterShopsByOrder(shops, 'canOrder', new Map())).toEqual([]);
  });
});

describe('shops empty state (#767) — never blank, never a false claim', () => {
  const base = { query: '', shownCount: 0, orderableCount: 0 } as const;

  it('shops on screen means no empty state', () => {
    expect(shopsEmptyKind({
      ...base, filter: 'canOrder', shownCount: 2, directoryState: 'ready',
    })).toBe('none');
  });

  it('live directory loaded, zero approved: honest joining state', () => {
    expect(shopsEmptyKind({ ...base, filter: 'canOrder', directoryState: 'ready' }))
      .toBe('canOrderNone');
  });

  it('still loading: checking, not "none yet"', () => {
    expect(shopsEmptyKind({ ...base, filter: 'canOrder', directoryState: 'loading' }))
      .toBe('canOrderChecking');
  });

  it('load failed: could-not-check, not "none yet"', () => {
    expect(shopsEmptyKind({ ...base, filter: 'canOrder', directoryState: 'error' }))
      .toBe('canOrderCheckFailed');
  });

  it('orderable shops exist but search excluded them: search state', () => {
    expect(shopsEmptyKind({
      filter: 'canOrder', query: 'zzz', shownCount: 0,
      orderableCount: 3, directoryState: 'ready',
    })).toBe('search');
  });

  it('all-shops filter keeps the existing search / no-shops states', () => {
    expect(shopsEmptyKind({
      filter: 'all', query: 'zzz', shownCount: 0,
      orderableCount: 0, directoryState: 'ready',
    })).toBe('search');
    expect(shopsEmptyKind({ ...base, filter: 'all', directoryState: 'ready' }))
      .toBe('noShops');
  });

  it('demo shows the same honest joining state', () => {
    expect(shopsEmptyKind({ ...base, filter: 'canOrder', directoryState: 'demo' }))
      .toBe('canOrderNone');
  });
});
