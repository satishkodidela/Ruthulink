// Data for the Bag photos page (#812).
import { adminGet, adminPost, fileLink, type AdminResult } from './api';

export type BagState = 'live' | 'replaced' | 'held' | 'hidden';
export interface AdminBagPhoto {
  id: string; shopName: string; productName: string; company: string; batchNo: string | null;
  printedPricePaise: number; shopPricePaise: number | null; takenAt: string;
  thumbUrl: string | null; frontUrl: string | null; labelUrl: string | null;
  state: BagState; hideReason: string | null; unclear: boolean; sameAsShops: string[];
}

export const BAG_PAGE = 50;
export const HIDE_REASONS = [
  { code: 'unreadable', label: "Can't read it" },
  { code: 'wrong_product', label: 'Not this product' },
  { code: 'copied', label: 'Same photo as another shop' },
  { code: 'other', label: 'Other' },
] as const;
export type HideReason = (typeof HIDE_REASONS)[number]['code'];

const text = (v: unknown) => (typeof v === 'string' ? v : '');

export function mapBagPhoto(raw: unknown): AdminBagPhoto | null {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const id = text(r.id);
  const state = (['live', 'replaced', 'held', 'hidden'] as const).find((s) => s === r.state);
  if (!id || !state) return null;
  return {
    id, state, shopName: text(r.shopName), productName: text(r.productName), company: text(r.company),
    batchNo: text(r.batchNo) || null, printedPricePaise: Number(r.printedPricePaise) || 0,
    shopPricePaise: typeof r.shopPricePaise === 'number' ? r.shopPricePaise : null,
    takenAt: text(r.takenAt), thumbUrl: fileLink(text(r.thumbUrl)), frontUrl: fileLink(text(r.frontUrl)),
    labelUrl: fileLink(text(r.labelUrl)), hideReason: text(r.hideReason) || null, unclear: Boolean(r.unclear),
    sameAsShops: Array.isArray(r.sameAsShops) ? r.sameAsShops.map(text).filter(Boolean) : [],
  };
}

/** What deserves a second look, in plain words. */
export function bagWarnings(b: AdminBagPhoto): string[] {
  return [
    b.unclear ? 'Blurry or dark' : '',
    b.sameAsShops.length ? `Same photo as ${b.sameAsShops.join(', ')}` : '',
    b.shopPricePaise !== null && b.state === 'live' && b.shopPricePaise > b.printedPricePaise
      ? 'Shop price is above the printed price' : '',
  ].filter(Boolean);
}

/** '' when it can be sent, else what is missing. */
export const hideProblem = (reason: HideReason | '', note: string): string =>
  !reason ? 'Choose a reason.' : reason === 'other' && note.trim().length < 3 ? 'Write the reason for the shop.' : '';

export const hideReasonLabel = (reason: string): string =>
  HIDE_REASONS.find((r) => r.code === reason)?.label ?? reason;

const one = (res: AdminResult<unknown>): AdminResult<AdminBagPhoto> => {
  const photo = res.ok ? mapBagPhoto(res.data) : null;
  if (photo) return { ok: true, status: res.status, data: photo };
  return { ok: false, status: res.status, error: res.error ?? 'Unexpected answer from the server.' };
};

export async function fetchBagPhotos(check: boolean, offset: number): Promise<AdminResult<AdminBagPhoto[]>> {
  const res = await adminGet<unknown>(`/admin/bag-photos?limit=${BAG_PAGE}&offset=${offset}${check ? '&check=true' : ''}`);
  if (!res.ok || !Array.isArray(res.data)) return { ok: false, status: res.status, error: res.error };
  return { ok: true, status: res.status, data: res.data.map(mapBagPhoto).filter((b): b is AdminBagPhoto => b !== null) };
}
export const hideBagPhoto = async (id: string, reason: HideReason, note: string) =>
  one(await adminPost(`/admin/bag-photos/${id}/hide`, { reason, ...(reason === 'other' ? { note: note.trim() } : {}) }));
export const showBagPhoto = async (id: string) => one(await adminPost(`/admin/bag-photos/${id}/show`));
