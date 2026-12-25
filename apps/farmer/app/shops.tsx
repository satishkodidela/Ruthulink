import React, { useMemo, useState } from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';
import {
  Screen, AppHeader, Card, Body, Caption, Row, Icon, SearchBar, tokens,
  EmptyState, SecondaryButton, SegmentedControl, Badge, Notice,
} from '@rythulink/ui';
import { useT } from '@rythulink/i18n';
import { useQuery } from '@tanstack/react-query';
import { useDirectory, useSession, refreshDirectory, DEMO_MODE } from '@rythulink/api';
import { shopStatusBadge, shopStatusMap, showDirectoryStaleNotice } from '../src/shopStatus';
import { shopCardA11yLabel } from '../src/shopCardLabel';
import {
  nearbyRealShops, locationLabel, farmerPoint, hasLocation,
  farmerPointIsApproximate, shopMetaLabel,
} from '../src/location';
import { LocationBanner } from '../src/LocationBanner';
import { shopMatchesQuery } from '../src/shopSearch';
import {
  countOrderableShops, filterShopsByOrder, shopsEmptyKind,
  type DirectoryState, type ShopOrderFilter,
} from '../src/shopOrderFilter';
import { ShopsMap } from '../src/ShopsMap';

export default function Shops() {
  const { t } = useT();
  const router = useRouter();
  const session = useSession();
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(60);
  const [view, setView] = useState<'list' | 'map'>('list');
  const [orderFilter, setOrderFilter] = useState<ShopOrderFilter>('all');
  // Live claimed/approved status, same as home (#341): an unclaimed
  // directory shop must not look orderable in the full list either.
  // Failure means no status badge (never fake status) plus a warning
  // notice with retry (#526), so the stale list does not look current.
  const directoryQuery = useQuery({
    queryKey: ['directory-shops'],
    enabled: !DEMO_MODE,
    queryFn: refreshDirectory,
    staleTime: 5 * 60 * 1000,
  });
  const shopStatus = useMemo(
    () => shopStatusMap(directoryQuery.data), [directoryQuery.data]);
  const directoryShops = useDirectory((st) => st.shops); // re-sort after a live refresh (#16)
  const nearby = useMemo(() => nearbyRealShops(session),
    [session, directoryShops]);
  // "Can order" filter (#767): only live-approved shops (same rule as the
  // badge); unknown status never counts as orderable, demo included —
  // this list is the real directory even in demo mode.
  const shops = useMemo(() => filterShopsByOrder(
    nearby.filter((s) => shopMatchesQuery(s, query)),
    orderFilter, shopStatus),
  [nearby, query, orderFilter, shopStatus]);
  const orderableCount = useMemo(
    () => countOrderableShops(nearby, shopStatus),
    [nearby, shopStatus]);
  const directoryState: DirectoryState = DEMO_MODE ? 'demo'
    : directoryQuery.isError ? 'error'
      : directoryQuery.isPending ? 'loading' : 'ready';
  const emptyKind = shopsEmptyKind({
    filter: orderFilter, query, shownCount: shops.length,
    orderableCount, directoryState,
  });
  const backToAllShops = () => {
    setOrderFilter('all'); setQuery(''); setLimit(60);
  };

  return (
    <Screen>
      <AppHeader eyebrow={`${t('deliveringTo')} · ${locationLabel(t, session)}`}
        title={t('allShops')}
        subtitle={t('shopsCount', { count: shops.length })} />
      <SearchBar label={t('searchShopList')} value={query}
        onChangeText={(v) => { setQuery(v); setLimit(60); }}
        placeholder={t('searchShopList')} />
      <LocationBanner />
      {showDirectoryStaleNotice({ demoMode: DEMO_MODE, isError: directoryQuery.isError }) ? (
        <>
          <Notice tone="warn" icon="alert-circle-outline">{t('networkError')}</Notice>
          <SecondaryButton label={t('retry')} icon="refresh"
            disabled={directoryQuery.isRefetching}
            onPress={() => { void directoryQuery.refetch(); }} />
        </>
      ) : null}
      <SegmentedControl
        value={orderFilter}
        onChange={(v) => { setOrderFilter(v as ShopOrderFilter); setLimit(60); }}
        options={[
          { key: 'all', label: t('shopsFilterAll'), icon: 'storefront-outline' },
          { key: 'canOrder', label: t('shopsFilterCanOrder'), icon: 'cart-outline' },
        ]}
      />
      <SegmentedControl
        value={view}
        onChange={(v) => setView(v as 'list' | 'map')}
        options={[
          { key: 'list', label: t('listView'), icon: 'format-list-bulleted' },
          { key: 'map', label: t('mapView'), icon: 'map-outline' },
        ]}
      />
      {view === 'map' ? (
        <ShopsMap
          shops={shops}
          centre={farmerPoint(session)}
          farmerPoint={hasLocation(session)
            ? { lat: session.latitude!, lng: session.longitude! } : null}
          approximateFarmerPoint={farmerPointIsApproximate(session)}
          onOpenShop={(id) => router.push(`/shop/${id}`)}
        />
      ) : null}
      {emptyKind === 'canOrderNone' ? (
        <EmptyState title={t('noOrderableShopsTitle')} hint={t('noOrderableShopsHint')}
          actionLabel={t('viewAllShops')} actionIcon="storefront-outline"
          onAction={backToAllShops} />
      ) : emptyKind === 'canOrderChecking' ? (
        <EmptyState title={t('canOrderCheckingTitle')} hint={t('canOrderCheckingHint')}
          kind="search"
          actionLabel={t('viewAllShops')} actionIcon="storefront-outline"
          onAction={backToAllShops} />
      ) : emptyKind === 'canOrderCheckFailed' ? (
        <EmptyState title={t('canOrderCheckFailedTitle')} hint={t('canOrderCheckFailedHint')}
          kind="search"
          actionLabel={t('viewAllShops')} actionIcon="storefront-outline"
          onAction={backToAllShops} />
      ) : emptyKind === 'search' ? (
        <EmptyState title={t('noShops')} kind="search"
          actionLabel={t('clearSearch')} actionIcon="close-circle-outline"
          onAction={() => { setQuery(''); setLimit(60); }} />
      ) : emptyKind === 'noShops' ? (
        <EmptyState title={t('noShops')} kind="search" />
      ) : null}
      {view === 'list' ? shops.slice(0, limit).map((s) => (
        <Card key={s.id} onPress={() => router.push(`/shop/${s.id}`)}
          accessibilityLabel={shopCardA11yLabel({
            name: s.name,
            meta: shopMetaLabel(t, s, farmerPointIsApproximate(session)),
            statusLabel: (() => {
              const badge = shopStatusBadge(shopStatus.get(s.id));
              return badge ? t(badge.labelKey) : undefined;
            })(),
          })}>
          <Row>
            <View style={{
              width: 48, height: 48, borderRadius: 16, alignItems: 'center',
              justifyContent: 'center', backgroundColor: tokens.okBg,
            }}>
              <Icon name="storefront-outline" size={25} color={tokens.okInk} />
            </View>
            <View style={{ flex: 1, gap: 2 }}>
              <Body bold>{s.name}</Body>
              <Caption>{shopMetaLabel(t, s, farmerPointIsApproximate(session))}</Caption>
              {(() => {
                const badge = shopStatusBadge(shopStatus.get(s.id));
                return badge ? (
                  <View style={{ alignSelf: 'flex-start', marginTop: 2 }}>
                    <Badge label={t(badge.labelKey)} tone={badge.tone} icon={badge.icon} />
                  </View>
                ) : null;
              })()}
            </View>
          </Row>
        </Card>
      )) : null}
      {view === 'list' && shops.length > limit ? (
        <SecondaryButton
          label={`${t('showMore')} · ${t('shopsCount', { count: shops.length - limit })}`}
          icon="chevron-down" onPress={() => setLimit((n) => n + 60)} />
      ) : null}
    </Screen>
  );
}
