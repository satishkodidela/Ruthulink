import type { MyBagPhoto, Product } from '@rythulink/api';
import { en, te } from '@rythulink/i18n';
import {
  bagFormErrors, bagKey, bagPhotoLine, bagSaveErrorKey, batchQuestions, companyChoices, openBatchQuestions,
} from './bag-photo';
import { syncErrorKey } from './orders';

const p = (over: Partial<Product>) => ({ manufacturer: '', grade: '', unit: 'bag', ...over }) as Product;
const ok = { company: 'Coromandel', batchNo: 'B-1', noBatch: false, printedText: '1800' };

describe('bag photo form (#803)', () => {
  it('needs a company, a batch answer and a printed price', () => {
    expect(bagFormErrors(ok, p({}), 176000)).toEqual({});
    expect(bagFormErrors({ company: ' ', batchNo: ' ', noBatch: false, printedText: '' }, p({}), 176000))
      .toEqual({ company: 'bagNeedCompany', batch: 'bagNeedBatch', printed: 'enterPrice' });
    expect(bagFormErrors({ ...ok, batchNo: '', noBatch: true }, p({}), 176000)).toEqual({});
  });
  it('does not ask a branded product for its company', () => {
    expect(bagFormErrors({ ...ok, company: '' }, p({ manufacturer: 'IFFCO' }), 1)).toEqual({});
  });
  it('catches a shop price above the printed one before sending, equal is fine', () => {
    expect(bagFormErrors(ok, p({}), 180000)).toEqual({});
    expect(bagFormErrors(ok, p({}), 180001).printed).toBe('bagPriceTooHigh');
    expect(bagFormErrors(ok, p({ unit: 'pack' }), 180001).printed).toBe('bagPriceTooHighPack');
  });
  it('offers makers of the same grade first, each once', () => {
    const list = [p({ manufacturer: 'Yara', grade: '19:19:19' }), p({ manufacturer: 'Paradeep', grade: '28:28:0' }),
      p({ manufacturer: 'Coromandel', grade: '28:28:0' }), p({ manufacturer: 'Coromandel', grade: '19:19:19' }), p({})];
    expect(companyChoices(list, p({ grade: '28:28:0' }))).toEqual(['Coromandel', 'Paradeep', 'Yara']);
    expect(companyChoices(list, p({}))).toEqual(['Coromandel', 'Paradeep', 'Yara']);
  });
  it('says farmers see a photo only when they do', () => {
    const line = (state: MyBagPhoto['state']) => bagPhotoLine({ state, takenAt: new Date().toISOString() } as MyBagPhoto).key;
    expect(line('live')).toBe('bagSeen');
    expect(line('hidden')).toBe('bagHidden');
    expect(line('held')).toBe('bagHeld');
    expect(bagPhotoLine({ state: 'live', takenAt: '2020-01-01T00:00:00Z' } as MyBagPhoto).key).toBe('bagOldShop');
  });
  it('asks "same batch?" only when bags came in and farmers see a photo (#814)', () => {
    const photos = [{ id: 'a', productId: 'x', state: 'live' }, { id: 'b', productId: 'y', state: 'hidden' }] as MyBagPhoto[];
    const ask = (productId: string, before: number, after: number) => batchQuestions([{ productId, before, after }], photos);
    expect(ask('x', 5, 9)).toEqual([{ productId: 'x', photoId: 'a' }]);
    expect(ask('x', 9, 5)).toEqual([]); // sold some
    expect(ask('x', 5, 5)).toEqual([]); // only the price changed
    expect(ask('y', 5, 9)).toEqual([]);
    expect(ask('z', 5, 9)).toEqual([]);
    const q = ask('x', 5, 9);
    expect(openBatchQuestions(q, photos)).toEqual(q);
    expect(openBatchQuestions(q, [{ id: 'a2', productId: 'x', state: 'live' }] as MyBagPhoto[])).toEqual([]);
  });
  it('explains a refused save, and never blames the photo for a network fault', () => {
    expect(bagSaveErrorKey(422, 'Take a new photo of the bag')).toBe('bagNeedNewPhoto');
    expect(bagSaveErrorKey(422, 'Price above the price printed on the bag (180000 paise)')).toBe('bagPriceTooHigh');
    expect(bagSaveErrorKey(422, 'Save this product in your stock first')).toBe('bagStockFirst');
    expect(bagSaveErrorKey(409, 'Another photo was saved at the same time. Please check and try again')).toBe('errorGeneric');
    expect(bagSaveErrorKey(503, 'Could not save the photo right now.')).toBe('errorGeneric');
    expect(bagSaveErrorKey(undefined, undefined)).toBe('errorGeneric');
    expect(syncErrorKey(422, 'Price above the price printed on the bag (180000 paise)')).toBe('errPriceAbovePrinted');
  });
  it('uses pack words for packs, and never promises the product is genuine', () => {
    expect(en[bagKey('bagShow', 'pack')]).toContain('pack');
    expect(te[bagKey('bagShow', 'pack')]).not.toContain('బస్తా');
    const words = Object.entries(en).filter(([k]) => k.startsWith('bag')).map(([, v]) => v).join(' ');
    expect(words).not.toMatch(/genuine|original|verified|guarantee/i);
  });
});
