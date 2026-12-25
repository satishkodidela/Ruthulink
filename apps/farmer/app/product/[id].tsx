import React, { useCallback, useRef, useState } from 'react';
import { Linking, View } from 'react-native';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import {
  Screen, Card, Title, Body, SectionHeader, Badge, Notice, Caption,
  SecondaryButton, Stepper, Row, EmptyState, FadeInView, Icon,
  BottomActionBar, PriceTag, ProductArt, ProductBag, SavingsBadge, StockBar, showToast,
  tokens, useTheme, SkeletonCard, ErrorState, PrimaryButton,
} from '@rythulink/ui';
import { useT, localiseTime } from '@rythulink/i18n';
import {
  ApiError, DEMO_MODE, cachedProduct, demoProducts, demoShops, demoStock, fetchProduct,
  fetchProductShops, refreshDirectory, rupees, shopVisible, useDirectory, useSession,
  type ProductShopOffer,
} from '@rythulink/api';
import { MAX_QTY } from '../../src/store';
import { useCartSwitchConfirm } from '../../src/CartSwitchConfirm';
import {
  farmerPoint, farmerPointIsApproximate, nearbyRealShops, shopMetaLabel,
} from '../../src/location';
import { shopCardA11yLabel } from '../../src/shopCardLabel';
import { pastelFor, seedFor } from '../../src/visuals';
import { unitLabelKeys } from '../../src/unitLabel';
import { BagPhotoOffer, bagPhotoA11y } from '../../src/BagPhoto';
import { chooseOffer, noOrderableOffer } from '../../src/productOffers';
import { productOfferA11yLabel } from '../../src/productOfferLabel';
import { openCallShop } from '../../src/callShop';

export default function ProductPage() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { t, lang } = useT();
  const theme = useTheme();
  const router = useRouter();
  const session = useSession();
  const { requestAdd, cartSwitchDialog } = useCartSwitchConfirm();
  const [qty, setQty] = useState(1);
  const [selectedShop, setSelectedShop] = useState<string | null>(null);
  const [callFailed, setCallFailed] = useState(false);
  const addedRef = useRef(false);
  // #444: this screen stays mounted under /cart in the stack. Reset the
  // double-tap guard on (re)focus so Add works again after going back to
  // adjust qty/shop; the guard still blocks a second tap during the
  // tap/navigation itself.
  useFocusEffect(useCallback(() => {
    addedRef.current = false;
  }, []));

  // Live: fetch the real product + approved shops stocking it. Demo: seeded
  // data. An unknown id is an error state — never a different demo product.
  const productQuery = useQuery({
    queryKey: ['product', id],
    queryFn: async () => {
      if (DEMO_MODE) {
        const demo = demoProducts.find((p) => p.id === id);
        if (!demo) throw new ApiError(404, 'Product not found');
        return demo;
      }
      try {
        return await fetchProduct(String(id ?? ''));
      } catch (e) {
        // Offline / server down: show the saved catalogue entry (#14); shop
        // offers below still need the network, so nothing stale is orderable.
        const saved = !(e instanceof ApiError && e.status < 500) ? cachedProduct(String(id ?? '')) : undefined;
        if (saved) return saved;
        throw e;
      }
    },
  });
  const product = productQuery.data;
  const offersQuery = useQuery({
    queryKey: ['product-shops', id, session.latitude, session.longitude],
    enabled: Boolean(product) && !product?.availabilityOnly,
    queryFn: async (): Promise<ProductShopOffer[]> => {
      if (!product) return [];
      if (DEMO_MODE) {
        return demoStock
          .filter((st) => st.productId === product.id)
          .flatMap((st) => {
            const shop = demoShops.find((s) => s.id === st.shopId);
            return shop && shopVisible(shop.authorisationExpiry, shop.approved)
              ? [{ stock: st, shop, distanceKm: shop.distanceKm ?? 0 }]
              : [];
          })
          .sort((a, b) => a.distanceKm - b.distanceKm || a.stock.pricePaise - b.stock.pricePaise);
      }
      return fetchProductShops(product.id, farmerPoint(session));
    },
  });
  const offers = offersQuery.data ?? [];
  // #769: urea page shows nearest directory shops inline (call-to-check).
  // Bundled list renders instantly/offline; live refresh only updates
  // phones/pins via the overlay — status badges are deliberately not shown
  // here, an "order here" badge would imply urea is orderable.
  useQuery({
    queryKey: ['directory-shops'],
    enabled: Boolean(product?.availabilityOnly) && !DEMO_MODE,
    queryFn: refreshDirectory,
    staleTime: 5 * 60 * 1000,
  });
  const directoryShops = useDirectory((st) => st.shops);
  const ureaShops = product?.availabilityOnly
    ? nearbyRealShops(session).slice(0, 3) : [];
  void directoryShops; // re-render/re-sort when the live overlay lands
  // A selected out-of-stock or closed shop must not enable Add (#404):
  // closed shops stay visible (badge + call) but checkout rejects them.
  const chosen = chooseOffer(offers, selectedShop);
  // #782: offers listed but none orderable — say so plainly instead of
  // "Choose a shop" over an Add button no tap can enable.
  const noneOrderable = !offersQuery.isLoading && !offersQuery.isError
    && noOrderableOffer(offers);
  const pastel = tokens.pastels[pastelFor(product?.id ?? String(id ?? ''))]!;

  if (productQuery.isLoading) {
    return (
      <Screen>
        <Notice tone="info" icon="cloud-outline">{t('serverWaking')}</Notice>
        <SkeletonCard /><SkeletonCard />
      </Screen>
    );
  }
  if (productQuery.isError || !product) {
    const notFound = productQuery.error instanceof ApiError && productQuery.error.status === 404;
    return (
      <Screen bottom={<PrimaryButton label={t('back')} icon="arrow-left" onPress={() => router.replace('/home')} />}>
        <ErrorState
          message={notFound ? t('productNotFound') : t('networkError')}
          onRetry={notFound ? undefined : () => { void productQuery.refetch(); }}
        />
      </Screen>
    );
  }

  const name = lang === 'te' ? (product.nameTe || product.name) : product.name;
  const maxQty = chosen ? Math.min(MAX_QTY, chosen.stock.qty) : MAX_QTY;
  const unitKeys = unitLabelKeys(product.unit); // pack products are not bags (#494)

  return (
    <Screen bottom={product.availabilityOnly ? undefined : (
      <BottomActionBar
        totalLabel={chosen ? chosen.shop.name : noneOrderable ? t('noOrderableShort') : t('chooseShop')}
        totalValue={chosen ? `₹${rupees(chosen.stock.pricePaise * Math.min(qty, maxQty))}` : '—'}
        actionLabel={t('addToCart')} icon="cart-plus" disabled={!chosen}
        onAction={() => {
          if (!chosen || addedRef.current) return; // double-tap guard
          // #452: a different shop than the cart's asks before clearing it;
          // the guard/toast/navigation run only once the add happens.
          requestAdd(chosen.shop.id, chosen.shop.name, {
            productId: product.id, productName: product.name, productNameTe: product.nameTe,
            qty: Math.min(qty, maxQty),
            pricePaise: chosen.stock.pricePaise, weightKg: product.weightKg,
            subsidised: product.subsidised, stockQty: chosen.stock.qty,
          }, () => {
            addedRef.current = true;
            showToast(t('addedToCart', { name }), 'cart-check');
            router.push('/cart');
          });
        }}
      />
    )}>
      <FadeInView index={0}>
        <View style={{
          backgroundColor: pastel.bg, borderRadius: 28, padding: 22, alignItems: 'center', gap: 8,
          ...tokens.shadowSm,
        }}>
          {product.brand || product.grade
            ? <ProductBag brand={product.brand} grade={product.grade} weightKg={product.weightKg} size={168} />
            : <ProductArt category={product.category} seed={seedFor(product)} size={168} />}
          <Title>{name}</Title>
          {product.manufacturer ? <Caption>{product.manufacturer}</Caption> : null}
          <Row>
            {product.mrpPaise !== null
              ? <Badge label={t('mrp', { price: rupees(product.mrpPaise) })} tone="neutral" icon="tag-outline" />
              : <Badge label={t(unitKeys.mrpOn)} tone="neutral" icon="tag-outline" />}
            {product.weightKg > 0
              ? <Badge label={t('weightKg', { kg: product.weightKg })} tone="neutral" icon="weight-kilogram" />
              : null}
            {product.availabilityOnly
              ? <Badge label={t('availabilityShort')} tone="amber" icon="information-outline" />
              : product.subsidised
                ? <Badge label={t('pickupOnlyShort')} tone="neutral" icon="storefront-outline" />
                : null}
          </Row>
          {product.description
            ? <Body muted>{lang === 'te' ? (product.descriptionTe ?? product.description) : product.description}</Body>
            : null}
        </View>
      </FadeInView>

      {product.availabilityOnly ? (
        <>
          <Notice icon="information-outline">{t('ureaAvailabilityOnly')}</Notice>
          {/* #769 (#722 part 2, after #740's button): urea stays
              availability-only — no offers/price/stock/cart — but nearest
              directory shops are shown inline with call-to-check, so the
              farmer need not leave the page to find who to call. */}
          <SectionHeader title={t('nearbyShops')} />
          <Body muted>{t('ureaCallToCheck')}</Body>
          {callFailed ? <Notice tone="warn" icon="alert-circle-outline">{t('errorGeneric')}</Notice> : null}
          {ureaShops.map((shop, i) => (
            <Card key={shop.id} index={i + 1} onPress={() => router.push(`/shop/${shop.id}`)}
              accessibilityLabel={shopCardA11yLabel({
                name: shop.name,
                meta: shopMetaLabel(t, shop, farmerPointIsApproximate(session)),
              })}>
              <Row>
                <View style={{
                  width: 48, height: 48, borderRadius: 16, alignItems: 'center',
                  justifyContent: 'center', backgroundColor: theme.tint,
                }}>
                  <Icon name="storefront-outline" size={25} color={theme.tintInk} />
                </View>
                <View style={{ flex: 1 }}>
                  <Title>{shop.name}</Title>
                  <Caption>{shopMetaLabel(t, shop, farmerPointIsApproximate(session))}</Caption>
                  {shop.hours ? <Caption>{t('hours', { hours: shop.hours })}</Caption> : null}
                </View>
              </Row>
              {shop.phone ? (
                <SecondaryButton label={t('callShop')} icon="phone-outline"
                  onPress={() => {
                    setCallFailed(false);
                    void openCallShop(shop.phone, (u) => Linking.openURL(u))
                      .then((ok) => { if (!ok) setCallFailed(true); });
                  }} />
              ) : <Caption>{t('phoneNotListed')}</Caption>}
            </Card>
          ))}
          <SecondaryButton label={t('nearbyShops')} icon="storefront-outline"
            onPress={() => router.push('/shops')} />
        </>
      ) : null}
      {product.subsidised && !product.availabilityOnly ? <Notice icon="storefront-outline">{t('subsidisedPickupOnly')}</Notice> : null}

      {!product.availabilityOnly ? (
        <Card index={1}>
          <Row>
            <View style={{ flex: 1 }}>
              <Title>{t('quantity')}</Title>
              {product.weightKg > 0
                ? <Caption>{t('weightKg', { kg: Math.min(qty, maxQty) * product.weightKg })}</Caption>
                : null}
            </View>
            <Stepper value={Math.min(qty, maxQty)} onChange={setQty} min={1} max={maxQty} />
          </Row>
        </Card>
      ) : null}

      {!product.availabilityOnly ? (
        <>
          <SectionHeader title={t('comparePrices')} />
          {callFailed ? <Notice tone="warn" icon="alert-circle-outline">{t('errorGeneric')}</Notice> : null}
          {noneOrderable ? (
            <>
              <Notice tone="warn" icon="store-remove-outline">
                {`${t('noOrderableShop')}. ${t(offers.some((o) => o.stock.companyUnknown)
                  ? 'companyUnknownFarmer' : 'noOrderableShopHint')}`}
              </Notice>
              <SecondaryButton label={t('nearbyShops')} icon="storefront-outline"
                onPress={() => router.push('/shops')} />
            </>
          ) : null}
          {offersQuery.isLoading ? <SkeletonCard /> : null}
          {offersQuery.isError ? (
            <ErrorState message={t('networkError')} onRetry={() => { void offersQuery.refetch(); }} />
          ) : null}
          {!offersQuery.isLoading && !offersQuery.isError && offers.length === 0 ? (
            <>
              <EmptyState title={t('noShops')} hint={t('noStockYet')} kind="search" />
              <SecondaryButton label={t('nearbyShops')} icon="storefront-outline"
                onPress={() => router.push('/shops')} />
            </>
          ) : offers.map(({ shop, stock, distanceKm }, i) => {
            const isChosen = chosen?.shop.id === shop.id;
            const out = stock.outOfStock || stock.qty <= 0 || stock.pricePaise <= 0;
            const updated = localiseTime(lang, stock.updatedAt);
            // #681: one composed label + selected state — chosen was
            // border/tint/badge only, invisible to screen readers. The
            // visible strings below reuse these exact values.
            const place = [shop.villageName, distanceKm > 0
              ? t(farmerPointIsApproximate(session) ? 'approxKm' : 'kmAway',
                { km: distanceKm.toFixed(1) })
              : '']
              .filter(Boolean).join(' · ');
            const openLabel = shop.isOpen ? t('openNow') : t('closedNow');
            const stockLabel = out ? t('outOfStock')
              : stock.qty <= 5 ? t(unitKeys.lowStock, { count: stock.qty })
                : t(unitKeys.inStock, { count: stock.qty });
            return (
              <Card key={shop.id} index={i + 2} onPress={() => setSelectedShop(shop.id)}
                selected={isChosen}
                accessibilityLabel={productOfferA11yLabel({
                  name: shop.name,
                  place,
                  priceLabel: stock.pricePaise > 0
                    ? `₹${rupees(stock.pricePaise)} ${t(unitKeys.per)}`
                    : t('priceAtShop'),
                  stockLabel,
                  openLabel,
                  bagLabel: stock.companyUnknown ? t('companyUnknownFarmer')
                    : bagPhotoA11y(t, lang, stock.bagPhoto, product.unit),
                  selectedLabel: isChosen ? t('selected') : undefined,
                })}
                style={isChosen ? { borderColor: theme.accent, borderWidth: 2.5, backgroundColor: theme.tint } : undefined}>
                <Row>
                  <View style={{
                    width: 48, height: 48, borderRadius: 16, alignItems: 'center', justifyContent: 'center',
                    backgroundColor: isChosen ? '#fff' : theme.tint,
                  }}>
                    <Icon name="storefront-outline" size={25} color={theme.tintInk} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Title>{shop.name}</Title>
                    <Caption>{place}</Caption>
                  </View>
                </Row>
                <Row>
                  {isChosen ? <Badge label={t('selected')} tone="ok" icon="check" /> : null}
                  {shop.rating ? <Badge label={String(shop.rating)} tone="amber" icon="star" /> : null}
                  <Badge label={openLabel}
                    tone={shop.isOpen ? 'ok' : 'danger'} icon="clock-outline" />
                  <Badge
                    label={stockLabel}
                    tone={out ? 'danger' : stock.qty <= 5 ? 'warn' : 'ok'} icon="package-variant-closed" />
                </Row>
                <StockBar qty={out ? 0 : stock.qty} label={t('stockLevel')} />
                {product.mrpPaise !== null && stock.pricePaise > 0 && stock.pricePaise < product.mrpPaise ? (
                  <SavingsBadge label={t('saveVsMrp', { amount: rupees(product.mrpPaise - stock.pricePaise) })} />
                ) : null}
                {stock.pricePaise > 0 ? (
                  <PriceTag large price={`₹${rupees(stock.pricePaise)}`}
                    {...(product.mrpPaise !== null && stock.pricePaise < product.mrpPaise
                      ? { mrp: `₹${rupees(product.mrpPaise)}` } : {})}
                    perLabel={t(unitKeys.per)} />
                ) : <Body muted>{t('priceAtShop')}</Body>}
                <BagPhotoOffer photo={stock.bagPhoto} unit={product.unit}
                  askCompany={!product.manufacturer} hideMissing={out} companyUnknown={stock.companyUnknown} />
                {(updated || shop.authorisationNo) ? (
                  <Caption>
                    {[updated ? t('updatedAt', { time: updated }) : '',
                      shop.authorisationNo ? t('licenceNo', { no: shop.authorisationNo }) : '']
                      .filter(Boolean).join(' · ')}
                  </Caption>
                ) : null}
                {shop.phone ? (
                  <SecondaryButton label={t('callShop')} icon="phone-outline"
                    onPress={() => {
                      setCallFailed(false);
                      void openCallShop(shop.phone!, (u) => Linking.openURL(u))
                        .then((ok) => { if (!ok) setCallFailed(true); });
                    }} />
                ) : null}
              </Card>
            );
          })}
        </>
      ) : null}
      {cartSwitchDialog}
    </Screen>
  );
}
