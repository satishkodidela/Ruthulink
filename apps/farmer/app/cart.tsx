import React, { useState } from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';
import { AppText,
  Screen, AppHeader, Card, Title, Body, PrimaryButton, SecondaryButton,
  Stepper, EmptyState, Notice, Row, Caption, BottomActionBar, ProductArt, SavingsBadge, tokens,
} from '@rythulink/ui';
import { useT } from '@rythulink/i18n';
import { DEMO_MODE, demoProducts, rupees, useCatalogue } from '@rythulink/api';
import {
  useFarmer, cartLineDisplayName, cartLineMaxQty, cartTotalPaise,
  cartLineWeightKg, knownCartWeightKg, type CartLine,
} from '../src/store';
import { pastelFor, seedFor } from '../src/visuals';
import { unitLabelKeys } from '../src/unitLabel';
import { cartAddMoreLabel, cartAddMoreTarget } from '../src/cartAddMore';

export default function Cart() {
  const { t, lang } = useT();
  const router = useRouter();
  const catalogue = useCatalogue((s) => s.products);
  const { cart, cartShopId, cartShopName, setQty, restoreCartLine } = useFarmer();
  // Lines removed via the stepper, kept so an accidental − tap at qty 1 is
  // reversible (#347) instead of silently losing the item (and the shop).
  // A list, not one slot (#545): removing a second line must not destroy
  // the first line's Undo. One entry per product — re-removing replaces it.
  const [removed, setRemoved] = useState<
    { shopId: string; shopName: string; line: CartLine; index: number }[]>([]);
  const changeQty = (line: CartLine, index: number, qty: number) => {
    if (qty <= 0 && cartShopId) {
      const entry = { shopId: cartShopId, shopName: cartShopName, line, index };
      setRemoved((prev) => [
        ...prev.filter((r) => r.line.productId !== line.productId), entry,
      ]);
    }
    setQty(line.productId, qty);
  };
  // An Undo card is only honest while it can still restore: hide it once
  // the product is back in the cart, or the cart has moved to another shop
  // (restoreCartLine would refuse rather than clobber that cart).
  const undoable = removed.filter((r) =>
    !cart.some((l) => l.productId === r.line.productId)
    && (cart.length === 0 || cartShopId === r.shopId));
  return (
    <Screen bottom={cart.length
      ? (
        <BottomActionBar totalLabel={t('itemTotal')} totalValue={`₹${rupees(cartTotalPaise(cart))}`}
          actionLabel={t('continue')} icon="arrow-right" onAction={() => router.push('/checkout')} />
      )
      : <PrimaryButton label={t('home')} icon="home-outline" onPress={() => router.replace('/home')} />}>
      <AppHeader eyebrow={cartShopName ? t('cartFrom', { shop: cartShopName }) : undefined}
        title={t('cart')} subtitle={t('oneShopOnly')} />
      {undoable.map((r) => (
        <Card key={r.line.productId}>
          <Body>{t('removedFromCart', { name: cartLineDisplayName(r.line, lang, catalogue?.find((p) => p.id === r.line.productId)?.nameTe) })}</Body>
          <SecondaryButton label={t('undo')} icon="undo-variant"
            onPress={() => {
              restoreCartLine(r.shopId, r.shopName, r.line, r.index);
              setRemoved((prev) => prev.filter((x) => x.line.productId !== r.line.productId));
            }} />
        </Card>
      ))}
      {cart.length === 0 ? (
        <EmptyState title={t('cartEmpty')} hint={t('cartEmptyHint')} kind="basket"
          actionLabel={t('allProducts')} actionIcon="apps"
          onAction={() => router.push('/products')} />
      ) : (
        <>
          {cart.map((l, i) => {
            // Live catalogue first (#325): demo ids never match live lines,
            // so a demo-only lookup hid Telugu names, artwork and MRP savings.
            const product = catalogue?.find((p) => p.id === l.productId)
              ?? (DEMO_MODE ? demoProducts.find((p) => p.id === l.productId) : undefined);
            const pastel = tokens.pastels[pastelFor(l.productId)]!;
            const displayName = cartLineDisplayName(l, lang, product?.nameTe);
            return (
              <Card key={l.productId} index={i + 1}>
                <Row>
                  <View style={{
                    width: 62, height: 62, borderRadius: 19, alignItems: 'center', justifyContent: 'center',
                    backgroundColor: pastel.bg,
                  }}>
                    <ProductArt category={product?.category ?? 'fertiliser'} seed={product ? seedFor(product) : 0} size={56} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Title>{displayName}</Title>
                    <Caption>₹{rupees(l.pricePaise)} {t(unitLabelKeys(product?.unit).per)}{cartLineWeightKg(l) !== null
                      ? ` · ${t('weightKg', { kg: cartLineWeightKg(l)! })}` : ''}</Caption>
                  </View>
                  <Title>₹{rupees(l.pricePaise * l.qty)}</Title>
                </Row>
                {product && product.mrpPaise !== null && l.pricePaise < product.mrpPaise ? (
                  <SavingsBadge label={t('saveVsMrp', { amount: rupees((product.mrpPaise - l.pricePaise) * l.qty) })} />
                ) : null}
                {l.subsidised ? <Notice icon="storefront-outline">{t('subsidisedPickupOnly')}</Notice> : null}
                <Row>
                  <Body muted>{t('quantity')}</Body>
                  {/* #640: name the product — identical generic stepper
                      buttons per line are indistinguishable by screen reader. */}
                  <Stepper compact value={l.qty} onChange={(q) => changeQty(l, i, q)} min={0} max={cartLineMaxQty(l)}
                    decreaseLabel={`${t('decreaseQty')} · ${displayName}`}
                    increaseLabel={`${t('increaseQty')} · ${displayName}`}
                    valueLabel={`${t('quantity')} · ${displayName}: ${l.qty}`} />
                </Row>
                {l.stockQty !== undefined && l.qty >= cartLineMaxQty(l) && cartLineMaxQty(l) < 50 ? (
                  <Caption>{t(unitLabelKeys(product?.unit).lowStock, { count: cartLineMaxQty(l) })}</Caption>
                ) : null}
              </Card>
            );
          })}
          <Card index={cart.length + 1}>
            <Row>
              <View style={{ flex: 1 }}><Title>{t('itemTotal')}</Title></View>
              <Title>₹{rupees(cartTotalPaise(cart))}</Title>
            </Row>
            <Body muted>{knownCartWeightKg(cart) !== null
              ? `${t('totalWeight')}: ${t('weightKg', { kg: knownCartWeightKg(cart)! })} · `
              : ''}{t('reservedNote')}</Body>
          </Card>
          {/* #788: back to this cart's shop stock, not Home — one shop
              per order, and Home browsing risks a cart-switch. */}
          <SecondaryButton
            label={(() => { const l = cartAddMoreLabel(cartShopName); return l.key === 'addMoreFromShop' ? t(l.key, { shop: l.shop }) : t(l.key); })()}
            icon="plus-circle-outline"
            onPress={() => router.push(cartAddMoreTarget(cartShopId) as never)} />
        </>
      )}
    </Screen>
  );
}
