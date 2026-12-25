import { readFileSync } from 'fs';
import { join } from 'path';

// Audit defect 12 (2026-12-20): duplicate/wrong screen copy.
// Source guards: these screens are route components with router/session
// dependencies, so assert the copy wiring directly like packages/ui does.
const profile = readFileSync(join(__dirname, '..', 'app', 'profile.tsx'), 'utf8');
const orders = readFileSync(join(__dirname, '..', 'app', 'orders.tsx'), 'utf8');
const home = readFileSync(join(__dirname, '..', 'app', 'home.tsx'), 'utf8');
const shopPage = readFileSync(join(__dirname, '..', 'app', 'shop', '[id].tsx'), 'utf8');
const checkout = readFileSync(join(__dirname, '..', 'app', 'checkout.tsx'), 'utf8');

describe('farmer screen copy (audit defect 12)', () => {
  it('guest Profile says guestTitle once (card), not again in the header', () => {
    expect(profile.match(/t\('guestTitle'\)/g)).toHaveLength(1);
    // #563: nameless logged-in farmers also get the plain title.
    expect(profile).toContain("guest || !greetingName ? t('profileTitle')");
  });

  it('Orders header does not carry home subtitle copy', () => {
    expect(orders).not.toContain("t('farmerHomeSub')");
    expect(orders).toContain("title={t('orderHistory')}");
  });

  // #464: directoryShops.length is the district-wide directory total, so
  // pairing it with "shops near you" told a far-away farmer hundreds of
  // shops were near him. The caption must state the total plainly.
  it('Home shop caption does not call the whole directory "near you"', () => {
    expect(home).not.toContain("t('shopsNearYou')");
    expect(home).toContain("t('shopsCount', { count: directoryShops.length })");
  });

  // #386: empty-stock shop page showed Call shop twice (sticky bottom bar
  // plus empty-state button) and All products routed to /home.
  it('shop page has one Call shop action and All products goes to /products', () => {
    expect(shopPage.match(/t\('callShop'\)/g)).toHaveLength(1);
    expect(shopPage).toContain("label={t('allProducts')}");
    expect(shopPage).toContain("router.push('/products')");
    expect(shopPage).not.toContain("router.push('/home')");
  });

  // #384: empty-cart checkout must not render the order form under the
  // empty state (fulfilment/address/₹0 bill for an order that does not exist).
  it('Checkout hides the order form and bottom bar when the cart is empty', () => {
    expect(checkout).toContain('const showEmptyCart = cart.length === 0');
    expect(checkout).toContain('bottom={cart.length === 0 ? undefined : (');
    expect(checkout).toContain('{showEmptyCart ? (');
    expect(checkout).toContain(') : cart.length === 0 ? null : (');
    // Success overlays stay outside the guard so placed/queued still show.
    expect(checkout.indexOf('<SuccessOverlay')).toBeGreaterThan(
      checkout.indexOf("t('reservedNote')"),
    );
  });

  // #794: empty-cart Checkout's one action said "All products" but routed
  // to /home (same label/destination mismatch fixed on the shop page in
  // #386). It must land on /products like Cart/Orders, via replace so Back
  // does not return to the empty checkout.
  it('empty-cart Checkout All products goes to /products, not Home', () => {
    expect(checkout).toContain(
      "<PrimaryButton label={t('allProducts')} icon=\"apps\" onPress={() => router.replace('/products')} />",
    );
    expect(checkout).not.toContain("router.replace('/home')");
  });
});

const productPage = readFileSync(join(__dirname, '..', 'app', 'product', '[id].tsx'), 'utf8');

describe('urea product page (#382)', () => {
  it('compare-prices section is hidden for availability-only products', () => {
    // Offers query is disabled for urea, so an unconditional section always
    // renders the no-shops empty state and contradicts availability-only.
    expect(productPage).toContain("{!product.availabilityOnly ? (\n        <>\n          <SectionHeader title={t('comparePrices')} />");
  });

  // #740 (#722 part 2): urea page ended at the availability notice with no
  // onward action. It must offer Nearby shops (directory has call actions)
  // while staying availability-only — no offers/add-to-cart for urea.
  it('availability-only page offers a Nearby shops next step', () => {
    expect(productPage).toContain("{product.availabilityOnly ? (\n        <>\n          <Notice icon=\"information-outline\">{t('ureaAvailabilityOnly')}</Notice>");
    expect(productPage).toContain("<SecondaryButton label={t('nearbyShops')} icon=\"storefront-outline\"\n            onPress={() => router.push('/shops')} />");
  });

  // #769 (#722 part 2 follow-up): nearest directory shops + call-to-check
  // inline on the urea page, still never orderable.
  it('shows nearest shops inline with call-to-check, no order action', () => {
    expect(productPage).toContain('nearbyRealShops(session).slice(0, 3)');
    expect(productPage).toContain("t('ureaCallToCheck')");
    expect(productPage).toContain('ureaShops.map((shop, i)');
    expect(productPage).toContain("shop.phone ? (");
    expect(productPage).toContain("t('phoneNotListed')");
    // No order-here/status badge (would imply urea is orderable), and the
    // offers query + bottom add-to-cart bar stay off for urea.
    expect(productPage).not.toContain('shopStatusBadge');
    expect(productPage).toContain('enabled: Boolean(product) && !product?.availabilityOnly');
    expect(productPage).toContain('bottom={product.availabilityOnly ? undefined : (');
  });
});

const cart = readFileSync(join(__dirname, '..', 'app', 'cart.tsx'), 'utf8');

describe('cart stock-cap caption (#587)', () => {
  it('uses unit-aware low-stock wording, not hard-coded bags', () => {
    // #494 made the cart price line say "per pack" for pack products, but
    // the #428 stock-cap caption still hard-coded t('lowStock') =
    // "Only {count} bags left", contradicting the line above it.
    expect(cart).not.toContain("t('lowStock',");
    expect(cart).toContain('t(unitLabelKeys(product?.unit).lowStock, { count: cartLineMaxQty(l) })');
  });
});
