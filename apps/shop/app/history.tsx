import React, { useState } from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';
import {
  AppHeader, EmptyState, ErrorState, Notice, Screen, SecondaryButton, SectionTitle,
  SkeletonCard, StatCard, FadeInView,
} from '@rythulink/ui';
import { useT } from '@rythulink/i18n';
import { DEMO_MODE, ORDERS_PAGE_SIZE, fetchOrders, rupees, type Order } from '@rythulink/api';
import { OrderCard } from '../src/components';
import { hasOlderOrders, historyEmptyState, mergeOrderPages } from '../src/history-paging';
import { PAST_STATES, useShop } from '../src/store';
import { useLiveShopOrders, useShopSales } from '../src/hooks';
import { ordersLoadState, showStaleOrdersNotice } from '../src/orders-load-state';

export default function History() {
  const { t } = useT();
  const router = useRouter();
  const orders = useShop((s) => s.orders);
  const query = useLiveShopOrders();
  const [refreshing, setRefreshing] = useState(false);
  // Older pages loaded via Show more (#376). Kept locally so a polling /
  // pull-to-refresh refetch of the newest page (which replaces the store)
  // never loses them; mergeOrderPages dedupes any overlap at render.
  const [older, setOlder] = useState<Order[]>([]);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [lastPageSize, setLastPageSize] = useState<number | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderError, setOlderError] = useState(false);
  const allOrders = mergeOrderPages(orders, older);
  const firstPageSize = query.data?.length ?? orders.length;
  const showMore = !DEMO_MODE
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
  const past = allOrders.filter((o) => (PAST_STATES as readonly string[]).includes(o.state));
  const completed = past.filter((o) => o.state === 'collected' || o.state === 'delivered');
  const amountPaise = completed.reduce((sum, o) => sum + o.itemTotalPaise, 0);
  // Live: 7-day totals from the server's records (#351), like driver
  // earnings (#44). Demo, or a server that can't answer yet: summed from
  // the orders listed below and labelled as such — never "Total sales",
  // since the loaded page is only the newest 100 orders.
  const salesQuery = useShopSales();
  // Until the first orders fetch settles, ₹0 fallback stats / "no orders"
  // would be a guess (#410); cached orders still show as ready.
  const loadState = ordersLoadState({
    demo: DEMO_MODE, isLoading: query.isLoading,
    isError: query.isError, count: orders.length,
  });
  const week = salesQuery.data;
  return (
    <Screen
      refreshing={refreshing || query.isRefetching}
      onRefresh={!DEMO_MODE ? () => {
        setRefreshing(true);
        Promise.all([query.refetch(), salesQuery.refetch()])
          .finally(() => setRefreshing(false));
      } : undefined}>
      <AppHeader title={t('history')} subtitle={t('salesSummary')} />
      {loadState === 'loading' ? (
        <><Notice tone="info" icon="cloud-outline">{t('serverWaking')}</Notice><SkeletonCard /></>
      ) : null}
      {loadState === 'error' ? (
        <ErrorState message={t('networkError')} onRetry={() => { void query.refetch(); }} />
      ) : null}
      {/* Cached orders stay on screen after a failed refresh (#607, like
          Home/Orders #524), but past orders / 7-day sales must not read
          as current. Count covers older pages already loaded too. */}
      {showStaleOrdersNotice({
        demo: DEMO_MODE, isError: query.isError, count: allOrders.length,
      }) ? (
        <Notice tone="warn" icon="alert-circle-outline">{t('networkError')}</Notice>
      ) : null}
      {!DEMO_MODE && week ? (
        <FadeInView index={1}>
          <View style={{ flexDirection: 'row', gap: 12 }}>
            <StatCard index={1} icon="cash-multiple" pastel={0}
              value={`₹${rupees(week.totals.salesPaise)}`} label={t('statSales7Days')} />
            <StatCard index={2} icon="receipt-text-check-outline" pastel={3}
              value={String(week.totals.orders)} label={t('statOrders7Days')} />
          </View>
        </FadeInView>
      ) : !DEMO_MODE && salesQuery.isLoading ? (
        <SkeletonCard />
      ) : loadState !== 'ready' ? null : (
        <FadeInView index={1}>
          <View style={{ flexDirection: 'row', gap: 12 }}>
            <StatCard index={1} icon="cash-multiple" pastel={0}
              value={`₹${rupees(amountPaise)}`} label={t('salesOnOrdersBelow')} />
            <StatCard index={2} icon="receipt-text-check-outline" pastel={3}
              value={String(completed.length)} label={t('orders')} />
          </View>
        </FadeInView>
      )}
      {loadState === 'ready' || past.length > 0 ? (
        <SectionTitle>{t('orderHistory')}</SectionTitle>
      ) : null}
      {past.length === 0 ? (
        loadState === 'ready' ? (
          // Active orders but none past yet (#571): say so and point to
          // the Orders tab instead of claiming there are no orders.
          historyEmptyState(allOrders.length, past.length) === 'noPastOrders' ? (
            <EmptyState title={t('noOrdersInFilter')} kind="basket"
              actionLabel={t('orders')} actionIcon="receipt-text-outline"
              onAction={() => router.push('/orders')} />
          ) : (
            // #779: no orders ever — point a first-time owner at today's
            // stock/prices instead of a dead end (same as Orders).
            <EmptyState title={t('noOrders')} kind="basket"
              hint={t('stockReminder')}
              actionLabel={t('updateStock')} actionIcon="package-variant-closed"
              onAction={() => router.push('/stock')} />
          )
        ) : null
      ) : past.map((order, i) => (
        <OrderCard key={order.id} index={i + 2} order={order}
          onPress={() => router.push(`/order/${order.id}`)} />
      ))}
      {olderError ? <Notice tone="warn" icon="alert-circle-outline">{t('networkError')}</Notice> : null}
      {showMore ? (
        <SecondaryButton label={t('showMore')} icon="history"
          disabled={loadingOlder} onPress={() => { void loadOlder(); }} />
      ) : null}
    </Screen>
  );
}
