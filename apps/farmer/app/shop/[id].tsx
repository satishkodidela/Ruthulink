import React, { useMemo, useState } from 'react';
import { Linking, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import {
  Screen, AppHeader, Card, Title, Body, SectionHeader, Badge, PrimaryButton,
  Row, Caption, Icon, PriceTag, ProductArt, SavingsBadge, StockBar, tokens,
  useTheme, FadeInView, EmptyState, ErrorState, SecondaryButton, SkeletonCard, Notice, SearchBar,
} from '@rythulink/ui';
import { useT, localiseTime } from '@rythulink/i18n';
import {
  DEMO_MODE, demoProducts, demoShops, demoStock, fetchShopStock, refreshDirectory,
  rupees, useSession,
} from '@rythulink/api';
import { nearbyRealShops, distanceLabel, farmerPointIsApproximate, shopPlaceLabel } from '../../src/location';
import { shopLicenceLineKey, shopStatusMap } from '../../src/shopStatus';
import { pastelFor, seedFor } from '../../src/visuals';
import { unitLabelKeys } from '../../src/unitLabel';
import { openCallShop } from '../../src/callShop';
import { BagPhotoOffer, bagPhotoA11y } from '../../src/BagPhoto';
import { shopStockCardLabel } from '../../src/shopStockCardLabel';
import { filterShopStockRows, showShopStockSearch } from '../../src/shopStockSearch';

export default function ShopPage() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { t, lang } = useT();
  const theme = useTheme();
  const router = useRouter();
  const session = useSession();
  const [callFailed, setCallFailed] = useState(false);
  const [stockSearch, setStockSearch] = useState('');
  const real = nearbyRealShops(session).find((s) => s.id === id);
  const demoShop = DEMO_MODE ? demoShops.find((s) => s.id === id) : undefined;
  const shop = demoShop ?? demoShops[0]!;
  // Live stock (#416): rows only for approved + licence-valid shops; an
  // unclaimed listing returns none. Never another shop's demo stock/prices
  // under a real shop's name.
  const stockQuery = useQuery({
    queryKey: ['shop-stock', id],
    enabled: Boolean(real) && !DEMO_MODE,
    queryFn: () => fetchShopStock(String(id ?? '')),
  });
  // Claimed/approved status, same cached query as home/shops (#341).
  const directoryQuery = useQuery({
    queryKey: ['directory-shops'],
    enabled: !DEMO_MODE,
    queryFn: refreshDirectory,
    staleTime: 5 * 60 * 1000,
  });
  const status = useMemo(
    () => shopStatusMap(directoryQuery.data).get(String(id ?? '')),
    [directoryQuery.data, id]);
  const rows = DEMO_MODE && demoShop
    ? demoStock.filter((st) => st.shopId === demoShop.id)
      .flatMap((st) => {
        const product = demoProducts.find((x) => x.id === st.productId);
        return product ? [{ product, stock: st }] : [];
      })
    : stockQuery.data ?? [];
  const licenceLine = real ? shopLicenceLineKey(status, rows.length) : null;
  // #777: search this shop's own stock rows (long lists only) — never
  // another shop's rows, and a no-match never poses as "no stock".
  const visibleRows = filterShopStockRows(rows, stockSearch);
  const infoRow = (icon: 'shield-check-outline' | 'clock-outline' | 'cellphone-check', text: string) => (
    <Row>
      <View style={{
        width: 42, height: 42, borderRadius: 14, alignItems: 'center', justifyContent: 'center',
        backgroundColor: theme.tint,
      }}>
        <Icon name={icon} size={21} color={theme.tintInk} />
      </View>
      <Body>{text}</Body>
    </Row>
  );
  const phone = real ? real.phone : shop.phone;
  if (!real && !demoShop) {
    return (
      <Screen bottom={<PrimaryButton label={t('back')} icon="arrow-left" onPress={() => router.replace('/shops')} />}>
        <AppHeader title={t('allShops')} />
        <ErrorState message={t('shopNotFound')} />
      </Screen>
    );
  }
  return (
    <Screen bottom={phone ? <PrimaryButton label={t('callShop')} icon="phone-outline"
      onPress={() => {
        setCallFailed(false);
        void openCallShop(phone, (u) => Linking.openURL(u))
          .then((ok) => { if (!ok) setCallFailed(true); });
      }} /> : undefined}>
      <AppHeader
        eyebrow={real
          ? shopPlaceLabel(real)
          : `${shop.villageName} · ${t('kmAway', { km: shop.distanceKm ?? '' })}`}
        title={real ? real.name : shop.name} subtitle={t('promoSub')}>
        <Row>
          {real
            ? <Badge label={distanceLabel(t, real, farmerPointIsApproximate(session))} tone="ok" icon="map-marker-outline" />
            : <Badge label={shop.isOpen ? t('openNow') : t('closedNow')}
                tone={shop.isOpen ? 'ok' : 'danger'} icon="clock-outline" />}
          {!real && shop.rating ? <Badge label={`★ ${shop.rating}`} tone="amber" icon="star" /> : null}
        </Row>
      </AppHeader>
      {callFailed ? <Notice tone="warn" icon="alert-circle-outline">{t('errorGeneric')}</Notice> : null}
      <Card index={1}>
        {real ? (
          <>
            {licenceLine ? infoRow('shield-check-outline', t(licenceLine)) : null}
            {real.hours ? infoRow('clock-outline', t('hours', { hours: real.hours })) : null}
            {infoRow('cellphone-check', real.phone || t('phoneNotListed'))}
          </>
        ) : (
          <>
            {infoRow('shield-check-outline', t('licenceNo', { no: shop.authorisationNo }))}
            {infoRow('clock-outline', t('hours', { hours: localiseTime(lang, shop.openingHours) }))}
            {infoRow('cellphone-check', t('shopUpiId', { upi: shop.upiId }))}
          </>
        )}
      </Card>
      <SectionHeader title={t('stock')} />
      {real && stockQuery.isLoading ? (
        <>
          <Notice tone="info" icon="cloud-outline">{t('serverWaking')}</Notice>
          <SkeletonCard /><SkeletonCard />
        </>
      ) : real && stockQuery.isError ? (
        <ErrorState message={t('networkError')}
          onRetry={() => { void stockQuery.refetch(); }} />
      ) : rows.length === 0 ? (
        <>
          <EmptyState title={t('noStockYet')} kind="search" />
          {/* Call shop lives in the sticky bottom bar (#386) — no duplicate here. */}
          <SecondaryButton label={t('allProducts')} icon="apps"
            onPress={() => router.push('/products')} />
        </>
      ) : null}
      {showShopStockSearch(rows.length) ? (
        <>
          <SearchBar label={t('searchProducts')} value={stockSearch}
            onChangeText={setStockSearch} placeholder={t('searchPlaceholder')} />
          {stockSearch.trim() ? (
            <Caption>{t('productsCount', { count: visibleRows.length })}</Caption>
          ) : null}
          {visibleRows.length === 0 ? (
            <EmptyState title={t('noProductsMatch')} kind="search"
              actionLabel={t('clearSearch')} actionIcon="close-circle-outline"
              onAction={() => setStockSearch('')} />
          ) : null}
        </>
      ) : null}
      {visibleRows.map(({ product: p, stock: st }, i) => {
        const out = st.outOfStock || st.qty === 0;
        const pastel = tokens.pastels[pastelFor(p.id)]!;
        // #687: compose the screen-reader label from the exact strings
        // rendered below, so price/stock are announced before the tap.
        const name = lang === 'te' ? p.nameTe : p.name;
        const updatedLabel = t('updatedAt', { time: localiseTime(lang, st.updatedAt) });
        const stockLabel = out ? t('outOfStock') : t(unitLabelKeys(p.unit).inStock, { count: st.qty });
        const savingsLabel = p.mrpPaise !== null && st.pricePaise > 0 && st.pricePaise < p.mrpPaise
          ? t('saveVsMrp', { amount: rupees(p.mrpPaise - st.pricePaise) }) : undefined;
        return (
          <Card key={p.id} index={i + 2} onPress={() => router.push(`/product/${p.id}`)}
            accessibilityLabel={shopStockCardLabel({
              name,
              stockLabel,
              priceLabel: st.pricePaise > 0 ? `₹${rupees(st.pricePaise)}` : t('priceAtShop'),
              perLabel: st.pricePaise > 0 ? t(unitLabelKeys(p.unit).per) : undefined,
              savingsLabel,
              updatedLabel,
              bagLabel: st.companyUnknown ? t('companyUnknownFarmer') : bagPhotoA11y(t, lang, st.bagPhoto, p.unit),
            })}>
            <Row>
              <View style={{
                width: 58, height: 58, borderRadius: 18, alignItems: 'center', justifyContent: 'center',
                backgroundColor: pastel.bg,
              }}>
                <ProductArt category={p.category} seed={seedFor(p)} size={54} />
              </View>
              <View style={{ flex: 1 }}>
                <Title>{name}</Title>
                <Caption>{updatedLabel}</Caption>
              </View>
            </Row>
            {/* Badge on its own row (#416): beside the title it squeezed
                long live product names into a narrow column at 360px. */}
            <Row>
              <Badge label={stockLabel}
                tone={out ? 'danger' : 'ok'} icon="package-variant-closed" />
            </Row>
            <StockBar qty={out ? 0 : st.qty} label={t('stockLevel')} />
            {savingsLabel ? (
              <SavingsBadge label={savingsLabel} />
            ) : null}
            {st.pricePaise > 0 ? (
              <PriceTag price={`₹${rupees(st.pricePaise)}`}
                {...(p.mrpPaise !== null && st.pricePaise < p.mrpPaise ? { mrp: `₹${rupees(p.mrpPaise)}` } : {})}
                perLabel={t(unitLabelKeys(p.unit).per)} />
            ) : <Body muted>{t('priceAtShop')}</Body>}
            <BagPhotoOffer photo={st.bagPhoto} unit={p.unit} askCompany={!p.manufacturer}
              hideMissing={out || p.availabilityOnly} companyUnknown={st.companyUnknown} />
          </Card>
        );
      })}
      <FadeInView index={3}><Body muted>{t('payShopDirect')}</Body></FadeInView>
    </Screen>
  );
}
