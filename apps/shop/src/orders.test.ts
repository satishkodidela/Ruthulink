import type { Order } from '@rythulink/api';
import {
  allOrdersFallbackCount, canAccept, claimHours, daysUntil, expiryDateError, expiryDateState, filterOrders, formatDateInput,
  knownOrderWeightKg, minutesLeft, needsShopAction, nextStepKey, openingHoursText, parseOpeningHours,
  salesByDay, serverWeekSales, salesWindowMayBeShort, sortByUrgency, syncErrorKey,
} from './orders';

const order = (id: string, state: Order['state'], extra: Partial<Order> = {}): Order => ({
  id, farmerName: 'F', farmerPhone: '', shopId: 's1', shopName: 'S', villageId: 'v', villageName: 'V',
  fulfilment: 'pickup', state, items: [], itemTotalPaise: 0, deliveryFeePaise: 0,
  pickupCode: '', deliveryOtp: '', createdAt: '2026-12-18T10:00:00Z', ...extra,
});

describe('shop order helpers', () => {
  it('only asks the shop to confirm payment once the farmer declared it', () => {
    expect(needsShopAction(order('a', 'awaiting_payment'))).toBe(false);
    expect(needsShopAction(order('a', 'awaiting_payment', { paymentDeclared: true }))).toBe(true);
    expect(nextStepKey(order('a', 'awaiting_payment'))).toBe('stepWaitPayment');
    expect(nextStepKey(order('a', 'awaiting_payment', { paymentDeclared: true }))).toBe('stepCheckPayment');
  });

  it('names the right handover step per fulfilment', () => {
    expect(nextStepKey(order('a', 'ready', { fulfilment: 'delivery' }))).toBe('stepHandoverDriver');
    expect(nextStepKey(order('a', 'ready'))).toBe('stepHandoverFarmer');
    expect(nextStepKey(order('a', 'collected'))).toBeNull();
  });

  it('sorts new requests first and keeps server order within a group', () => {
    const list = [
      order('done', 'collected'), order('pack', 'paid'), order('new1', 'requested'),
      order('wait', 'awaiting_driver'), order('new2', 'requested'),
    ];
    expect(sortByUrgency(list).map((o) => o.id)).toEqual(['new1', 'new2', 'pack', 'done', 'wait']);
  });

  it('filters by tab', () => {
    const list = [order('a', 'requested'), order('b', 'paid'), order('c', 'ready')];
    expect(filterOrders(list, 'pack').map((o) => o.id)).toEqual(['b']);
    expect(filterOrders(list, 'all')).toHaveLength(3);
  });

  it('offers a way back to All only when a filter hides existing orders (#380)', () => {
    expect(allOrdersFallbackCount('new', 3, 0)).toBe(3);
    expect(allOrdersFallbackCount('pack', 1, 0)).toBe(1);
    expect(allOrdersFallbackCount('all', 0, 0)).toBeNull();
    expect(allOrdersFallbackCount('new', 0, 0)).toBeNull();
    expect(allOrdersFallbackCount('new', 3, 2)).toBeNull();
  });

  it('shows total weight only when every item weight is known (#510)', () => {
    const item = (weightKg: number, qty = 1) => ({
      productId: 'p', productName: 'DAP', qty, pricePaise: 100, weightKg,
    });
    expect(knownOrderWeightKg(order('a', 'paid', { items: [item(50, 2), item(25)] }))).toBe(125);
    // Unknown pack weight (backend default 0): never "0 kg", never a partial total.
    expect(knownOrderWeightKg(order('a', 'paid', { items: [item(0, 2)] }))).toBeNull();
    expect(knownOrderWeightKg(order('a', 'paid', { items: [item(50), item(0)] }))).toBeNull();
    expect(knownOrderWeightKg(order('a', 'paid', { items: [] }))).toBeNull();
  });

  it('counts minutes and days to deadlines', () => {
    const now = Date.parse('2026-12-18T10:00:00Z');
    expect(minutesLeft('2026-12-18T10:04:30Z', now)).toBe(5);
    expect(minutesLeft('2026-12-18T09:00:00Z', now)).toBe(0);
    expect(minutesLeft(undefined, now)).toBeNull();
    expect(daysUntil('not a date')).toBeNull();
    expect(daysUntil('2026-12-20', new Date('2026-12-18T12:00:00'))).toBe(2);
  });

  it('stops offering Accept/Reject once the accept deadline passes (#442)', () => {
    const now = Date.parse('2026-12-18T10:00:00Z');
    expect(canAccept(order('a', 'requested', { shopDeadline: '2026-12-18T10:30:00Z' }), now)).toBe(true);
    expect(canAccept(order('a', 'requested', { shopDeadline: '2026-12-18T09:59:00Z' }), now)).toBe(false);
    expect(canAccept(order('a', 'requested', { shopDeadline: '2026-12-18T10:00:00Z' }), now)).toBe(false);
    expect(canAccept(order('a', 'requested'), now)).toBe(true);
    expect(canAccept(order('a', 'requested', { shopDeadline: 'not a date' }), now)).toBe(true);
    expect(canAccept(order('a', 'paid', { shopDeadline: '2026-12-18T10:30:00Z' }), now)).toBe(false);
  });

  it('maps server rejections to clear messages', () => {
    expect(syncErrorKey(409, 'Insufficient stock to reserve')).toBe('errStockShort');
    expect(syncErrorKey(409, 'Stock changed since you opened it; check the new number and save again')).toBe('errStockChanged');
    expect(syncErrorKey(409, 'Farmer has not declared payment yet')).toBe('errNotPaidYet');
    expect(syncErrorKey(422, 'Wrong code')).toBe('wrongOtp');
    expect(syncErrorKey(429, 'Too many wrong code attempts')).toBe('errTooManyCodes');
    expect(syncErrorKey(422, 'Price above MRP')).toBe('errPriceAboveMrp');
    expect(syncErrorKey(409, 'Order state changed; please refresh')).toBe('errOrderChanged');
    expect(syncErrorKey(500, 'boom')).toBe('errorGeneric');
  });

  it('round-trips opening hours text', () => {
    expect(parseOpeningHours(openingHoursText(7, 21))).toEqual([7, 21]);
    expect(parseOpeningHours(openingHoursText(6, 24))).toEqual([6, 24]);
    expect(parseOpeningHours('8:00 AM – 8:00 PM')).toEqual([8, 20]);
    expect(parseOpeningHours('')).toEqual([8, 20]);
  });

  it('claim hours payload carries numeric open/close, not just display text (#434)', () => {
    // Before: claim sent only free-text hours, backend defaulted to 8-20
    // for the accept deadline whatever the owner typed.
    expect(claimHours(9, 21)).toEqual({
      openingHours: '9:00 AM – 9:00 PM', openHour: 9, closeHour: 21,
    });
    expect(claimHours(6, 24)).toEqual({
      openingHours: '6:00 AM – 12:00 AM', openHour: 6, closeHour: 24,
    });
  });

  it('does not call a half-typed licence expiry expired (#414)', () => {
    const now = new Date(2026, 11, 21, 12, 0);
    expect(expiryDateState('', now)).toBe('empty');
    expect(expiryDateState('2', now)).toBe('incomplete');
    expect(expiryDateState('2027-12-3', now)).toBe('incomplete');
    expect(expiryDateState('2027-12-31', now)).toBe('ok');
    expect(expiryDateState('2026-12-21', now)).toBe('ok'); // expires end of today
    expect(expiryDateState('2026-12-20', now)).toBe('expired');
    expect(expiryDateState('2020-01-01', now)).toBe('expired');
    // Impossible calendar dates are invalid, not expired, and never roll over.
    expect(expiryDateState('2027-02-30', now)).toBe('invalid');
    expect(expiryDateState('2027-13-01', now)).toBe('invalid');
    expect(expiryDateState('2027-00-10', now)).toBe('invalid');
    expect(expiryDateState('2028-02-29', now)).toBe('ok'); // leap day is real
  });

  it('rejects impossible licence expiry dates instead of rolling them over (#438)', () => {
    const now = new Date('2026-12-21T12:00:00');
    // JS Date rolls these into March/April, so the old refine passed them
    // and the backend 422'd with only a generic error shown.
    expect(expiryDateError('2027-02-30', now)).toBe('expiryInvalid');
    expect(expiryDateError('2027-02-29', now)).toBe('expiryInvalid'); // 2027 not a leap year
    expect(expiryDateError('2027-04-31', now)).toBe('expiryInvalid');
    expect(expiryDateError('2027-13-01', now)).toBe('expiryInvalid');
    expect(expiryDateError('2027-2-3', now)).toBe('expiryInvalid');
    expect(expiryDateError('', now)).toBe('expiryInvalid');
    // Real dates: past is expired (not a format error), today/future pass.
    expect(expiryDateError('2026-12-20', now)).toBe('licenceExpired');
    expect(expiryDateError('2026-12-21', now)).toBeNull();
    expect(expiryDateError('2028-02-29', now)).toBeNull(); // leap day
    expect(expiryDateError('2027-12-31', now)).toBeNull();
  });

  it('formats a typed expiry date', () => {
    expect(formatDateInput('20271231')).toBe('2027-12-31');
    expect(formatDateInput('2027-1')).toBe('2027-1');
  });

  it('sums paid sales per local day for the last 7 days, today last', () => {
    const now = new Date(2026, 11, 19, 15, 0); // Saturday
    const at = (daysBack: number, hour = 10) => new Date(2026, 11, 19 - daysBack, hour).toISOString();
    const days = salesByDay([
      order('a', 'paid', { itemTotalPaise: 50_000, createdAt: at(0) }),
      order('b', 'delivered', { itemTotalPaise: 20_000, createdAt: at(0, 7) }),
      order('c', 'collected', { itemTotalPaise: 30_000, createdAt: at(1) }),
      order('d', 'requested', { itemTotalPaise: 99_000, createdAt: at(1) }),
      order('e', 'cancelled' as Order['state'], { itemTotalPaise: 99_000, createdAt: at(2) }),
      order('f', 'ready', { itemTotalPaise: 10_000, createdAt: at(6) }),
      order('g', 'paid', { itemTotalPaise: 99_000, createdAt: at(7) }),
      order('h', 'paid', { itemTotalPaise: 5_000, createdAt: 'today 8:50 AM' }),
      order('i', 'paid', { itemTotalPaise: 99_000, createdAt: 'not a date' }),
    ], now);
    expect(days.map((d) => d.labelKey)).toEqual(['daySun', 'dayMon', 'dayTue', 'dayWed', 'dayThu', 'dayFri', 'todayShort']);
    expect(days.map((d) => d.paise)).toEqual([10_000, 0, 0, 0, 0, 30_000, 75_000]);
  });

  it('maps server sales days to chart labels without timezone shift (#357)', () => {
    // 2026-12-15 is a Tuesday; last server day is today.
    const days = serverWeekSales([
      { date: '2026-12-15', salesPaise: 10_000 },
      { date: '2026-12-20', salesPaise: 20_000 },
      { date: '2026-12-21', salesPaise: 30_000 },
      { date: 'not-a-date', salesPaise: 99_000 },
    ]);
    expect(days.map((d) => d.labelKey)).toEqual(['dayTue', 'daySun', 'todayShort']);
    expect(days.map((d) => d.paise)).toEqual([10_000, 20_000, 30_000]);
    expect(serverWeekSales([])).toEqual([]);
  });

  it('flags the chart only when a full page of orders stays inside the week', () => {
    const now = new Date(2026, 11, 19, 15, 0);
    const recent = Array.from({ length: 100 }, (_, i) => order(`r${i}`, 'paid', { createdAt: new Date(2026, 11, 18).toISOString() }));
    expect(salesWindowMayBeShort(recent, 100, now)).toBe(true);
    expect(salesWindowMayBeShort(recent.slice(0, 99), 100, now)).toBe(false);
    const reachesBack = [...recent.slice(0, 99), order('old', 'paid', { createdAt: new Date(2026, 11, 1).toISOString() })];
    expect(salesWindowMayBeShort(reachesBack, 100, now)).toBe(false);
  });
});

describe('actionsFirst (#255)', () => {
  it('puts the orders list first only when something waits on the shop', () => {
    const { actionsFirst } = jest.requireActual('./orders') as typeof import('./orders');
    expect(actionsFirst([])).toBe(false);
    expect(actionsFirst([{}])).toBe(true);
  });
});

describe('openSyncOutcome (#474)', () => {
  it('queued offline change is announced, not silently treated as applied', () => {
    const { openSyncOutcome } = jest.requireActual('./orders') as typeof import('./orders');
    expect(openSyncOutcome('queued')).toEqual({ revert: false, messageKey: 'queuedAction' });
    expect(openSyncOutcome('error')).toEqual({ revert: true, messageKey: 'errorGeneric' });
    expect(openSyncOutcome('ok')).toEqual({ revert: false, messageKey: null });
  });
});

describe('shopWaitingState (#422)', () => {
  it('tells a suspended shop it is paused, not waiting for approval', () => {
    const { shopWaitingState } = jest.requireActual('./orders') as typeof import('./orders');
    expect(shopWaitingState({ approved: false, status: 'suspended' })).toBe('suspended');
    expect(shopWaitingState({ approved: false, status: 'pending' })).toBe('pending');
    expect(shopWaitingState({ approved: false })).toBe('pending');
    expect(shopWaitingState({ approved: true, status: 'approved' })).toBe('approved');
    // A stale approved flag must not hide a suspension.
    expect(shopWaitingState({ approved: true, status: 'suspended' })).toBe('suspended');
  });
});

describe('waitingCheckErrorKey (#635)', () => {
  it('a failed arrival check is announced, not silent pending', () => {
    const { waitingCheckErrorKey } = jest.requireActual('./orders') as typeof import('./orders');
    expect(waitingCheckErrorKey({ network: true })).toBe('networkError');
    expect(waitingCheckErrorKey({ network: false, status: 500 })).toBe('errorGeneric');
    // No shop yet routes to claim instead of an error notice.
    expect(waitingCheckErrorKey({ network: false, status: 404 })).toBeNull();
  });
});
