import React, { useState } from 'react';
import { useRouter } from 'expo-router';
import {
  AppHeader, EmptyState, ErrorState, Notice, Screen, SectionHeader, SkeletonCard,
} from '@rythulink/ui';
import { useT } from '@rythulink/i18n';
import { DEMO_MODE, orderWeightKg } from '@rythulink/api';
import { BatchCard, TripCard } from '../src/components';
import { MY_DRIVER, noOffersKnown, offerBatches, orderActiveStops } from '../src/lib';
import { progressFor, useDelivery } from '../src/store';
import { useAcceptTrip, useLiveTrips } from '../src/hooks';
import { showStaleTripsNotice } from '../src/trips-load-state';
import { useOnlineToggle } from '../src/online';

export default function Trips() {
  const { t } = useT();
  const router = useRouter();
  // Shared with Home/Profile (#253): same server save, alert opt-in and
  // rollback if the server refuses, so going online here behaves the same.
  const { isOnline, change, error: onlineError } = useOnlineToggle();
  const orders = useDelivery((s) => s.orders);
  const progress = useDelivery((s) => s.progress);
  const [refreshing, setRefreshing] = useState(false);
  const query = useLiveTrips(true);

  const offers = orders.filter(
    (o) => o.fulfilment === 'delivery'
      && (o.state === 'awaiting_driver' || o.state === 'requested')
      && progressFor(progress, o).stage === 'offer',
  );
  const active = orderActiveStops(orders.filter((o) => {
    const stage = progressFor(progress, o).stage;
    return stage === 'toShop' || stage === 'bags' || stage === 'handover' || stage === 'returning';
  }), (o) => progressFor(progress, o).stage);

  const { accept, acceptBatch, pass, acceptError, acceptingIds, acceptBusy } = useAcceptTrip(() => query.refetch());
  // Demo mode has no server-side free capacity: use the demo vehicle less active loads.
  const demoFreeKg = DEMO_MODE
    ? Math.max(0, MY_DRIVER.capacityKg - active.reduce((s, o) => s + orderWeightKg(o), 0)) : null;
  const batches = isOnline ? offerBatches(offers, demoFreeKg) : [];
  // #478: no "No trips right now" claim until offers are actually known.
  const noOffers = noOffersKnown({
    demoMode: DEMO_MODE, knownOrders: orders.length, offers: offers.length,
    isLoading: query.isLoading, isError: query.isError,
  });

  return (
    <Screen
      refreshing={refreshing || query.isRefetching}
      onRefresh={() => {
        setRefreshing(true);
        if (DEMO_MODE) { setTimeout(() => setRefreshing(false), 700); return; }
        query.refetch().finally(() => setRefreshing(false));
      }}
    >
      <AppHeader title={t('trips')} subtitle={t('deliveryHomeSub')} />
      {acceptError ? <Notice tone="warn" icon="alert-circle-outline">{acceptError}</Notice> : null}
      {onlineError ? <Notice tone="warn" icon="alert-circle-outline">{onlineError}</Notice> : null}
      {!DEMO_MODE && query.isLoading && orders.length === 0 ? (
        <><Notice tone="info" icon="cloud-outline">{t('serverWaking')}</Notice><SkeletonCard /></>
      ) : null}
      {!DEMO_MODE && query.isError && orders.length === 0 ? (
        <ErrorState message={t('networkError')} onRetry={() => { void query.refetch(); }} />
      ) : null}
      {/* #530: a failed poll with orders already loaded must not leave the
          stale offers / "No trips" looking current. */}
      {showStaleTripsNotice({ demo: DEMO_MODE, isError: query.isError, orderCount: orders.length }) ? (
        <Notice tone="warn" icon="alert-circle-outline">{t('networkError')}</Notice>
      ) : null}
      {active.length > 0 ? (
        <>
          <SectionHeader title={t('activeTrip')} />
          {active.map((order, i) => (
            <TripCard key={order.id} index={i + 1} order={order}
              onPress={() => router.push(`/trip/${order.id}`)} />
          ))}
        </>
      ) : null}
      <SectionHeader title={t('tripOffers')} />
      {!isOnline ? (
        <>
          <Notice icon="wifi-off">{t('offline')}</Notice>
          {/* #378: offline here was a dead end — explain and let the driver
              go online in one tap instead of hunting for the Home switch. */}
          {/* #799: offline title must not say "Stay online" (that is noTrips,
              kept for the online zero-offers state below). */}
          <EmptyState title={t('noTripsOffline')} hint={t('goOnlineHint')} kind="truck"
            actionLabel={t('goOnline')} actionIcon="wifi"
            onAction={() => change(true)} />
        </>
      ) : noOffers ? (
        <EmptyState title={t('noTrips')} kind="truck" />
      ) : null}
      {batches.map((batch, i) => (
        <BatchCard key={`batch-${batch.shopId}`} index={i + 2} batch={batch}
          acceptBusy={acceptBusy}
          accepting={batch.orders.some((o) => acceptingIds.includes(o.id))}
          onAcceptAll={() => { void acceptBatch(batch.orders); }} />
      ))}
      {isOnline && offers.length > 0 ? offers.map((order, i) => (
        <TripCard
          key={order.id} index={i + 2}
          order={order}
          onPress={() => router.push(`/trip/${order.id}`)}
          acceptBusy={acceptBusy} accepting={acceptingIds.includes(order.id)}
          onAccept={() => accept(order)}
          onPass={() => { void pass(order); }}
        />
      )) : null}
    </Screen>
  );
}
