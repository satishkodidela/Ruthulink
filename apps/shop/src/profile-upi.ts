import { UPI_PATTERN } from './orders';

export interface ShopUpiDraft {
  /** Draft is a different handle from the saved one (case aside). */
  changed: boolean;
  /** Show the re-type field: a valid new handle is being set. */
  needsConfirm: boolean;
  /** Re-typed value matches the new handle (trimmed, case aside). */
  matches: boolean;
  /** Save must wait until the re-type matches. */
  blocksSave: boolean;
  /** Re-type was typed but differs — show the mismatch error. */
  showMismatch: boolean;
}

/**
 * Profile UPI change guard (#755, slice of #727). Farmer payments go
 * straight to this ID and the platform never holds money, so one typo
 * in a changed UPI ID silently sends every payment elsewhere with no
 * recovery path. A changed (valid) handle must be typed twice before
 * Save enables; an unchanged handle never asks, so hours/phone-only
 * saves are unaffected. UPI handles are case-insensitive, so case-only
 * differences are the same handle.
 */
export function shopUpiDraft(
  savedUpi: string | null | undefined,
  draft: string,
  confirm: string,
): ShopUpiDraft {
  const next = draft.trim();
  const changed = next.toLowerCase() !== (savedUpi ?? '').trim().toLowerCase();
  const needsConfirm = changed && UPI_PATTERN.test(next);
  const matches = needsConfirm
    && confirm.trim().toLowerCase() === next.toLowerCase();
  return {
    changed,
    needsConfirm,
    matches,
    blocksSave: needsConfirm && !matches,
    showMismatch: needsConfirm && confirm.trim().length > 0 && !matches,
  };
}
