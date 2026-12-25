import React, { useEffect, useRef, useState } from 'react';
import { Linking, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import {
  Screen, AppHeader, Card, Title, Body, SectionTitle, Badge, Notice,
  PrimaryButton, SecondaryButton, TextField, Row, Chip, Caption,
  ProgressStepper, TicketCard, Banner, PulseDot, RouteArt, useTheme,
  SkeletonCard, ErrorState, DriverTrackingCard,
} from '@rythulink/ui';
import { useT, disputeReasonText, localiseTime, rejectReasonText, type TranslationKey } from '@rythulink/i18n';
import {
  ApiError, DEMO_MODE, api, demoProducts, demoShops, driverMapsUrl, driverTracking, fetchOrder,
  isFeeFirst, isNetworkError, orderStateKey, refundOpen, rupees, useCatalogue, useSession, type Order, type OrderState,
} from '@rythulink/api';
import { useFarmer } from '../../src/store';
import { orderItemDisplayName } from '../../src/orderItemName';
import { showStaleOrderNotice, staleOrderRetryState } from '../../src/orderHistory';
import { openDriverMap } from '../../src/driverMap';
import { isUpiId, upiPayUrl } from '../../src/upi';
import { canCancel, canCancelNotPaid, canDispute, canPay, nextCancelStep, orderStateBadge, payMinutesLeft, ratingSelection, slotLabelKey, stopPolling, type CancelStep } from '../../src/orderActions';
import { FeeFirstPay } from '../../src/FeeFirstPay';
import { BillCard } from '../../src/BillCard';
import { RefundCard } from '../../src/RefundCard';
import { AlertPrompt } from '../../src/AlertPrompt';
import { openCallShop } from '../../src/callShop';

const FLOW: OrderState[] = ['requested', 'accepted', 'awaiting_driver', 'awaiting_payment', 'paid', 'ready', 'out_for_delivery', 'delivered'];

export default function OrderPage() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { t, lang } = useT();
  const router = useRouter();
  const theme = useTheme();
  const loggedIn = useSession((s) => s.loggedIn);
  const catalogue = useCatalogue((s) => s.products);
  const orders = useFarmer((s) => s.orders);
  const updateOrder = useFarmer((s) => s.updateOrder);
  const addOrder = useFarmer((s) => s.addOrder);
  const local = orders.find((o) => o.id === id);
  // #408: null = not picked yet, so the rating already given is preselected
  // (order may arrive after first render via the poll query).
  const [stars, setStars] = useState<number | null>(null);
  const [driverStars, setDriverStars] = useState<number | null>(null);
  const [report, setReport] = useState('');
  const [notice, setNotice] = useState('');
  // How the farmer just said they pay, until the refreshed order says so
  // itself. Not a notice: that stayed on screen after the shop had confirmed.
  const [declared, setDeclared] = useState<'upi' | 'cash' | null>(null);
  // #138: the farmer opens their UPI app first, then confirms they paid.
  const [upiOpened, setUpiOpened] = useState(false);
  const [upiNoApp, setUpiNoApp] = useState(false);
  const [error, setError] = useState('');
  // #655: driver-map tap failure must be visible, not silent.
  const [mapFailed, setMapFailed] = useState(false);
  const [callFailed, setCallFailed] = useState(false);
  // #424: cancel is two-step; first tap only opens the confirm card.
  const [cancelStep, setCancelStep] = useState<CancelStep>('idle');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  // #436: re-render on a tick so payment actions vanish the moment the
  // payment deadline passes, even between polls / on a local order.
  const [, setTick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, []);

  const isServerOrder = !DEMO_MODE && loggedIn
    && /^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(String(id ?? ''));
  // Live updates: poll the real order (15s; push also sent on each change).
  const query = useQuery({
    queryKey: ['order', id],
    enabled: isServerOrder,
    queryFn: () => fetchOrder(String(id)),
    refetchInterval: (q) => (q.state.data && stopPolling(q.state.data) ? false : 15_000),
  });
  useEffect(() => {
    if (query.data) addOrder(query.data);
    if (query.data?.paymentDeclared || (query.data && query.data.state !== 'awaiting_payment')) setDeclared(null);
  }, [query.data, addOrder]);

  const order: Order | undefined = query.data ?? local;

  if (!order) {
    if (isServerOrder && query.isLoading) {
      return (
        <Screen>
          <Notice tone="info" icon="cloud-outline">{t('serverWaking')}</Notice>
          <SkeletonCard /><SkeletonCard />
        </Screen>
      );
    }
    const notFound = !isServerOrder
      || (query.error instanceof ApiError && query.error.status === 404);
    return (
      <Screen bottom={<PrimaryButton label={t('orders')} icon="receipt-text-outline" onPress={() => router.replace('/orders')} />}>
        <AppHeader title={t('orderTracking')} />
        <ErrorState
          message={notFound ? t('orderNotFound') : t('networkError')}
          onRetry={notFound ? undefined : () => { void query.refetch(); }}
        />
      </Screen>
    );
  }

  const shop = DEMO_MODE ? demoShops.find((s) => s.id === order.shopId) : undefined;
  const upiId = order.shopUpiId || shop?.upiId || '';
  const upiUrl = upiPayUrl({
    upiId, payeeName: order.shopName, amountPaise: order.itemTotalPaise,
    note: `RUTHU order ${order.id.slice(0, 8).toUpperCase()}`,
  });

  /**
   * Run a farmer action. Server orders: call the API first and only update
   * local state on success (a rejected action must not look done). Demo /
   * local orders update locally. Returns true on success.
   */
  const act = async (
    path: string,
    body: unknown,
    patch: Partial<Order>,
    successNotice?: string,
  ): Promise<boolean> => {
    if (busyRef.current) return false;
    busyRef.current = true;
    setBusy(true);
    setError('');
    try {
      if (isServerOrder) {
        await api(path, { method: 'POST', body: body ? JSON.stringify(body) : undefined });
        void query.refetch();
      }
      updateOrder(order.id, patch);
      if (successNotice) setNotice(successNotice);
      return true;
    } catch (e) {
      setError(isNetworkError(e) ? t('networkError') : t('errorGeneric'));
      return false;
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const flow = order.fulfilment === 'pickup'
    ? FLOW.filter((s) => s !== 'awaiting_driver' && s !== 'out_for_delivery')
    : FLOW;
  const idx = flow.indexOf(order.state === 'collected' ? 'delivered' : order.state);
  const live = idx >= 0 && idx < flow.length - 1;
  const stateLabel = t(orderStateKey(order));
  // Fee first: the driver's fee now, the bags at the door (FeeFirstPay).
  const feeFirst = isFeeFirst(order);
  const shopRating = ratingSelection(order.rating, stars);
  const driverRating = ratingSelection(order.driverRating, driverStars);
  const showDispute = canDispute(order);
  // The awaiting-driver card has its own cancel next to "switch to pickup".
  const showCancel = (canCancel(order) && order.state !== 'awaiting_driver') || canCancelNotPaid(order);
  const payingBy = order.paymentDeclared ? (order.paymentMethod ?? 'upi') : declared;
  // The clock stops once the farmer has said how they pay (server rule).
  const payLeft = order.state === 'awaiting_payment' && !payingBy ? payMinutesLeft(order) : null;
  const payOpen = canPay(order);
  const retryState = staleOrderRetryState(query.isFetching);
  // Farmers don't need the driver's position on the way back to the shop.
  const tracking = order.fulfilment === 'delivery' && order.state !== 'returning' ? driverTracking(order) : null;

  // #424: shared by both cancel locations (awaiting-driver card and below
  // the pay card). First tap asks; only the explicit Yes cancels.
  // After "I have paid", cancelling needs the farmer to say that no money
  // was sent (#710): it is the one case with nothing to give back.
  const notPaid = canCancelNotPaid(order);
  const onCancelEvent = (event: 'tap-cancel' | 'keep' | 'confirm') => {
    const next = nextCancelStep(cancelStep, event);
    setCancelStep(next.step);
    if (next.cancel) {
      void act(`/orders/${order.id}/cancel`, notPaid ? { not_paid: true } : undefined,
        { state: 'cancelled', cancelledBy: 'farmer', ...(notPaid ? { paymentDeclared: false } : {}) });
    }
  };
  const callShop = order.shopPhone ? (
    <SecondaryButton label={t('callShop')} icon="phone-outline"
      onPress={() => {
        setCallFailed(false);
        void openCallShop(order.shopPhone!, (u) => Linking.openURL(u))
          .then((ok) => { if (!ok) setCallFailed(true); });
      }} />
  ) : null;
  // The farmer paid and the bags are still in the shop: only the shop can
  // stop the order, because the shop has the money.
  const paidInShop = order.state === 'paid' || order.state === 'ready';
  const showCallShop = paidInShop || (feeFirst && order.state === 'out_for_delivery') || order.paymentRefused || refundOpen(order);
  const cancelControl = cancelStep === 'confirming' ? (
    <>
      <Title>{t(notPaid ? 'notPaidConfirmTitle' : 'cancelConfirmTitle')}</Title>
      <Body muted>{t(notPaid ? 'notPaidConfirmHint' : 'cancelConfirmHint')}</Body>
      <PrimaryButton label={t('keepOrder')} icon="check-circle-outline" disabled={busy}
        onPress={() => onCancelEvent('keep')} />
      <SecondaryButton label={t(notPaid ? 'notPaidConfirmYes' : 'yesCancelOrder')} icon="close-circle-outline" danger disabled={busy}
        onPress={() => onCancelEvent('confirm')} />
    </>
  ) : (
    <SecondaryButton label={t(notPaid ? 'notPaidCancel' : 'cancelOrder')} icon="close-circle-outline" danger disabled={busy}
      onPress={() => onCancelEvent('tap-cancel')} />
  );

  return (
    <Screen bottom={<PrimaryButton label={t('orders')} icon="receipt-text-outline" onPress={() => router.replace('/orders')} />}>
      <AppHeader
        eyebrow={[order.shopName, localiseTime(lang, order.createdAt)].filter(Boolean).join(' · ')}
        title={t('orderTracking')} subtitle={stateLabel}>
        <Row>
          {live ? <PulseDot /> : null}
          <Badge label={stateLabel} {...orderStateBadge(order.state)} />
        </Row>
      </AppHeader>

      {showStaleOrderNotice({
        loggedIn, demoMode: DEMO_MODE, isError: query.isError, hasOrder: Boolean(order),
      }) ? (
        <>
          <Notice tone="warn" icon="alert-circle-outline">{t('networkError')}</Notice>
          <SecondaryButton label={t(retryState.labelKey)} icon="refresh"
            disabled={retryState.disabled}
            onPress={() => { void query.refetch(); }} />
        </>
      ) : null}
      {error ? <Notice tone="warn" icon="alert-circle-outline">{error}</Notice> : null}
      {notice ? <Notice tone="ok">{notice}</Notice> : null}

      {isServerOrder && !stopPolling(order) && !(feeFirst && ['out_for_delivery', 'returning', 'returned'].includes(order.state)) ? <AlertPrompt /> : null}

      {order.state === 'rejected' && order.rejectReason ? (
        <Notice tone="warn" icon="store-remove-outline">
          {t('farmerRejectReason', { reason: rejectReasonText(lang, order.rejectReason) })}
        </Notice>
      ) : null}

      {order.state === 'cancelled' && order.cancelledBy === 'shop' && order.cancelReason ? (
        <Notice tone="warn" icon="store-remove-outline">
          {t('farmerCancelReason', { reason: rejectReasonText(lang, order.cancelReason) })}
        </Notice>
      ) : null}
      {order.state === 'cancelled' && order.cancelledBy === 'admin' ? (
        <Notice tone="info" icon="information-outline">{t('cancelledByTeam')}</Notice>
      ) : null}
      {order.state === 'disputed' && order.disputeReason ? (
        <Notice tone="info" icon="information-outline">
          {`${t('problemReported')}: ${disputeReasonText(lang, order.disputeReason)}`}
        </Notice>
      ) : null}
      {!feeFirst && order.state === 'awaiting_payment' && order.paymentRefused && !order.paymentDeclared ? (
        <Notice tone="warn" icon="cash-remove">{t('paymentRefusedFarmer')}</Notice>
      ) : null}
      <FeeFirstPay key={`${order.state}-${order.paymentRefused ? 'again' : 'first'}`} index={0} order={order} busy={busy}
        onPaid={() => void act(`/orders/${order.id}/pay`, { method: 'upi' }, { paymentMethod: 'upi', paymentDeclared: true })}
        onRefuse={(reason, note) => void act(`/orders/${order.id}/refuse`, { reason, ...(note ? { note } : {}) },
          { state: 'returning', refuseReason: reason }, t('refuseSent'))} />
      <RefundCard order={order} busy={busy}
        onAnswer={(received) => void act(`/orders/${order.id}/refund-received`, { received },
          { refundStatus: received ? 'received' : 'not_received' })} />
      {showCallShop && callShop ? (
        <>
          {paidInShop ? <Caption>{t('paidStopHint')}</Caption> : null}
          {callShop}
          {callFailed ? <Notice tone="warn" icon="alert-circle-outline">{t('errorGeneric')}</Notice> : null}
        </>
      ) : null}

      {order.state === 'awaiting_driver' ? (
        <Banner index={1} icon="truck-check-outline" title={t('driverBeforePay')}
          {...(order.feeBackAt ? {} : { subtitle: t('driverTimeoutOffer') })} />
      ) : null}

      {order.fulfilment === 'delivery' ? (
        <Card index={1}>
          <RouteArt
            shopLabel={order.shopName}
            villageLabel={order.villageName}
            accent={theme.accent}
            progress={idx >= 0 ? Math.min(0.92, 0.12 + (idx / Math.max(1, flow.length - 1)) * 0.8) : 0.12}
          />
        </Card>
      ) : null}

      <Card index={1}>
        <SectionTitle>{t('status')}</SectionTitle>
        {idx >= 0
          ? <ProgressStepper steps={flow.map((s) => t(orderStateKey({ state: s, ...(order.payPlan ? { payPlan: order.payPlan } : {}) })))} current={idx} />
          : <Body>{stateLabel}</Body>}
      </Card>

      <Card index={2}>
        <SectionTitle>{t('items')}</SectionTitle>
        {order.items.map((i, n) => (
          <Row key={`${i.productId}-${n}`}>
            <View style={{ flex: 1 }}><Body>{orderItemDisplayName(i, lang, catalogue, DEMO_MODE ? demoProducts : undefined)} × {i.qty}</Body></View>
            <Body bold>₹{rupees(i.pricePaise * i.qty)}</Body>
          </Row>
        ))}
        <Row>
          <View style={{ flex: 1 }}><Title>{t('itemTotal')}</Title></View>
          <Title>₹{rupees(order.itemTotalPaise)}</Title>
        </Row>
        {order.deliveryFeePaise ? (
          <Caption>{t('feePaidToDriver', { fee: rupees(order.deliveryFeePaise) })} · {t(feeFirst ? 'feeFirstFarmerNote' : 'deliveryFeeNote')}</Caption>
        ) : null}
        {slotLabelKey(order) ? (
          <Caption>{t('deliverySlotChosen', { slot: t(slotLabelKey(order)!) })}</Caption>
        ) : null}
        {order.driverName ? <Caption>{`${t('driver')}: ${order.driverName}`}</Caption> : null}
      </Card>

      <BillCard order={order} index={2} onView={() => router.push(`/bill/${order.id}` as never)}>
        {showCallShop ? null : callShop}
        {!showCallShop && callFailed ? <Notice tone="warn" icon="alert-circle-outline">{t('errorGeneric')}</Notice> : null}
      </BillCard>

      {order.state === 'awaiting_driver' ? (
        <Card index={3}>
          {order.feeBackAt ? null : <Body>{t('driverTimeoutOffer')}</Body>}
          <SecondaryButton label={t('switchToPickup')} icon="storefront-outline" disabled={busy}
            onPress={() => void act(`/orders/${order.id}/switch-to-pickup`, undefined,
              { fulfilment: 'pickup', state: 'awaiting_payment', deliveryFeePaise: 0 })} />
          {cancelControl}
        </Card>
      ) : null}

      {!feeFirst && order.state === 'awaiting_payment' ? (
        <Card index={3}>
          {payingBy ? null : <Title>{t('payNow')}</Title>}
          {payLeft === null ? null : payLeft > 0 ? (
            <Notice tone="info" icon="clock-outline">{t('payWithin', { minutes: payLeft })}</Notice>
          ) : (
            <Notice tone="warn" icon="clock-alert-outline">{t('payTimeUpFarmer')}</Notice>
          )}
          {payOpen && !payingBy && upiId ? <Body>{t('shopUpiId', { upi: upiId })}</Body> : null}
          {payingBy === 'cash' ? (
            <Notice tone="info" icon="cash">
              {t('cashChosenNote', { amount: rupees(order.itemTotalPaise), shop: order.shopName })}
            </Notice>
          ) : payingBy ? (
            <Notice tone="ok" icon="check-circle-outline">{t('paymentDeclaredNote')}</Notice>
          ) : !payOpen ? null : (
            <>
              {upiUrl && !upiOpened ? (
                <PrimaryButton
                  label={`${t('payUpi')} · ₹${rupees(order.itemTotalPaise)}`}
                  icon="cellphone-arrow-down"
                  onPress={() => {
                    Linking.openURL(upiUrl)
                      .then(() => setUpiNoApp(false))
                      .catch(() => setUpiNoApp(true))
                      .finally(() => setUpiOpened(true));
                  }} />
              ) : null}
              {!isUpiId(upiId) ? (
                <Notice tone="warn" icon="alert-circle-outline">{t('upiMissing')}</Notice>
              ) : null}
              {upiNoApp ? (
                <Notice tone="warn" icon="cellphone-off">
                  {t('upiNoApp', { amount: rupees(order.itemTotalPaise), upi: upiId })}
                </Notice>
              ) : upiOpened ? (
                <Notice tone="info" icon="information-outline">{t('upiConfirmHint')}</Notice>
              ) : null}
              {upiOpened || !upiUrl ? (
                <PrimaryButton
                  label={`${t('iHavePaid')} · ₹${rupees(order.itemTotalPaise)}`}
                  icon="cellphone-check" disabled={busy}
                  onPress={() => void act(`/orders/${order.id}/pay`, { method: 'upi' },
                    // /pay declares payment; shop confirmation moves it to paid.
                    DEMO_MODE
                      ? { state: 'paid', paymentMethod: 'upi', paymentDeclared: true }
                      : { paymentMethod: 'upi', paymentDeclared: true })
                    .then((ok) => { if (ok && !DEMO_MODE) setDeclared('upi'); })} />
              ) : null}
              {upiOpened ? (
                <SecondaryButton label={t('upiOpenAgain')} icon="refresh"
                  onPress={() => { setUpiOpened(false); setUpiNoApp(false); }} />
              ) : null}
              {order.fulfilment === 'pickup' ? (
                <SecondaryButton label={t('payCash')} icon="cash" disabled={busy}
                  onPress={() => void act(`/orders/${order.id}/pay`, { method: 'cash' },
                    DEMO_MODE
                      ? { state: 'paid', paymentMethod: 'cash', paymentDeclared: true }
                      : { paymentMethod: 'cash', paymentDeclared: true })
                    .then((ok) => { if (ok && !DEMO_MODE) setDeclared('cash'); })} />
              ) : null}
            </>
          )}
        </Card>
      ) : null}

      {mapFailed ? <Notice tone="warn" icon="alert-circle-outline">{t('errorGeneric')}</Notice> : null}
      {tracking ? (
        <DriverTrackingCard index={3} tracking={tracking} viewer="farmer"
          onOpenMap={() => {
            setMapFailed(false);
            void openDriverMap(driverMapsUrl(tracking), (u) => Linking.openURL(u))
              .then((ok) => { if (!ok) setMapFailed(true); });
          }} />
      ) : null}

      {(order.state === 'ready' || order.state === 'paid') && order.fulfilment === 'pickup' && order.pickupCode ? (
        <TicketCard title={t('pickupCodeTitle')} code={order.pickupCode} hint={t('pickupCodeHint')} />
      ) : null}
      {(order.state === 'out_for_delivery' || order.state === 'ready') && order.fulfilment === 'delivery' && order.deliveryOtp && !feeFirst ? (
        <TicketCard title={t('deliveryOtpTitle')} code={order.deliveryOtp} hint={t('deliveryOtpHint')} />
      ) : null}

      {(order.state === 'delivered' || order.state === 'collected') ? (
        <Card index={4}>
          <SectionTitle>{t('rateTitle')}</SectionTitle>
          <Row>{[1, 2, 3, 4, 5].map((n) => (
            <Chip key={n} label={`${n} ★`} selected={shopRating.selected === n} onPress={() => setStars(n)}
              accessibilityLabel={t('rateShopStars', { count: n })} />
          ))}</Row>
          <PrimaryButton label={t('rateSubmit')} icon="star-outline"
            disabled={busy || shopRating.unchanged}
            onPress={() => void act(`/orders/${order.id}/rate`,
              { stars: shopRating.selected }, { rating: shopRating.selected }, t('thankYou'))} />
        </Card>
      ) : null}

      {order.state === 'delivered' && order.fulfilment === 'delivery' && order.driverName ? (
        <Card index={4}>
          <SectionTitle>{t('rateDriverTitle', { name: order.driverName })}</SectionTitle>
          <Row>{[1, 2, 3, 4, 5].map((n) => (
            <Chip key={n} label={`${n} ★`} selected={driverRating.selected === n}
              onPress={() => setDriverStars(n)}
              accessibilityLabel={t('rateDriverStars', { count: n })} />
          ))}</Row>
          <PrimaryButton label={t('rateDriverSubmit')} icon="truck-check-outline"
            disabled={busy || driverRating.unchanged}
            onPress={() => void act(`/orders/${order.id}/rate-driver`,
              { stars: driverRating.selected }, { driverRating: driverRating.selected }, t('thankYou'))} />
        </Card>
      ) : null}

      {showCancel ? (
        cancelStep === 'confirming' ? <Card index={6}>{cancelControl}</Card> : cancelControl
      ) : null}

      {showDispute ? (
        <Card index={5}>
          <SectionTitle>{t('reportProblem')}</SectionTitle>
          <Body muted>{t(order.state === 'expired' ? 'paidButExpiredHint' : 'reportHint')}</Body>
          <TextField label={t('reportProblem')} icon="alert-circle-outline" value={report}
            onChangeText={setReport} placeholder={t('details')} />
          <SecondaryButton label={t('reportSubmit')} icon="send-outline" danger
            disabled={busy || !report.trim()}
            onPress={() => void act(`/orders/${order.id}/dispute`, { reason: report.trim() },
              { state: 'disputed', disputeReason: report.trim() }, t('disputeSent'))} />
        </Card>
      ) : null}
    </Screen>
  );
}
