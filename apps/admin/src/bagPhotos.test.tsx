import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { BagPhotoCard } from './BagPhotos';
import { bagWarnings, fetchBagPhotos, hideBagPhoto, hideProblem, mapBagPhoto, showBagPhoto } from './bagPhotos';

const row = {
  id: 'b1', shopName: 'Sri Sai', productName: 'NPK 28-28-0', company: 'Coromandel', batchNo: null,
  printedPricePaise: 180000, shopPricePaise: 176000, takenAt: '2026-12-22T10:00:00Z',
  thumbUrl: '/api/v1/bag-photos/b1/thumb?token=1.a', frontUrl: '/api/v1/bag-photos/b1/front?token=1.a', labelUrl: null,
  state: 'live', hideReason: null, unclear: false, sameAsShops: [],
};
const html = (over = {}) => renderToStaticMarkup(
  <BagPhotoCard photo={mapBagPhoto({ ...row, ...over })!} busy={false} onHide={() => undefined} onShow={() => undefined} />);

afterEach(() => { vi.unstubAllGlobals(); });

describe('bag photos page (#812)', () => {
  it('shows what the shop typed beside the photo, and never says verified', () => {
    const out = html();
    for (const part of ['Sri Sai', 'NPK 28-28-0', 'Coromandel', 'No batch number', '1,800', '1,760', 'Farmers see it', '/bag-photos/b1/thumb?token=1.a']) {
      expect(out).toContain(part);
    }
    expect(out).toContain('Hide from farmers');
    expect(out).not.toContain('Show to farmers');
    expect(out).not.toMatch(/verified|genuine|original/i);
  });
  it('offers only the steps that fit the state', () => {
    expect(html({ state: 'held' })).toMatch(/Show to farmers[\s\S]*Hide from farmers/);
    const hidden = html({ state: 'hidden', hideReason: 'copied' });
    expect(hidden).toContain('Hidden because: Same photo as another shop');
    expect(hidden).toContain('Show to farmers');
    expect(hidden).not.toContain('>Hide from farmers<');
    expect(html({ state: 'replaced' })).not.toContain('<button');
  });
  it('points out what to look at', () => {
    expect(bagWarnings(mapBagPhoto(row)!)).toEqual([]);
    expect(bagWarnings(mapBagPhoto({ ...row, unclear: true, sameAsShops: ['Raja'], shopPricePaise: 190000 })!))
      .toEqual(['Blurry or dark', 'Same photo as Raja', 'Shop price is above the printed price']);
  });
  it('needs a reason before hiding', () => {
    expect(hideProblem('', '')).not.toBe('');
    expect(hideProblem('other', ' x ')).not.toBe('');
    expect(hideProblem('other', 'Person in photo')).toBe('');
    expect(hideProblem('unreadable', '')).toBe('');
  });
  it('sends the reason, and passes on why the server refused', async () => {
    const calls: [string, RequestInit][] = [];
    let status = 200;
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      calls.push([url, init]);
      return new Response(JSON.stringify(status === 200 ? { ...row, state: 'hidden' } : { detail: 'The shop has a newer photo of this product' }), { status });
    });
    expect((await hideBagPhoto('b1', 'other', ' Person ')).data?.state).toBe('hidden');
    expect(calls[0]![0]).toMatch(/\/admin\/bag-photos\/b1\/hide$/);
    expect(JSON.parse(String(calls[0]![1].body))).toEqual({ reason: 'other', note: 'Person' });
    status = 409;
    expect((await showBagPhoto('b1')).error).toBe('The shop has a newer photo of this product');
    expect((await fetchBagPhotos(true, 0)).ok).toBe(false);
    expect(calls.at(-1)![0]).toMatch(/limit=50&offset=0&check=true$/);
  });
  it('skips a row it cannot understand', () => { expect(mapBagPhoto({ id: 'x', state: 'odd' })).toBeNull(); });
});
