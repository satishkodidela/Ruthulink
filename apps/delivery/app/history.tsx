import React, { useState } from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';
import {
  AppHeader, EmptyState, ErrorState, Notice, Screen, SecondaryButton, SectionTitle,
  SkeletonCard, StatCard, FadeInView, Body, BarChart, Card, SectionHeader, useTheme,
} from '@rythulink/ui';
import { useT } from '@rythulink/i18n';
import { DEMO_MODE, ORDERS_PAGE_SIZE, fetchOrders, rupees, type Order } from '@rythulink/api';
import { TripCard } from '../src/components';
import { hasOlderOrders, mergeOrderPages } from '../src/history-paging';
import { historyKnown, pastTrips, showHistoryEmpty } from '../src/history-state';
import { useDelivery } from '../src/store';
import { useDriverEarnings, useLiveTrips } from '../src/hooks';
import { earningsDayLabel } from '../src/lib';

export default function History() {
  const { t } = useT();
  const router = useRouter();
  const orders = useDelivery((s) => s.orders);
  const query = useLiveTrips();
  const [refreshing, setRefreshing] = useState(false);
  // Older pages loaded via Show more (#388). Kept locally so a
  // pull-to-refresh refetch of the newest page (which replaces the store)
  // never loses them; mergeOrderPages dedupes any overlap at render.
  const [older, setOlder] = useState<Order[]>([]);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [lastPageSize, setLastPageSize] = useState<number | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderError, setOlderError] = useState(false);
  const allOrders = mergeOrderPages(orders, older);
  const firstPageSize = query.data?.myOrdersCount ?? 0;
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
  const past = pastTrips(allOrders);
  const delivered = past.filter((o) => o.state === 'delivered');
  const theme = useTheme();
  const earningsPaise = delivered.reduce((sum, o) => sum + o.deliveryFeePaise, 0);
  // Live: totals and chart come from the server's records for the last 7 days
  // (#44). Demo, or a server that can't answer yet: summed from the trips
  // listed below, labelled as such.
  const earningsQuery = useDriverEarnings();
  // #490: no "No trips" / ₹0-earned claim until past trips are known.
  const tripsKnown = historyKnown({
    demoMode: DEMO_MODE, knownOrders: orders.length,
    isLoading: query.isLoading, isError: query.isError,
  });
  const week = earningsQuery.data;
  const weekHasTrips = Boolean(week && week.totals.trips > 0);
  return (
    <Screen
      refreshing={refreshing || query.isRefetching}
      onRefresh={!DEMO_MODE ? () => {
        setRefreshing(true);
        Promise.all([query.refetch(), earningsQuery.refetch()]).finally(() => setRefreshing(false));
      } : undefined}>
      <AppHeader title={t('tripHistory')} subtitle={t('deliveryHomeSub')} />
      {!DEMO_MODE && query.isLoading && orders.length === 0 ? (
        <><Notice tone="info" icon="cloud-outline">{t('serverWaking')}</Notice><SkeletonCard /></>
      ) : null}
      {!DEMO_MODE && query.isError && orders.length === 0 ? (
        <ErrorState message={t('networkError')} onRetry={() => { void query.refetch(); }} />
      ) : null}
      <SectionTitle>{t('earnings')}</SectionTitle>
      {!DEMO_MODE && week ? (
        <FadeInView index={1}>
          <View style={{ flexDirection: 'row', gap: 12 }}>
            <StatCard index={1} icon="cash-multiple" pastel={2}
              value={`₹${rupees(week.totals.earnedPaise)}`} label={t('statEarned7Days')}
              sub={t('earningsSplit', {
                received: rupees(week.totals.receivedPaise), pending: rupees(week.totals.pendingPaise),
              })} />
            <StatCard index={2} icon="truck-check-outline" pastel={0}
              value={String(week.totals.trips)} label={t('statTrips7Days')}
              sub={t('earningsMethods', {
                cash: rupees(week.totals.cashPaise), upi: rupees(week.totals.upiPaise),
              })} />
          </View>
        </FadeInView>
      ) : !DEMO_MODE && (earningsQuery.isLoading || !tripsKnown) ? (
        <SkeletonCard />
      ) : (
        <FadeInView index={1}>
          <View style={{ flexDirection: 'row', gap: 12 }}>
            <StatCard index={1} icon="cash-multiple" pastel={2}
              value={`₹${rupees(earningsPaise)}`} label={t('earnedOnTripsBelow')} />
            <StatCard index={2} icon="truck-check-outline" pastel={0}
              value={String(delivered.length)} label={t('statTripsDelivered')} />
          </View>
        </FadeInView>
      )}
      {DEMO_MODE ? (
      <Card index={2}>
        <SectionHeader title={t('last7DaysEarnings')} />
        <BarChart
          color={theme.accent}
          data={[200, 350, 150, 400, 300, 450].map((v, i) => ({
            label: t((['dayThu', 'dayFri', 'daySat', 'daySun', 'dayMon', 'dayTue'] as const)[i]!),
            value: v, display: `₹${v}`,
          })).concat([{
            label: t('todayShort'),
            value: Math.max(100, Math.round(earningsPaise / 100)),
            display: `₹${Math.max(100, Math.round(earningsPaise / 100))}`,
          }])}
        />
      </Card>
      ) : week && weekHasTrips ? (
      <Card index={2}>
        <SectionHeader title={t('last7DaysEarnings')} />
        <BarChart
          color={theme.accent}
          data={week.days.map((d, i) => ({
            label: t(earningsDayLabel(d.date, i === week.days.length - 1)),
            value: d.earnedPaise,
            display: `₹${rupees(d.earnedPaise)}`,
          }))}
        />
      </Card>
      ) : null}
      <Body muted>{t('deliveryFeeNote')}</Body>
      {showHistoryEmpty({
        demoMode: DEMO_MODE, knownOrders: orders.length,
        isLoading: query.isLoading, isError: query.isError, pastCount: past.length,
      }) ? (
        <EmptyState title={t('noPastTrips')} hint={t('noPastTripsHint')} kind="truck"
          actionLabel={t('tripOffers')} actionIcon="truck-delivery-outline"
          onAction={() => router.push('/trips')} />
      ) : past.map((order, i) => (
        <TripCard key={order.id} index={i + 2} order={order}
          onPress={() => router.push(`/trip/${order.id}`)} />
      ))}
      {olderError ? <Notice tone="warn" icon="alert-circle-outline">{t('networkError')}</Notice> : null}
      {showMore ? (
        <SecondaryButton label={t('showMore')} icon="history"
          disabled={loadingOlder} onPress={() => { void loadOlder(); }} />
      ) : null}
    </Screen>
  );
}
