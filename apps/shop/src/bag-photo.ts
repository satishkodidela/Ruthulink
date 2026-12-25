// Rules of the bag photo screen (#803), kept pure so they can be tested
// without a camera. The server checks everything again.
import { bagPhotoIsOld, type MyBagPhoto, type Product } from '@rythulink/api';
import type { TranslationKey } from '@rythulink/i18n';
import { paiseFromPriceText } from './price';
import { isPackUnit } from './unit-label';

/** Keys with a "...Pack" twin, for the products sold as packs (#494). */
type BagKey = 'bagShow' | 'bagFront' | 'bagCompanyAsk' | 'bagBatchBox' | 'bagNoBatchTick'
  | 'bagPrintedBox' | 'bagPriceTooHigh' | 'bagSaved';
export const bagKey = (key: BagKey, unit: string | undefined): TranslationKey =>
  (isPackUnit(unit) ? `${key}Pack` : key);

export interface BagForm {
  company: string; batchNo: string; noBatch: boolean; printedText: string;
}
export type BagField = 'company' | 'batch' | 'printed';

/** What still stops this form, per field; empty = ready to send. */
export function bagFormErrors(
  form: BagForm, product: Pick<Product, 'manufacturer' | 'unit'>, shopPricePaise: number,
): Partial<Record<BagField, TranslationKey>> {
  const errors: Partial<Record<BagField, TranslationKey>> = {};
  if (!product.manufacturer && form.company.trim().length < 2) errors.company = 'bagNeedCompany';
  if (!form.noBatch && !form.batchNo.trim()) errors.batch = 'bagNeedBatch';
  const printed = paiseFromPriceText(form.printedText);
  if (printed <= 0) errors.printed = 'enterPrice';
  else if (shopPricePaise > printed) errors.printed = bagKey('bagPriceTooHigh', product.unit);
  return errors;
}

/** Companies to offer for a plain name: makers of the same grade first, since
 *  a 28:28:0 bag most likely comes from a maker already listed with 28:28:0. */
export function companyChoices(products: Product[], product: Pick<Product, 'grade'>): string[] {
  const makers = (list: Product[]) => list.map((p) => p.manufacturer ?? '').filter(Boolean);
  const same = product.grade ? products.filter((p) => p.grade === product.grade) : [];
  return [...new Set([...makers(same).sort(), ...makers(products).sort()])];
}

export type BagPhotoLine = { key: TranslationKey; tone: 'ok' | 'warn' | 'info' };
/** One line in Stock about the photo farmers see, or why they don't. */
export function bagPhotoLine(photo: MyBagPhoto): BagPhotoLine {
  if (photo.state === 'live') {
    return bagPhotoIsOld(photo.takenAt) ? { key: 'bagOldShop', tone: 'warn' } : { key: 'bagSeen', tone: 'ok' };
  }
  if (photo.state === 'hidden') return { key: 'bagHidden', tone: 'warn' };
  return { key: 'bagHeld', tone: 'info' };
}

/** "Same batch?" is worth asking only when bags came in: more stock than
 *  before, of a product whose photo farmers can see (#814). */
export interface BatchQuestion { productId: string; photoId: string }
export function batchQuestions(
  saved: { productId: string; before: number; after: number }[], photos: MyBagPhoto[],
): BatchQuestion[] {
  return saved.flatMap(({ productId, before, after }) => {
    const live = photos.find((b) => b.productId === productId && b.state === 'live');
    return live && after > before ? [{ productId, photoId: live.id }] : [];
  });
}
/** A question is over once that photo is no longer the one farmers see. */
export const openBatchQuestions = (asked: BatchQuestion[], photos: MyBagPhoto[]) =>
  asked.filter((q) => photos.some((b) => b.id === q.photoId && b.state === 'live'));

/** Which message a refused save gets. The photo itself is the usual cause of
 *  a refusal once the form is valid; anything else is worth trying again. */
export function bagSaveErrorKey(status: number | undefined, message: string | undefined, unit?: string): TranslationKey {
  const m = (message ?? '').toLowerCase();
  if (m.includes('printed on the bag') && m.includes('above')) return bagKey('bagPriceTooHigh', unit);
  if (m.includes('in your stock first')) return 'bagStockFirst';
  if (status === 429) return 'errTooManyCodes';
  if (m.includes('at the same time')) return 'errorGeneric';
  if (status === 404 || status === 409 || status === 422) return 'bagNeedNewPhoto';
  return 'errorGeneric';
}
