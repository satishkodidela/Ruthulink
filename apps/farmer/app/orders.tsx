import React, { useEffect, useState } from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import {
  Screen, AppHeader, Card, Title, Body, Badge, PrimaryButton, EmptyState,
  Row, Caption, Icon, useTheme, SkeletonCard, ErrorState, Notice, SecondaryButton,
} from '@rythulink/ui';
import { useT, localiseTime, type TranslationKey } from '@rythulink/i18n';
import {
  DEMO_MODE, ORDERS_PAGE_SIZE, demoProducts, fetchOrders, orderStateKey, refundOpen, rupees, useCatalogue, useSession, type Order,
} from '@rythulink/api';
import { hasOlderOrders, mergeOrderPages, showStaleOrdersNotice } from '../src/orderHistory';
import { billUrl } from '../src/bill';
import { useFarmer } from '../src/store';
import { orderStateBadge } from '../src/orderActions';
import { orderItemDisplayName } from '../src/orderItemName';
import { orderCardLabel } from '../src/orderCardLabel';

export default function Orders() {
  const { t, lang } = useT();
  const theme = useTheme();
  const router = useRouter();
  const orders = useFarmer((s) => s.orders);
  const catalogue = useCatalogue((s) => s.products);
  const setOrders = useFarmer((s) => s.setOrders);
  const loggedIn = useSession((s) => s.loggedIn);
  const [refreshing, setRefreshing] = useState(false);
  const [older, setOlder] = useState<Order[]>([]);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [lastPageSize, setLastPageSize] = useState<number | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderError, setOlderError] = useState(false);

  // Live orders come from the API (demo orders are never seeded in live mode).
  const query = useQuery({
    queryKey: ['farmer-orders'],
    enabled: loggedIn && !DEMO_MODE,
    queryFn: () => fetchOrders(),
  });
  useEffect(() => {
    if (query.data) setOrders(query.data);
  }, [query.data, setOrders]);

  const allOrders = mergeOrderPages(orders, older);
  const firstPageSize = query.data?.length ?? 0;
  const showOlderButton = loggedIn && !DEMO_MODE
    && hasOlderOrders(lastPageSize ?? firstPageSize, ORDERS_PAGE_SIZE);
  const loadOlder = async () => {
    if (loadingOlder) return;
    setLoadingOlder(true); setOlderError(false);
    const offset = nextOffset ?? firstPageSize;
    try {
      const page = await fetchOrders(offset);
      setOlder((prev) => mergeOrderPages(prev, page));
      setNextOffset(offset + page.length);
      setLastPageSize(page.length);
    } catch { setOlderError(true); }
    finally { setLoadingOlder(false); }
  };

  const showLoading = loggedIn && !DEMO_MODE && query.isLoading && orders.length === 0;
  const showError = loggedIn && !DEMO_MODE && query.isError && orders.length === 0;

  return (
    <Screen
      refreshing={refreshing || query.isRefetching}
      onRefresh={loggedIn && !DEMO_MODE ? () => {
        setRefreshing(true);
        query.refetch().finally(() => setRefreshing(false));
      } : undefined}
    >
      <AppHeader title={t('orderHistory')} />
      {!loggedIn ? (
        <>
          <EmptyState title={t('loginToSeeOrders')} hint={t('ordersGuestHint')} kind="basket" />
          <PrimaryButton label={t('login')} icon="login"
            onPress={() => router.push('/login?next=/orders' as never)} />
        </>
      ) : showLoading ? (
        <>
          <Notice tone="info" icon="cloud-outline">{t('serverWaking')}</Notice>
          <SkeletonCard /><SkeletonCard />
        </>
      ) : showError ? (
        <ErrorState message={t('networkError')} onRetry={() => { void query.refetch(); }} />
      ) : allOrders.length === 0 ? (
        <EmptyState title={t('noOrders')} kind="basket" actionLabel={t('allProducts')}
          actionIcon="apps" onAction={() => router.push('/products')} />
      ) : (<>
        {showStaleOrdersNotice({
          loggedIn, demoMode: DEMO_MODE, isError: query.isError, orderCount: orders.length,
        }) ? (
          <Notice tone="warn" icon="alert-circle-outline">{t('networkError')}</Notice>
        ) : null}
        {allOrders.map((o, i) => {
          const shop = o.shopName || t('shop');
          const date = localiseTime(lang, o.createdAt);
          const items = o.items.map((it) => `${orderItemDisplayName(it, lang, catalogue, DEMO_MODE ? demoProducts : undefined)} × ${it.qty}`).join(', ');
          const state = t(orderStateKey(o));
          const spokenState = [state, refundOpen(o) ? t('refundBadgeFarmer') : '', billUrl(o) ? t('billPhoto') : '']
            .filter(Boolean).join(', ');
          const total = `₹${rupees(o.itemTotalPaise)}`;
          return (
        <Card key={o.id} index={i + 1} onPress={() => router.push(`/order/${o.id}`)}
          accessibilityLabel={orderCardLabel({
            shop, date, items, state: spokenState, total, track: t('trackOrder'),
          })}>
          <Row>
            <View style={{
              width: 50, height: 50, borderRadius: 16, alignItems: 'center', justifyContent: 'center',
              backgroundColor: theme.tint,
            }}>
              <Icon name={o.fulfilment === 'delivery' ? 'truck-delivery-outline' : 'storefront-outline'}
                size={26} color={theme.tintInk} />
            </View>
            <View style={{ flex: 1 }}>
              <Title>{shop}</Title>
              <Caption>
                {[date, items].filter(Boolean).join(' · ')}
              </Caption>
            </View>
            <Icon name="chevron-right" size={24} color={theme.accent} />
          </Row>
          <Row>
            <Badge label={state} {...orderStateBadge(o.state)} />
            {refundOpen(o) ? <Badge label={t('refundBadgeFarmer')} tone="warn" icon="cash-refund" /> : null}
            {billUrl(o) ? <Badge label={t('billPhoto')} tone="neutral" icon="receipt-text-outline" /> : null}
            <View style={{ flex: 1 }} />
            <Body bold>{total}</Body>
          </Row>
          <Body>{t('trackOrder')} →</Body>
        </Card>
          );
        })}
        {olderError ? <Notice tone="warn" icon="alert-circle-outline">{t('networkError')}</Notice> : null}
        {showOlderButton ? (
          <SecondaryButton label={`${t('showMore')} · ${t('olderOrders')}`} icon="history"
            disabled={loadingOlder} onPress={() => { void loadOlder(); }} />
        ) : null}
      </>)}
    </Screen>
  );
}
