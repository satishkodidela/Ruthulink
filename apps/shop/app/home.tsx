import React, { useRef, useState } from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';
import {
  AppHeader, Body, EmptyState, ErrorState, Notice, PrimaryButton, Screen,
  SecondaryButton, SectionHeader, SkeletonCard, StatCard, Card, FadeInView,
  BarChart, useTheme, showToast, ToggleRow,
} from '@rythulink/ui';
import { useT } from '@rythulink/i18n';
import { DEMO_MODE, rupees, useSession } from '@rythulink/api';
import { OrderCard } from '../src/components';
import { MY_SHOP, syncAction } from '../src/lib';
import { ACTIVE_STATES, useShop } from '../src/store';
import { useLiveShopOrders, useLiveShopStock, useShopSales } from '../src/hooks';
import { enableOrderAlerts } from '../src/alerts';
import { AlertPrompt, shouldShowAlertPrompt } from '../src/AlertPrompt';
import { FirstStockChecklist, shouldShowFirstStockChecklist } from '../src/first-stock-checklist';
import { ordersLoadState, showStaleOrdersNotice } from '../src/orders-load-state';
import {
  SALE_STATES, actionsFirst, daysUntil, isToday, needsShopAction, openSyncOutcome, salesByDay, salesWindowMayBeShort, serverWeekSales, sortByUrgency,
} from '../src/orders';

export default function Home() {
  const { t } = useT();
  const router = useRouter();
  const orders = useShop((s) => s.orders);
  const shopName = useShop((s) => s.shopName);
  const profile = useShop((s) => s.profile);
  const isOpen = useShop((s) => s.isOpen);
  const setOpen = useShop((s) => s.setOpen);
  const alertsOn = useShop((s) => s.alertsOn);
  const setAlertsOn = useShop((s) => s.setAlertsOn);
  const alertPromptDismissed = useShop((s) => s.alertPromptDismissed);
  const setAlertPromptDismissed = useShop((s) => s.setAlertPromptDismissed);
  const sessionName = useSession((s) => s.name);
  const stock = useShop((s) => s.stock);
  const ordersQuery = useLiveShopOrders(true);
  const stockQuery = useLiveShopStock();
  const salesQuery = useShopSales();
  const [refreshing, setRefreshing] = useState(false);
  const [alertsDenied, setAlertsDenied] = useState(false);
  const [alertsBusy, setAlertsBusy] = useState(false);
  const alertsBusyRef = useRef(false);
  const [opening, setOpening] = useState(false);
  const theme = useTheme();

  const newOrders = orders.filter((o) => o.state === 'requested');
  const active = orders.filter((o) => (ACTIVE_STATES as readonly string[]).includes(o.state));
  // One list of what the shop must do now, most urgent first (new requests,
  // payments to check, packing, handover) instead of only new requests.
  const todo = sortByUrgency(orders.filter(needsShopAction));
  // Server sales (#357): same IST completion-day numbers as History, so
  // Home and History agree and a full loaded page cannot undercount.
  // Demo/offline/server-error falls back to the loaded orders, caveated.
  const serverWeek = DEMO_MODE ? [] : serverWeekSales(salesQuery.data?.days ?? []);
  const hasServerSales = serverWeek.length > 0;
  const salesToday = hasServerSales
    ? serverWeek[serverWeek.length - 1]!.paise
    : orders
      .filter((o) => SALE_STATES.includes(o.state) && isToday(o.createdAt))
      .reduce((sum, o) => sum + o.itemTotalPaise, 0);
  const licenceDays = daysUntil(profile?.authorisationExpiry);
  const weekSales = hasServerSales ? serverWeek : salesByDay(orders);
  const weekHasSales = weekSales.some((d) => d.paise > 0);

  const openShop = () => {
    if (opening) return;
    setOpening(true);
    setOpen(true);
    void syncAction('/shops/me', 'PATCH', { is_open: true }).then((result) => {
      setOpening(false);
      const outcome = openSyncOutcome(result);
      if (outcome.revert) { setOpen(false); showToast(t('errorGeneric'), 'alert-circle-outline'); }
      // Queued offline (#474): not open on the server yet — say so.
      else if (outcome.messageKey) showToast(t(outcome.messageKey), 'cloud-upload-outline');
      else showToast(t('shopOpen'), 'storefront-outline');
    });
  };

  const turnOnAlerts = () => {
    // Single-flight (#697): the prompt and the alerts toggle both land
    // here; a second tap while the permission/token flow runs must not
    // re-fire it. The prompt shows the busy state meanwhile.
    if (alertsBusyRef.current) return;
    alertsBusyRef.current = true;
    setAlertsBusy(true);
    setAlertsDenied(false);
    void enableOrderAlerts().then((granted) => {
      if (granted) { setAlertsOn(true); setAlertPromptDismissed(true); }
      else setAlertsDenied(true);
    }).finally(() => {
      alertsBusyRef.current = false;
      setAlertsBusy(false);
    });
  };

  const showAlertPrompt = shouldShowAlertPrompt(alertsOn, alertPromptDismissed);
  // Until the first orders fetch settles, zero stats / "all caught up"
  // would be a guess (#410); cached orders still show as ready.
  const loadState = ordersLoadState({
    demo: DEMO_MODE, isLoading: ordersQuery.isLoading,
    isError: ordersQuery.isError, count: orders.length,
  });
  // No product listed with quantity > 0 = farmers cannot order anything
  // yet (#759). Unknown stock (loading/failed fetch) shows nothing new.
  const showFirstStock = shouldShowFirstStockChecklist({
    demo: DEMO_MODE, isSuccess: stockQuery.isSuccess,
    isError: stockQuery.isError, stock,
  });

  // Orders waiting on the shop come first (#255): a new order has a
  // 30-minute accept window, so it must be on the first screen.
  const statsSection = (
    <>
      {/* Two big numbers on one row, sales on its own row so long rupee
          amounts and Telugu labels never squeeze into a third column. */}
      <FadeInView index={1}>
        <View style={{ flexDirection: 'row', gap: 12 }}>
          <StatCard index={1} icon="bell-ring-outline" pastel={1}
            value={String(newOrders.length)} label={t('statNewOrders')}
            onPress={() => router.replace('/orders?filter=new' as never)} />
          <StatCard index={2} icon="receipt-text-outline" pastel={3}
            value={String(active.length)} label={t('statActiveOrders')}
            onPress={() => router.replace('/orders' as never)} />
        </View>
      </FadeInView>
      <StatCard index={3} icon="cash-multiple" pastel={0}
        value={`₹${rupees(salesToday)}`} label={t('statSalesToday')}
        onPress={() => router.push('/history')} />

      {/* A switch (not a one-off button) so owners can see and change the
          alert setting at any time. */}
      <Card index={2}>
        <ToggleRow
          label={t('orderAlerts')}
          sub={alertsOn ? t('soundAlertNote') : t('orderAlertsOffHint')}
          value={alertsOn}
          onChange={(on) => { if (on) turnOnAlerts(); else { setAlertsOn(false); setAlertsDenied(false); } }}
        />
        {alertsDenied && !showAlertPrompt ? <Notice tone="warn" icon="bell-off-outline">{t('alertsDenied')}</Notice> : null}
      </Card>
    </>
  );
  const actionSection = (
    <>
      <SectionHeader title={todo.length ? t('needsAction', { count: todo.length }) : t('needsActionNone')}
        actionLabel={t('viewAll')} onAction={() => router.push('/orders')} />
      {todo.length === 0 ? (
        <EmptyState title={t('allCaughtUp')} hint={t('stockReminder')} kind="basket" />
      ) : todo.map((order, i) => (
        <OrderCard key={order.id} index={i + 3} order={order}
          onPress={() => router.push(`/order/${order.id}`)} />
      ))}
    </>
  );

  return (
    <Screen
      refreshing={refreshing || ordersQuery.isRefetching}
      onRefresh={!DEMO_MODE ? () => {
        setRefreshing(true);
        Promise.all([ordersQuery.refetch(), stockQuery.refetch(), salesQuery.refetch()])
          .finally(() => setRefreshing(false));
      } : undefined}
      bottom={<PrimaryButton label={t('updateStock')} icon="package-variant-closed"
        onPress={() => router.push('/stock')} />}>
      <AppHeader eyebrow={shopName || sessionName || (DEMO_MODE ? MY_SHOP.name : undefined)}
        title={t('appShop')} subtitle={t('shopHomeSub')} />
      {loadState === 'loading' ? (
        <><Notice tone="info" icon="cloud-outline">{t('serverWaking')}</Notice><SkeletonCard /></>
      ) : null}
      {loadState === 'error' ? (
        <ErrorState message={t('networkError')} onRetry={() => { void ordersQuery.refetch(); }} />
      ) : null}
      {/* Cached orders stay on screen after a failed poll (#524), but
          must not read as current — stats/"all caught up" may be old. */}
      {showStaleOrdersNotice({
        demo: DEMO_MODE, isError: ordersQuery.isError, count: orders.length,
      }) ? (
        <Notice tone="warn" icon="alert-circle-outline">{t('networkError')}</Notice>
      ) : null}

      {profile && !isOpen ? (
        <Card index={0}>
          <Notice tone="warn" icon="store-off-outline">{t('shopClosedBanner')}</Notice>
          <SecondaryButton label={opening ? t('loading') : t('openShopNow')} icon="storefront-outline"
            disabled={opening} onPress={openShop} />
        </Card>
      ) : null}
      {licenceDays !== null && licenceDays <= 30 ? (
        <Notice tone="warn" icon="shield-alert-outline">
          {licenceDays < 0 ? t('licenceExpiredRenew') : t('licenceExpiresSoon', { days: licenceDays })}
        </Notice>
      ) : null}

      {/* Nothing listed with quantity > 0 yet: orders cannot come in
          until price + quantity are added and the shop stays open (#759). */}
      {showFirstStock ? (
        <FirstStockChecklist index={1} onAddStock={() => router.push('/stock')} />
      ) : null}

      {/* Until the owner turns alerts on or says not now (#258). */}
      {showAlertPrompt ? (
        <AlertPrompt index={1} denied={alertsDenied} busy={alertsBusy} onTurnOn={turnOnAlerts}
          onDismiss={() => setAlertPromptDismissed(true)} />
      ) : null}

      {loadState === 'ready' ? (actionsFirst(todo)
        ? <>{actionSection}{statsSection}</>
        : <>{statsSection}{actionSection}</>) : null}

      {DEMO_MODE ? (
        <Card index={2}>
          <SectionHeader title={t('last7DaysSales')} />
          <BarChart
            color={theme.accent}
            data={[4200, 5100, 3800, 6400, 5900, 7200].map((v, i) => ({
              label: t((['dayThu', 'dayFri', 'daySat', 'daySun', 'dayMon', 'dayTue'] as const)[i]!),
              value: v, display: `₹${(v / 1000).toFixed(1)}k`,
            })).concat([{
              label: t('todayShort'),
              value: Math.max(900, Math.round(salesToday / 100)),
              display: `₹${(Math.max(900, Math.round(salesToday / 100)) / 1000).toFixed(1)}k`,
            }])}
          />
        </Card>
      ) : weekHasSales ? (
        <Card index={2}>
          <SectionHeader title={t('last7DaysSales')} />
          <BarChart
            color={theme.accent}
            data={weekSales.map((d) => ({
              label: t(d.labelKey),
              value: d.paise,
              display: d.paise >= 100_000 ? `₹${(d.paise / 100_000).toFixed(1)}k` : `₹${rupees(d.paise)}`,
            }))}
          />
          {!hasServerSales && salesWindowMayBeShort(orders) ? (
            <Body muted>{t('salesChartRecentOnly')}</Body>
          ) : null}
        </Card>
      ) : null}
      <SecondaryButton label={t('history')} icon="history" onPress={() => router.push('/history')} />
    </Screen>
  );
}
