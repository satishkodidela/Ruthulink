import {
  fetchMyBagPhotos, normaliseBagPhoto, normaliseMyBagPhoto, normaliseStock, saveBagPhoto, uploadFile, uploadFileWithId,
} from './client';

const row = {
  id: 'b1', shopId: 's', productId: 'p', company: 'Coromandel', batchNo: null, printedPricePaise: 180000,
  takenAt: '2026-12-22T10:00:00Z', thumbUrl: '/api/v1/bag-photos/b1/thumb', frontUrl: '/api/v1/bag-photos/b1/front', labelUrl: null,
};

describe('bag photos (#803)', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; });
  const reply = (v: unknown) => {
    const f = jest.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify(v)));
    globalThis.fetch = f as unknown as typeof fetch;
    return f;
  };

  it('reads a photo with full addresses, and drops one missing what a farmer compares', () => {
    const photo = normaliseBagPhoto(row);
    expect(photo).toMatchObject({ company: 'Coromandel', batchNo: null, printedPricePaise: 180000, labelUrl: null });
    expect(photo?.frontUrl).toMatch(/^https?:\/\/.+\/api\/v1\/bag-photos\/b1\/front$/);
    expect(normaliseBagPhoto({ ...row, company: '' })).toBeNull();
    expect(normaliseBagPhoto({ ...row, printedPricePaise: 0 })).toBeNull();
    expect(normaliseBagPhoto(null)).toBeNull();
  });

  it('stock without a photo has none, also from an older server', () => {
    expect(normaliseStock({ productId: 'p', qty: 1 }).bagPhoto).toBeNull();
    expect(normaliseStock({ productId: 'p', qty: 1, bagPhoto: row }).bagPhoto?.id).toBe('b1');
  });

  it('never claims farmers see a photo in a state it does not know', () => {
    expect(normaliseMyBagPhoto({ ...row, state: 'live' })?.state).toBe('live');
    expect(normaliseMyBagPhoto({ ...row, state: 'something-new' })?.state).toBe('held');
    expect(normaliseMyBagPhoto({ ...row, state: 'hidden', hideReason: 'Blurred' })?.hideReason).toBe('Blurred');
  });

  it('lists my photos and survives an odd answer', async () => {
    reply([{ ...row, state: 'live' }, { id: 'broken' }]);
    expect((await fetchMyBagPhotos()).map((b) => b.id)).toEqual(['b1']);
    reply({ detail: 'x' });
    expect(await fetchMyBagPhotos()).toEqual([]);
  });

  it('says plainly that there is no batch number, or sends the one typed', async () => {
    const f = reply({ ...row, state: 'live' });
    const base = { uploadId: 'u1', labelUploadId: null, company: 'Coromandel', printedPricePaise: 180000 };
    await saveBagPhoto('p', { ...base, batchNo: null });
    await saveBagPhoto('p', { ...base, labelUploadId: 'u2', batchNo: 'B-1' });
    const bodies = f.mock.calls.map((c) => JSON.parse(String(c[1]?.body)));
    expect(bodies[0]).toEqual({ upload_id: 'u1', company: 'Coromandel', no_batch: true, printed_price_paise: 180000 });
    expect(bodies[1]).toEqual({ upload_id: 'u1', label_upload_id: 'u2', company: 'Coromandel', batch_no: 'B-1', printed_price_paise: 180000 });
  });

  it('uploads once and gives the id; uploadFile keeps giving the address', async () => {
    const file = { uri: 'file:///a.jpg', name: 'a.jpg', mimeType: 'image/jpeg' };
    reply({ id: 'u1', upload_url: '/api/v1/uploads/u1/content?token=t', file_url: '/api/v1/files/u1?token=t' });
    expect(await uploadFileWithId(file)).toEqual({ id: 'u1', url: '/api/v1/files/u1?token=t' });
    expect(await uploadFile(file)).toBe('/api/v1/files/u1?token=t');
  });
});
