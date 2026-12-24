import { shopUpiDraft } from './profile-upi';

describe('shopUpiDraft (#755)', () => {
  it('unchanged UPI needs no re-type and does not block an hours/phone save', () => {
    expect(shopUpiDraft('shop@okbank', 'shop@okbank', '')).toEqual({
      changed: false, needsConfirm: false, matches: false,
      blocksSave: false, showMismatch: false,
    });
  });

  it('case-only difference is the same handle — no re-type needed', () => {
    expect(shopUpiDraft('Shop@OkBank', 'shop@okbank', '').needsConfirm).toBe(false);
  });

  it('changed UPI with empty confirm blocks save, without a mismatch error yet', () => {
    expect(shopUpiDraft('old@okbank', 'new@okbank', '')).toEqual({
      changed: true, needsConfirm: true, matches: false,
      blocksSave: true, showMismatch: false,
    });
  });

  it('typo in the re-typed UPI blocks save and shows the mismatch', () => {
    const draft = shopUpiDraft('old@okbank', 'newshop@okbank', 'newshpo@okbank');
    expect(draft.blocksSave).toBe(true);
    expect(draft.showMismatch).toBe(true);
    expect(draft.matches).toBe(false);
  });

  it('matching re-type (spaces/case aside) unblocks save', () => {
    const draft = shopUpiDraft('old@okbank', 'newshop@okbank', '  NewShop@OkBank ');
    expect(draft.matches).toBe(true);
    expect(draft.blocksSave).toBe(false);
    expect(draft.showMismatch).toBe(false);
  });

  it('invalid or empty new UPI does not ask for a re-type (format error covers it)', () => {
    expect(shopUpiDraft('old@okbank', 'not-a-upi', '').needsConfirm).toBe(false);
    expect(shopUpiDraft('old@okbank', '', '').needsConfirm).toBe(false);
  });

  it('reverting to the saved UPI clears the confirm requirement', () => {
    expect(shopUpiDraft('old@okbank', 'old@okbank', 'something@okbank').blocksSave)
      .toBe(false);
  });
});
