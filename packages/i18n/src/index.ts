import { create } from 'zustand';
import { en, type TranslationKey } from './en';
import { te } from './te';
export { en, te };
export type { TranslationKey };
export type Lang = 'en' | 'te';
const dicts: Record<Lang, Record<TranslationKey, string>> = { en, te };

function initialLang(): Lang {
  // Web deep link ?lang=te (used for screenshots / sharing); native defaults en.
  try {
    const g = globalThis as { location?: { search?: string }; localStorage?: Storage };
    const q = g.location?.search ?? '';
    const m = /[?&]lang=(te|en)/.exec(q);
    if (m) return m[1] as Lang;
    const saved = g.localStorage?.getItem('rythulink.lang');
    if (saved === 'te' || saved === 'en') return saved;
  } catch { /* ignore */ }
  return 'en';
}

interface LangState { lang: Lang; setLang: (l: Lang) => void; }
export const useLangStore = create<LangState>((set) => ({
  lang: initialLang(),
  setLang: (lang) => {
    try { (globalThis as { localStorage?: Storage }).localStorage?.setItem('rythulink.lang', lang); } catch { /* ignore */ }
    set({ lang });
  },
}));

/** Apply a persisted native language choice (secure-store) at launch. */
export function hydrateLang(value: string | null | undefined) {
  if (value === 'te' || value === 'en') useLangStore.setState({ lang: value });
}

export function translate(lang: Lang, key: TranslationKey, params?: Record<string, string | number>): string {
  let s = dicts[lang]?.[key] ?? en[key] ?? key;
  if (params) for (const [k, v] of Object.entries(params)) s = s.split(`{${k}}`).join(String(v));
  return s;
}
/** #139: preset reasons a shop can give when rejecting, sent as stable
 *  codes so the farmer reads them in their own language. */
export const REJECT_REASON_KEYS = {
  out_of_stock: 'rejectReasonOutOfStock',
  shop_closed: 'rejectReasonClosed',
  not_in_time: 'rejectReasonNotInTime',
  // Cancelling after accepting (#710).
  damaged: 'rejectReasonDamaged',
  farmer_asked: 'rejectReasonFarmerAsked',
  payment_not_received: 'rejectReasonNoPayment',
} as const satisfies Record<string, TranslationKey>;
export type RejectReasonCode = keyof typeof REJECT_REASON_KEYS;

/** The code for a preset label in either language, else null (free text). */
export function rejectReasonCode(text: string): RejectReasonCode | null {
  const t = text.trim();
  for (const [code, key] of Object.entries(REJECT_REASON_KEYS)) {
    if (t === code || t === en[key] || t === dicts.te[key]) return code as RejectReasonCode;
  }
  return null;
}

/** A stored reject reason as the reader should see it: preset codes (and
 *  older orders that stored a preset label in either language) in `lang`,
 *  free text as the shop wrote it. */
export function rejectReasonText(lang: Lang, reason: string | null | undefined): string {
  if (!reason) return '';
  const code = rejectReasonCode(reason);
  return code ? translate(lang, REJECT_REASON_KEYS[code]) : reason.trim();
}

/** Why a bag photo is hidden (#812): a code from the admin page, or the
 *  admin's own words. */
export function bagHideReasonText(lang: Lang, reason: string | null | undefined): string {
  const keys: Record<string, TranslationKey> = {
    unreadable: 'bagHideUnreadable', wrong_product: 'bagHideWrongProduct', copied: 'bagHideCopied',
  };
  const key = keys[reason ?? ''];
  return key ? translate(lang, key) : (reason ?? '').trim().replace(/\.+$/, '');
}

/** A complaint as the reader should see it: the one the server opens by
 *  itself is a code (#710), anything else is the farmer's own words. */
export function disputeReasonText(lang: Lang, reason: string | null | undefined): string {
  return reason === 'payment_not_checked' ? translate(lang, 'disputePaymentNotChecked') : (reason ?? '').trim();
}

/**
 * Localise time strings: live ISO timestamps ("2026-12-17T10:30:00Z") are
 * formatted for the language; demo strings ("today 8:30 AM") are translated
 * word-wise. Empty/invalid values render as '' instead of "Invalid Date".
 */
export function localiseTime(lang: Lang, value: string | null | undefined): string {
  if (!value) return '';
  if (/^\d{4}-\d{2}-\d{2}T/.test(value)) {
    const d = new Date(value);
    if (Number.isFinite(d.getTime())) {
      try {
        return d.toLocaleString(lang === 'te' ? 'te-IN' : 'en-IN', {
          day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit',
        });
      } catch { return value; }
    }
    return '';
  }
  if (lang === 'en') return value;
  return value
    .replace(/\btoday\b/g, translate(lang, 'todayLabel'))
    .replace(/\byesterday\b/g, translate(lang, 'yesterdayLabel'))
    .replace(/\bjust now\b/g, translate(lang, 'justNow'))
    .replace(/\bAM\b/g, translate(lang, 'amLabel'))
    .replace(/\bPM\b/g, translate(lang, 'pmLabel'));
}

/** "22 Dec": the day a photo was taken, where the hour says nothing. */
export function localiseDay(lang: Lang, value: string | null | undefined): string {
  const d = new Date(value ?? '');
  if (!value || !Number.isFinite(d.getTime())) return '';
  try {
    return d.toLocaleDateString(lang === 'te' ? 'te-IN' : 'en-IN', { day: 'numeric', month: 'short' });
  } catch { return value.slice(0, 10); }
}

export interface SupportContactLike {
  phone?: string | null;
  officer?: string | null;
  email?: string | null;
}

/**
 * Support/grievance copy for whatever contact is actually configured
 * (#628). Unconfigured (all null/blank) reads as "being set up" — never a
 * fake phone/email/officer and never an empty {placeholder}. Partial
 * config (e.g. email only, once #4 lands) shows only that channel.
 */
export function supportCopy(lang: Lang, support: SupportContactLike): string {
  const phone = support.phone?.trim() || null;
  const officer = support.officer?.trim() || null;
  const email = support.email?.trim() || null;
  if (!phone && !officer && !email) return translate(lang, 'supportUnavailable');
  const parts: string[] = [];
  if (phone) parts.push(translate(lang, 'supportCallBody', { phone }));
  if (officer) parts.push(translate(lang, 'supportOfficerBody', { officer }));
  if (email) parts.push(translate(lang, 'supportEmailBody', { email }));
  if (phone || email) parts.push(translate(lang, 'supportReplyBody'));
  return parts.join(' ');
}

export function useT() {
  const lang = useLangStore((s) => s.lang);
  return { lang, t: (key: TranslationKey, params?: Record<string, string | number>) => translate(lang, key, params) };
}
