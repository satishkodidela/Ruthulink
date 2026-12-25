import { isUpiId } from '@rythulink/api';

export { isUpiId };

/**
 * Standard UPI payment link (NPCI "upi://pay" scheme) so the farmer's own
 * UPI app opens with the shop's id and the exact amount filled in (#138).
 * The app itself charges nothing; the UPI app handles the payment.
 */

/** "1234.50" from paise; UPI wants rupees with up to two decimals. */
export function upiAmount(paise: number): string {
  return (Math.round(paise) / 100).toFixed(2);
}

export interface UpiPayInput {
  upiId: string | undefined | null;
  payeeName: string;
  amountPaise: number;
  /** Shown in the farmer's UPI history, e.g. the order reference. */
  note: string;
}

/** The upi://pay link, or null when the shop's UPI id or amount isn't usable. */
export function upiPayUrl({ upiId, payeeName, amountPaise, note }: UpiPayInput): string | null {
  if (!isUpiId(upiId) || !Number.isFinite(amountPaise) || amountPaise <= 0) return null;
  const params: [string, string][] = [
    ['pa', upiId.trim()],
    ['pn', payeeName.trim().slice(0, 50)],
    ['am', upiAmount(amountPaise)],
    ['cu', 'INR'],
    ['tn', note.trim().slice(0, 50)],
  ];
  return `upi://pay?${params.filter(([, v]) => v !== '').map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')}`;
}
