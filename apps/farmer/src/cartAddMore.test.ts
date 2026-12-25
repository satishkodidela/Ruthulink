import { readFileSync } from 'fs';
import { join } from 'path';
import { cartAddMoreLabel, cartAddMoreTarget } from './cartAddMore';

// #788: cart "Add more items" pushed /home even though the cart is
// one-shop-only and cartShopId is known — the farmer had to find the
// shop again and risked a cart-switch clearing the cart.
describe('cart add-more target (#788)', () => {
  it('returns to the cart shop page when the shop is known', () => {
    expect(cartAddMoreTarget('shop-42')).toBe('/shop/shop-42');
  });

  it('falls back to All products, never Home or /shop/null', () => {
    expect(cartAddMoreTarget(null)).toBe('/products');
    expect(cartAddMoreTarget(undefined)).toBe('/products');
    expect(cartAddMoreTarget('  ')).toBe('/products');
  });

  it('names the shop in the label when known, generic otherwise', () => {
    expect(cartAddMoreLabel('Sri Sai Fertilisers')).toEqual({
      key: 'addMoreFromShop', shop: 'Sri Sai Fertilisers',
    });
    expect(cartAddMoreLabel('')).toEqual({ key: 'addMore' });
    expect(cartAddMoreLabel(null)).toEqual({ key: 'addMore' });
  });

  it('cart screen wires the button through the helper, not /home', () => {
    const cart = readFileSync(join(__dirname, '..', 'app', 'cart.tsx'), 'utf8');
    expect(cart).toContain('cartAddMoreTarget(cartShopId)');
    expect(cart).toContain('cartAddMoreLabel(cartShopName)');
    expect(cart).not.toContain("label={t('addMore')} icon=\"plus-circle-outline\" onPress={() => router.push('/home')}");
  });
});
