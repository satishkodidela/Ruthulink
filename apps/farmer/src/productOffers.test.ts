import { chooseOffer, noOrderableOffer, offerOrderable } from './productOffers';

const offer = (id: string, isOpen: boolean, qty = 10, pricePaise = 10000, outOfStock = false) => ({
  shop: { id, isOpen },
  stock: { outOfStock, qty, pricePaise },
});

describe('product page offer choice (#404)', () => {
  it('never auto-chooses a closed shop, even when it is first and in stock', () => {
    const closed = offer('closed', false);
    const open = offer('open', true);
    expect(chooseOffer([closed, open], null)?.shop.id).toBe('open');
  });

  it('tapping a closed shop does not enable Add when no open offer exists', () => {
    const closed = offer('closed', false);
    expect(chooseOffer([closed], 'closed')).toBeUndefined();
    expect(chooseOffer([closed], null)).toBeUndefined();
  });

  it('selected closed shop falls back to first open in-stock offer', () => {
    const closed = offer('closed', false);
    const open = offer('open', true);
    expect(chooseOffer([closed, open], 'closed')?.shop.id).toBe('open');
  });

  it('keeps open selection and out-of-stock fallback behaviour', () => {
    const a = offer('a', true);
    const b = offer('b', true);
    const empty = offer('empty', true, 0);
    expect(chooseOffer([a, b], 'b')?.shop.id).toBe('b');
    expect(chooseOffer([empty, a], 'empty')?.shop.id).toBe('a');
    expect(offerOrderable(offer('x', true, 5, 0))).toBe(false);
    expect(offerOrderable(offer('x', true, 5, 100, true))).toBe(false);
  });
});

describe('no orderable offer (#782)', () => {
  it('is true when offers exist but all are closed / out of stock / unpriced', () => {
    expect(noOrderableOffer([offer('a', false), offer('b', true, 0)])).toBe(true);
    expect(noOrderableOffer([offer('a', true, 5, 0)])).toBe(true);
    expect(noOrderableOffer([offer('a', true, 5, 100, true)])).toBe(true);
  });

  it('is false with no offers at all (that state has its own empty copy)', () => {
    expect(noOrderableOffer([])).toBe(false);
  });

  it('is false when any offer can take the order', () => {
    expect(noOrderableOffer([offer('a', false), offer('b', true)])).toBe(false);
  });
});
