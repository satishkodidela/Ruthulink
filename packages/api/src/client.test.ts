import {
  ApiError, api, fetchDeliveryFeeQuote, flushQueue, getToken, isQueued, normaliseDriver, normaliseOrder, normaliseShop, normaliseUploadVerification, onQueuedActionRejected,
  queueAction, queuedCount, registerOnUnauthorized, setToken, uploadFile, uploadFileWithVerification,
} from './client';
import { API_PATHS } from './generated';

describe('response mappers (live row shapes)', () => {
  it('maps an unclaimed directory shop with null licence/village/phone', () => {
    const shop = normaliseShop({
      id: 'uuid-1', name: 'Chandu Seeds', villageId: null, village_id: null,
      authorisationNo: '', authorisationExpiry: null, phone: '',
      openingHours: '8:00 AM – 8:00 PM', isOpen: true, status: 'pending',
      approved: false, claimed: false, mandal: 'Ananthagiri', address: 'Ananthagiri',
      locationPrecision: 'mandal', lat: 17.1, lng: 79.9, rating: null,
    });
    expect(shop?.status).toBe('pending');
    expect(shop?.approved).toBe(false);
    expect(shop?.claimed).toBe(false);
    expect(shop?.authorisationExpiry).toBeFalsy(); // null or '' = none on file
    expect(shop?.villageId).toBe('');
    expect(shop?.villageName).toBe('Ananthagiri');
    expect(shop?.upiId).toBe(''); // stripped on public rows
    expect(shop?.rating).toBeUndefined();
  });

  it('maps an order incl. shop_upi_id and snake_case item fields', () => {
    const order = normaliseOrder({
      id: 'uuid-2', farmer_name: 'F', shop_id: 's', shop_name: 'Shop',
      shop_upi_id: 'shop@okbank', fulfilment: 'pickup', state: 'awaiting_payment',
      items: [{ product_id: 'p', product_name: 'DAP', qty: 2, price_paise: 100, weight_kg: 50 }],
      item_total_paise: 200, delivery_fee_paise: 0, pickup_code: '1234',
      created_at: '2026-12-17T10:00:00Z', reject_reason: null,
    });
    expect(order?.shopUpiId).toBe('shop@okbank');
    expect(order?.items[0]).toEqual({ productId: 'p', productName: 'DAP', qty: 2, pricePaise: 100, weightKg: 50 });
    expect(order?.rejectReason).toBeUndefined();
  });
});

describe('generated API paths match backend routes', () => {
  it('includes password/Google auth and the public directory', () => {
    for (const p of ['/api/v1/auth/register', '/api/v1/auth/login', '/api/v1/auth/google',
      '/api/v1/shops/directory', '/api/v1/mandals', '/api/v1/admin/fee-rules/{rule_id}'] as const) {
      expect(API_PATHS).toContain(p);
    }
  });
});

describe('api() error handling', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; });

  it('parses FastAPI 422 detail lists into a readable message', async () => {
    globalThis.fetch = jest.fn(async () => new Response(
      JSON.stringify({ detail: [{ loc: ['body', 'name'], msg: 'Field required', type: 'missing' }] }),
      { status: 422, headers: { 'Content-Type': 'application/json' } },
    )) as unknown as typeof fetch;
    await expect(api('/admin/products/x', { method: 'PATCH', body: '{}' }))
      .rejects.toEqual(expect.objectContaining({ status: 422, message: 'Field required' }));
  });

  it('tolerates empty success bodies', async () => {
    globalThis.fetch = jest.fn(async () => new Response(null, { status: 204 })) as unknown as typeof fetch;
    await expect(api('/me', { method: 'DELETE' })).resolves.toBeNull();
  });

  it('flushQueue drops 4xx poison pills but keeps network failures', async () => {
    const before = queuedCount();
    queueAction({ path: '/orders/demo-id/accept', method: 'POST' });
    globalThis.fetch = jest.fn(async () => new Response(
      JSON.stringify({ detail: 'Order not found' }), { status: 404 },
    )) as unknown as typeof fetch;
    await flushQueue();
    expect(queuedCount()).toBe(before);
    expect(new ApiError(404, 'x').status).toBe(404);
  });

  it('flushQueue tells listeners about refused actions instead of losing them silently', async () => {
    queueAction({ path: '/orders/o-9/deliver', method: 'POST', body: { otp: '1111' } });
    expect(isQueued('/orders/o-9/deliver')).toBe(true);
    const heard: { path: string; status: number; message: string }[] = [];
    const off = onQueuedActionRejected((r) => heard.push({ path: r.action.path, status: r.status, message: r.message }));
    globalThis.fetch = jest.fn(async () => new Response(
      JSON.stringify({ detail: 'Wrong code' }), { status: 422 },
    )) as unknown as typeof fetch;
    await flushQueue();
    off();
    expect(heard).toEqual([{ path: '/orders/o-9/deliver', status: 422, message: 'Wrong code' }]);
    expect(isQueued('/orders/o-9/deliver')).toBe(false);
  });
});

describe('flushQueue and expired sign-in', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; });
  it('keeps actions after a 401 and stops replaying', async () => {
    queueAction({ path: '/orders/o-401/deliver', method: 'POST', body: { otp: '2222' } });
    queueAction({ path: '/orders/o-402/fee-received', method: 'POST', body: { method: 'upi' } });
    const heard: string[] = [];
    const off = onQueuedActionRejected((r) => heard.push(r.action.path));
    const fetchMock = jest.fn(async () => new Response(
      JSON.stringify({ detail: 'Token expired' }), { status: 401 },
    ));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    await flushQueue();
    off();
    expect(heard).toEqual([]);
    expect(isQueued('/orders/o-401/deliver')).toBe(true);
    expect(isQueued('/orders/o-402/fee-received')).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // Clean up so later tests see the same queue depth.
    globalThis.fetch = jest.fn(async () => new Response(
      JSON.stringify({ detail: 'gone' }), { status: 404 },
    )) as unknown as typeof fetch;
    await flushQueue();
    expect(isQueued('/orders/o-401/deliver')).toBe(false);
  });
});

describe('flushQueue ordering on transient failure (#229)', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; });
  it('stops replaying after a 500 so a dependent later action is not sent early and dropped', async () => {
    queueAction({ path: '/orders/o-229/accept', method: 'POST' });
    queueAction({ path: '/orders/o-229/ready', method: 'POST' });
    const heard: string[] = [];
    const off = onQueuedActionRejected((r) => heard.push(r.action.path));
    // First action hits a transient 500; if the ready action were sent next
    // the server would 409 it (order not accepted yet) and it would be
    // dropped as a poison pill.
    const fetchMock = jest.fn(async () => new Response(
      JSON.stringify({ detail: 'Internal server error' }), { status: 500 },
    ));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    await flushQueue();
    off();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(heard).toEqual([]);
    expect(isQueued('/orders/o-229/accept')).toBe(true);
    expect(isQueued('/orders/o-229/ready')).toBe(true);
    // Healthy again: both replay, in the original order.
    const sent: string[] = [];
    globalThis.fetch = jest.fn(async (url: unknown) => {
      sent.push(String(url));
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as unknown as typeof fetch;
    await flushQueue();
    expect(sent).toHaveLength(2);
    expect(sent[0]).toContain('/orders/o-229/accept');
    expect(sent[1]).toContain('/orders/o-229/ready');
    expect(isQueued('/orders/o-229/accept')).toBe(false);
    expect(isQueued('/orders/o-229/ready')).toBe(false);
  });
});

describe('driver logistics fields', () => {
  it('maps navigation pins, distance, capacity, reports and fee method', () => {
    const order = normaliseOrder({
      id: 'o', state: 'returning', fulfilment: 'delivery', items: [],
      shop_lat: 17.1, shop_lng: 78.4, drop_lat: 17.14, drop_lng: 78.44, distance_km: 6.1,
      capacity_fits: false, report_kind: 'farmer_unavailable', report_at: '2026-12-19T10:00:00Z',
      loaded_at: null, fee_received: true, fee_method: 'upi',
    });
    expect(order).toEqual(expect.objectContaining({
      state: 'returning', shopLat: 17.1, dropLng: 78.44, distanceKm: 6.1, capacityFits: false,
      reportKind: 'farmer_unavailable', feeReceived: true, feeMethod: 'upi',
    }));
    expect(order?.loadedAt).toBeUndefined();
    expect(normaliseOrder({ id: 's', delivery_slot: 'evening' })?.deliverySlot).toBe('evening');
    expect(normaliseOrder({ id: 's2', delivery_slot: 'midnight' })?.deliverySlot).toBeUndefined();
    expect(normaliseOrder({ id: 's3' })?.deliverySlot).toBeUndefined();
    // Missing pins stay missing (0,0 is the sea off Africa, not a village).
    const bare = normaliseOrder({ id: 'b', shop_lat: 0, shop_lng: null });
    expect(bare?.shopLat).toBeUndefined();
    expect(bare?.capacityFits).toBeUndefined();
    expect(bare?.remainingCapacityKg).toBeUndefined();
    expect(normaliseOrder({ id: 'r', remaining_capacity_kg: 420 })?.remainingCapacityKg).toBe(420);
    const done = normaliseOrder({
      id: 'd', delivered_at: '2026-12-19T12:00:00Z', handover_photo_url: '/api/v1/files/x',
      handover_location: { lat: 17.14, lng: 78.44 },
    });
    expect(done).toEqual(expect.objectContaining({
      deliveredAt: '2026-12-19T12:00:00Z', handoverPhotoUrl: '/api/v1/files/x', handoverLat: 17.14, handoverLng: 78.44,
    }));
    expect(normaliseOrder({ id: 'z', handover_location: { lat: 0, lng: 0 } })?.handoverLat).toBeUndefined();
    expect(normaliseOrder({ id: 'q', driver_rating: 4 })?.driverRating).toBe(4);
    expect(normaliseOrder({ id: 'q2', driver_rating: null })?.driverRating).toBeUndefined();
    const flagged = normaliseOrder({ id: 'f', address_flag: 'narrow_road',
      prior_address_flag: { kind: 'hard_to_find', note: 'Behind the school', at: '2026-12-01T10:00:00Z' } });
    expect(flagged?.addressFlag).toBe('narrow_road');
    expect(flagged?.priorAddressFlag).toEqual({ kind: 'hard_to_find', note: 'Behind the school', at: '2026-12-01T10:00:00Z' });
    expect(normaliseOrder({ id: 'g', prior_address_flag: null })?.priorAddressFlag).toBeUndefined();
    // A driver with no ratings has none, never a made-up default.
    expect(normaliseDriver({ id: 'd', rating: null, rating_count: 0 })?.rating).toBeUndefined();
    expect(normaliseDriver({ id: 'd', rating: 4.5, rating_count: 2 })).toEqual(
      expect.objectContaining({ rating: 4.5, ratingCount: 2 }));
  });
});

describe('onUnauthorized session-expiry hook (issue #25)', () => {
  const realFetch = globalThis.fetch;
  const unauthorized = () => new Response(
    JSON.stringify({ detail: 'Token expired' }), { status: 401 },
  );
  afterEach(() => {
    globalThis.fetch = realFetch;
    registerOnUnauthorized(null);
    setToken(null);
  });

  it('fires once and clears the token when a token-bearing request gets 401', async () => {
    const hook = jest.fn();
    registerOnUnauthorized(hook);
    setToken('expired-token-1');
    globalThis.fetch = jest.fn(async () => unauthorized()) as unknown as typeof fetch;
    await expect(api('/orders')).rejects.toEqual(expect.objectContaining({ status: 401 }));
    expect(hook).toHaveBeenCalledTimes(1);
    expect(getToken()).toBeNull();
    // A second 401 (now tokenless) must not fire again.
    await expect(api('/orders')).rejects.toEqual(expect.objectContaining({ status: 401 }));
    expect(hook).toHaveBeenCalledTimes(1);
  });

  it('does not fire for login/auth 401s (wrong password stays a form error)', async () => {
    const hook = jest.fn();
    registerOnUnauthorized(hook);
    setToken('some-token-2'); // even with a stale token attached
    globalThis.fetch = jest.fn(async () => unauthorized()) as unknown as typeof fetch;
    for (const path of ['/auth/login', '/auth/register', '/auth/google', '/auth/otp/verify']) {
      await expect(api(path, { method: 'POST', body: '{}' }))
        .rejects.toEqual(expect.objectContaining({ status: 401 }));
    }
    expect(hook).not.toHaveBeenCalled();
    expect(getToken()).toBe('some-token-2'); // untouched by auth failures
  });

  it('does not fire for tokenless 401s (guest hitting a private endpoint)', async () => {
    const hook = jest.fn();
    registerOnUnauthorized(hook);
    setToken(null);
    globalThis.fetch = jest.fn(async () => unauthorized()) as unknown as typeof fetch;
    await expect(api('/orders')).rejects.toEqual(expect.objectContaining({ status: 401 }));
    expect(hook).not.toHaveBeenCalled();
  });

  it('does not fire for non-401 errors, and a fresh token can fire again', async () => {
    const hook = jest.fn();
    registerOnUnauthorized(hook);
    setToken('token-3');
    globalThis.fetch = jest.fn(async () => new Response(
      JSON.stringify({ detail: 'Forbidden' }), { status: 403 },
    )) as unknown as typeof fetch;
    await expect(api('/orders')).rejects.toEqual(expect.objectContaining({ status: 403 }));
    expect(hook).not.toHaveBeenCalled();
    expect(getToken()).toBe('token-3');
    // After re-login with a new token, its expiry fires the hook again.
    globalThis.fetch = jest.fn(async () => unauthorized()) as unknown as typeof fetch;
    await expect(api('/orders')).rejects.toEqual(expect.objectContaining({ status: 401 }));
    expect(hook).toHaveBeenCalledTimes(1);
    setToken('token-4');
    await expect(api('/orders')).rejects.toEqual(expect.objectContaining({ status: 401 }));
    expect(hook).toHaveBeenCalledTimes(2);
  });

  it('flushQueue keeps queued actions on 401 and stops replaying until re-login', async () => {
    const hook = jest.fn();
    registerOnUnauthorized(hook);
    setToken('expired-token-6');
    const before = queuedCount();
    queueAction({ path: '/orders/demo-id/deliver', method: 'POST', body: { otp: '1234' } });
    queueAction({ path: '/orders/demo-id/fee-received', method: 'POST' });
    globalThis.fetch = jest.fn(async () => unauthorized()) as unknown as typeof fetch;
    await flushQueue();
    // Nothing dropped: both actions wait for the next sign-in.
    expect(queuedCount()).toBe(before + 2);
    expect(hook).toHaveBeenCalledTimes(1);
    // Clean up so later tests see the same queue depth.
    globalThis.fetch = jest.fn(async () => new Response(
      JSON.stringify({ detail: 'gone' }), { status: 404 },
    )) as unknown as typeof fetch;
    await flushQueue();
    expect(queuedCount()).toBe(before);
  });

  it('a stale in-flight 401 does not log out a session that already re-signed-in', async () => {
    const hook = jest.fn();
    registerOnUnauthorized(hook);
    setToken('old-token-5');
    globalThis.fetch = jest.fn(async () => {
      setToken('fresh-token-5'); // user signed in again while request flew
      return unauthorized();
    }) as unknown as typeof fetch;
    await expect(api('/orders')).rejects.toEqual(expect.objectContaining({ status: 401 }));
    expect(hook).not.toHaveBeenCalled();
    expect(getToken()).toBe('fresh-token-5');
  });
});

describe('fetchDeliveryFeeQuote (#118)', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; });

  it('posts shop/village/weight and maps the server fee', async () => {
    let sentBody = '';
    globalThis.fetch = jest.fn(async (_url: unknown, init?: RequestInit) => {
      sentBody = String(init?.body ?? '');
      return new Response(JSON.stringify({ fee_paise: 12300, feePaise: 12300, distance_km: 2.4 }),
        { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as unknown as typeof fetch;
    await expect(fetchDeliveryFeeQuote('shop-1', 'village-1', 90))
      .resolves.toEqual({ feePaise: 12300, distanceKm: 2.4 });
    expect(JSON.parse(sentBody)).toEqual({ shop_id: 'shop-1', village_id: 'village-1', weight_kg: 90 });
  });

  it('rejects a response with no fee instead of showing ₹0', async () => {
    globalThis.fetch = jest.fn(async () => new Response(
      JSON.stringify({ distance_km: 1 }), { status: 200, headers: { 'Content-Type': 'application/json' } },
    )) as unknown as typeof fetch;
    await expect(fetchDeliveryFeeQuote('shop-1')).rejects.toThrow('Unexpected fee quote');
  });
});

describe('upload purpose + verification (#656)', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; });

  function mockUpload(putBody: string, putStatus = 200) {
    const calls: Array<{ url: string; method: string; body?: string }> = [];
    globalThis.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push({ url: String(url), method, body: typeof init?.body === 'string' ? init.body : undefined });
      if (String(url).endsWith('/uploads') && method === 'POST') {
        return new Response(JSON.stringify({
          upload_url: '/api/v1/uploads/u1/content', file_url: '/api/v1/files/u1',
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (method === 'PUT') return new Response(putBody, { status: putStatus });
      return new Response('jpeg-bytes', { status: 200 }); // local file uri
    }) as unknown as typeof fetch;
    return calls;
  }

  it('sends purpose and parses the PUT verification', async () => {
    const calls = mockUpload(JSON.stringify({
      stored: true, bytes: 10, file_url: '/api/v1/files/u1',
      verification: {
        status: 'warn', score: 0.42, flags: ['blurry', 7], width: 800, height: 600,
        duplicate: false, purpose: 'shop_licence',
      },
    }));
    const result = await uploadFileWithVerification(
      { uri: 'file:///licence.jpg', name: 'licence.jpg', mimeType: 'image/jpeg' }, 'shop_licence',
    );
    expect(JSON.parse(calls[0]!.body!)).toEqual({
      filename: 'licence.jpg', content_type: 'image/jpeg', purpose: 'shop_licence',
    });
    expect(result).toEqual({
      url: '/api/v1/files/u1',
      verification: {
        status: 'warn', score: 0.42, flags: ['blurry'], width: 800, height: 600,
        duplicate: false, purpose: 'shop_licence', duplicateOfUploadId: null, verifiedAt: null,
      },
    });
  });

  it('defaults purpose to other and tolerates a non-JSON PUT body (old backend)', async () => {
    const calls = mockUpload('OK');
    await expect(uploadFile({ uri: 'file:///x.jpg', name: 'x.jpg', mimeType: 'image/jpeg' }))
      .resolves.toBe('/api/v1/files/u1');
    expect(JSON.parse(calls[0]!.body!).purpose).toBe('other');
  });

  it('returns null when the PUT fails', async () => {
    mockUpload('nope', 500);
    await expect(uploadFileWithVerification(
      { uri: 'file:///x.jpg', name: 'x.jpg', mimeType: 'image/jpeg' }, 'bill',
    )).resolves.toBeNull();
  });

  it('normaliseUploadVerification rejects junk and defaults unknown purpose', () => {
    expect(normaliseUploadVerification(null)).toBeNull();
    expect(normaliseUploadVerification({ status: 'great' })).toBeNull();
    expect(normaliseUploadVerification({
      status: 'manual_review', score: null, flags: 'x', width: null, height: null,
      duplicate: true, purpose: 'mystery', duplicate_of_upload_id: 'u0',
      verified_at: '2026-12-23T10:00:00Z',
    })).toEqual({
      status: 'manual_review', score: null, flags: [], width: null, height: null,
      duplicate: true, purpose: 'other', duplicateOfUploadId: 'u0',
      verifiedAt: '2026-12-23T10:00:00Z',
    });
  });

  it('parses verification on admin shop/driver/order rows (snake + camel + null)', () => {
    const check = {
      status: 'pass', score: 91, flags: [], width: 1200, height: 900,
      duplicate: false, purpose: 'shop_licence', duplicate_of_upload_id: null,
      verified_at: '2026-12-23T10:00:00Z',
    };
    const shop = normaliseShop({
      id: 's1', name: 'Shop', document_url: '/api/v1/files/d1', document_verification: check,
    });
    expect(shop?.documentUrl).toBe('/api/v1/files/d1');
    expect(shop?.documentVerification?.status).toBe('pass');
    expect(shop?.documentVerification?.verifiedAt).toBe('2026-12-23T10:00:00Z');
    expect(normaliseShop({ id: 's2', document_verification: null })?.documentVerification).toBeNull();
    expect(normaliseShop({ id: 's3' })?.documentVerification).toBeUndefined();

    const driver = normaliseDriver({
      id: 'd1', licenceVerification: { ...check, purpose: 'driver_licence', status: 'warn' },
    });
    expect(driver?.licenceVerification?.status).toBe('warn');

    const order = normaliseOrder({
      id: 'o1', state: 'delivered', items: [],
      bill_verification: check, loading_verification: null,
      handoverVerification: { ...check, purpose: 'handover', duplicate: true },
      loading_photo_url: '/api/v1/files/l1',
    });
    expect(order?.billVerification?.status).toBe('pass');
    expect(order?.loadingVerification).toBeNull();
    expect(order?.handoverVerification?.duplicate).toBe(true);
    expect(order?.loadingPhotoUrl).toBe('/api/v1/files/l1');
  });
});
