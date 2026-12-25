import React, { useEffect, useState } from 'react';
import { ScrollView } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import {
  AppHeader, Chip, EmptyState, ErrorState, Notice, Screen, SkeletonCard,
} from '@rythulink/ui';
import { useT } from '@rythulink/i18n';
import { DEMO_MODE, refundOpen } from '@rythulink/api';
import { OrderCard } from '../src/components';
import { ACTIVE_STATES, useShop } from '../src/store';
import { useLiveShopOrders } from '../src/hooks';
import {
  FILTER_LABEL, allOrdersFallbackCount, filterOrders, sortByUrgency, type OrderFilter,
} from '../src/orders';
import { showOrderFilterCounts, showStaleOrdersNotice } from '../src/orders-load-state';

const FILTERS: OrderFilter[] = ['all', 'new', 'payment', 'pack', 'handover'];

export default function Orders() {
  const { t } = useT();
  const router = useRouter();
  const active = sortByUrgency(useShop((s) => s.orders)
    .filter((o) => (ACTIVE_STATES as readonly string[]).includes(o.state) || refundOpen(o)));
  // All loaded orders, so a stale "No orders" (none active) still warns.
  const loadedCount = useShop((s) => s.orders.length);
  const query = useLiveShopOrders(true);
  const [refreshing, setRefreshing] = useState(false);
  const params = useLocalSearchParams<{ filter?: string }>();
  const [filter, setFilter] = useState<OrderFilter>(
    FILTERS.includes(params.filter as OrderFilter) ? (params.filter as OrderFilter) : 'all');
  // Home's stat cards link here with ?filter=…; follow later links too.
  useEffect(() => {
    if (FILTERS.includes(params.filter as OrderFilter)) setFilter(params.filter as OrderFilter);
  }, [params.filter]);
  const orders = filterOrders(active, filter);
  const fallback = allOrdersFallbackCount(filter, active.length, orders.length);
  // No "(0)" on the chips until the first fetch settles (#516): above
  // the skeleton/error state a zero count is a guess, not a fact.
  const showCounts = showOrderFilterCounts({
    demo: DEMO_MODE, isLoading: query.isLoading,
    isError: query.isError, count: active.length,
  });
  return (
    <Screen
      refreshing={refreshing || query.isRefetching}
      onRefresh={!DEMO_MODE ? () => {
        setRefreshing(true);
        query.refetch().finally(() => setRefreshing(false));
      } : undefined}>
      <AppHeader title={t('orders')} subtitle={t('shopHomeSub')} />
      {/* Cached orders stay on screen after a failed poll (#524), but
          chip counts/list must not read as current. */}
      {showStaleOrdersNotice({
        demo: DEMO_MODE, isError: query.isError, count: loadedCount,
      }) ? (
        <Notice tone="warn" icon="alert-circle-outline">{t('networkError')}</Notice>
      ) : null}
      {/* Filter by what the shop has to do: new / waiting payment / pack / hand over. */}
      <ScrollView horizontal showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ gap: 8, paddingVertical: 4 }}>
        {FILTERS.map((f) => {
          const count = filterOrders(active, f).length;
          return (
            <Chip key={f} selected={filter === f} onPress={() => setFilter(f)}
              label={showCounts ? `${t(FILTER_LABEL[f])} (${count})` : t(FILTER_LABEL[f])} />
          );
        })}
      </ScrollView>
      {!DEMO_MODE && query.isLoading && active.length === 0 ? (
        <><Notice tone="info" icon="cloud-outline">{t('serverWaking')}</Notice><SkeletonCard /></>
      ) : !DEMO_MODE && query.isError && active.length === 0 ? (
        <ErrorState message={t('networkError')} onRetry={() => { void query.refetch(); }} />
      ) : orders.length === 0 ? (
        <EmptyState title={filter === 'all' ? t('noOrders') : t('noOrdersInFilter')} kind="basket"
          // #779: a first-time owner with no orders yet gets the one
          // useful next step (check today's stock/prices), not a dead end.
          {...(filter === 'all' ? {
            hint: t('stockReminder'),
            actionLabel: t('updateStock'),
            actionIcon: 'package-variant-closed' as const,
            onAction: () => router.push('/stock'),
          } : fallback !== null ? {
            actionLabel: `${t('filterAll')} (${fallback})`,
            actionIcon: 'format-list-bulleted' as const,
            onAction: () => setFilter('all'),
          } : {})} />
      ) : orders.map((order, i) => (
        <OrderCard key={order.id} index={i + 1} order={order}
          onPress={() => router.push(`/order/${order.id}`)} />
      ))}
    </Screen>
  );
}
