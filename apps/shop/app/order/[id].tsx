import React, { useEffect, useRef, useState } from 'react';
import { Linking, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import {
  AppHeader, Badge, Body, Card, Chip, ErrorState, Notice, PrimaryButton, Row,
  Screen, SecondaryButton, SectionTitle, SkeletonCard, TextField, Title,
  Caption, Banner, PulseDot, showToast, tokens, OtpInput, ProgressStepper, DriverTrackingCard,
} from '@rythulink/ui';
import { useT, disputeReasonText, localiseTime, rejectReasonCode, rejectReasonText, type TranslationKey } from '@rythulink/i18n';
import {
  DEMO_MODE, driverMapsUrl, driverTracking, fetchOrder, isFeeFirst, orderBags, orderStateKey, rupees, useSession, type OrderState,
} from '@rythulink/api';
import {
  money, MY_SHOP, pickPhoto, stateTone, syncActionDetailed, uploadPhoto,
} from '../../src/lib';
import { bagsUnpaid, canAccept, cancelMoneyStep, canShopCancel, knownOrderWeightKg, minutesLeft, nextStepKey, syncErrorKey } from '../../src/orders';
import { isCompletePickupCode, PICKUP_CODE_LENGTH } from '../../src/handover-code';
import { showStaleOrderDetailNotice } from '../../src/orders-load-state';
import { openOrderLink } from '../../src/order-link';
import { nextDocumentPhoto, type DocumentPhoto } from '../../src/document-photo';
import { useShop } from '../../src/store';
import { CancelOrderCard } from '../../src/CancelOrder';
import { OrderStockLine } from '../../src/components';
import { lineStockStates } from '../../src/order-stock';
import { ShopBillCard } from '../../src/ShopBillCard';
import { ShopRefundCard } from '../../src/ShopRefundCard';

const REJECT_REASONS: TranslationKey[] = [
  'rejectReasonOutOfStock', 'rejectReasonClosed', 'rejectReasonNotInTime',
];

type Message = { text: string; tone: 'ok' | 'warn' | 'info' } | null;

// The order's journey as the shop sees it, used for the progress card.
/** Driver reports used to be saved and shown to nobody. */
const REPORT_LABELS: Record<string, TranslationKey> = {
  damage: 'reportLabel_damage',
  farmer_unavailable: 'reportLabel_farmer_unavailable',
  bag_mismatch: 'reportLabel_bag_mismatch',
  breakdown: 'reportLabel_breakdown',
  wrong_items: 'reportLabel_wrong_items',
  shop_closed: 'reportLabel_shop_closed',
  road_blocked: 'reportLabel_road_blocked',
  accident: 'reportLabel_accident',
  fee_dispute: 'reportLabel_fee_dispute',
  emergency: 'reportLabel_emergency',
};
const SLOT_LABELS: Record<string, TranslationKey> = {
  asap: 'slotAsap', morning: 'slotMorning', evening: 'slotEvening',
};
const PICKUP_PATH: OrderState[] = ['requested', 'awaiting_payment', 'paid', 'ready', 'collected'];
const DELIVERY_PATH: OrderState[] = [
  'requested', 'awaiting_driver', 'awaiting_payment', 'paid', 'ready', 'out_for_delivery', 'delivered',
];

export default function OrderDetail() {
  const { t, lang } = useT();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const stored = useShop((s) => s.orders.find((o) => o.id === id));
  const updateOrder = useShop((s) => s.updateOrder);
  const setOrders = useShop((s) => s.setOrders);
  const allOrders = useShop((s) => s.orders);
  const loggedIn = useSession((s) => s.loggedIn);
  const isServerOrder = !DEMO_MODE && loggedIn
    && /^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(String(id ?? ''));
  const query = useQuery({
    queryKey: ['shop-order', id],
    enabled: isServerOrder,
    queryFn: () => fetchOrder(String(id)),
    refetchInterval: 20_000,
  });
  useEffect(() => {
    if (query.data && !allOrders.some((o) => o.id === query.data!.id)) {
      setOrders([query.data, ...allOrders]);
    } else if (query.data) {
      updateOrder(query.data.id, query.data);
    }
  }, [query.data]);
  const order = query.data ?? stored;
  const [rejectReason, setRejectReason] = useState('');
  const [rejectError, setRejectError] = useState('');
  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState('');
  const [billPhoto, setBillPhoto] = useState<DocumentPhoto | null>(null);
  const [billUploadFailed, setBillUploadFailed] = useState(false);
  const [pickFailed, setPickFailed] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [message, setMessage] = useState<Message>(null);
  const [linkError, setLinkError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [showReject, setShowReject] = useState(false);
  const [showCancel, setShowCancel] = useState(false);
  const [askNoMoney, setAskNoMoney] = useState(false);
  const busyRef = useRef(false);
  // Re-render every 30s so Accept/Reject disappear when the accept deadline
  // passes on screen, not only on the next refetch (#442).
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTick((n) => n + 1), 30_000);
    return () => clearInterval(timer);
  }, []);

  if (!order) {
    if (isServerOrder && query.isLoading) {
      return (
        <Screen>
          <Notice tone="info" icon="cloud-outline">{t('serverWaking')}</Notice>
          <SkeletonCard />
        </Screen>
      );
    }
    return (
      <Screen bottom={<PrimaryButton label={t('back')} icon="arrow-left" onPress={() => router.replace('/orders')} />}>
        <AppHeader title={t('orders')} />
        <ErrorState
          message={isServerOrder && query.isError ? t('networkError') : t('orderNotFound')}
          onRetry={isServerOrder && query.isError ? () => { void query.refetch(); } : undefined} />
      </Screen>
    );
  }

  const isDelivery = order.fulfilment === 'delivery';
  const shopTracking = isDelivery ? driverTracking(order) : null;
  const acceptMins = order.state === 'requested' ? minutesLeft(order.shopDeadline) : null;
  const acceptOpen = canAccept(order);
  // Fee first: the shop packs before it is paid, and is paid at the door.
  const feeFirst = isFeeFirst(order);
  const atDoor = feeFirst && order.state === 'out_for_delivery';
  const payMins = order.state === 'awaiting_payment' ? minutesLeft(order.paymentDeadline) : null;
  const step = nextStepKey(order);
  const weightKg = knownOrderWeightKg(order);
  const path = isDelivery ? DELIVERY_PATH : PICKUP_PATH;

  const move = (
    state: OrderState, path: string, body?: unknown, patch?: object,
    onError?: (key: TranslationKey) => void, successKey: TranslationKey = 'saved',
  ) => {
    if (busyRef.current) return; // double-tap guard
    busyRef.current = true;
    setBusy(true);
    setMessage(null);
    const previous = {
      state: order.state, rejectReason: order.rejectReason, cancelReason: order.cancelReason,
      cancelledBy: order.cancelledBy, paymentDeclared: order.paymentDeclared,
      paymentRefused: order.paymentRefused, paymentDeadline: order.paymentDeadline,
      bagsPaidAt: order.bagsPaidAt, refundStatus: order.refundStatus, refundPaise: order.refundPaise, refundMethod: order.refundMethod,
    };
    updateOrder(order.id, { state, ...patch });
    void syncActionDetailed(path, 'POST', body).then((outcome) => {
      busyRef.current = false;
      setBusy(false);
      if (outcome.result === 'error') {
        // Server rejected (wrong state/code/stock): revert and say why.
        updateOrder(order.id, previous);
        const key = syncErrorKey(outcome.status, outcome.message);
        if (onError) onError(key);
        else setMessage({ text: t(key), tone: 'warn' });
        if (key === 'errOrderChanged') void query.refetch();
      } else if (outcome.result === 'queued') {
        setMessage({ text: t('queuedAction'), tone: 'info' });
      } else {
        setMessage({ text: t(successKey), tone: 'ok' });
        showToast(t(successKey));
        void query.refetch();
      }
    });
  };

  const accept = () => move(
    isDelivery ? 'awaiting_driver' : 'awaiting_payment',
    `/orders/${order.id}/accept`, undefined, undefined, undefined, 'orderAccepted',
  );
  const reject = () => {
    if (!rejectReason.trim()) { setRejectError(t('requiredField')); return; }
    setRejectError('');
    // Presets go as stable codes so the farmer reads them in their own
    // language (#139); anything typed goes as written.
    const reason = rejectReasonCode(rejectReason) ?? rejectReason.trim();
    move('rejected', `/orders/${order.id}/reject`, { reason },
      { rejectReason: reason }, undefined, 'orderRejected');
  };
  // Shop calls off an accepted order (#710). The refund line is set by the
  // same rule as the server: owed only when the farmer's money came.
  const cancelByShop = (body: { reason: string; payment_received?: boolean }) => {
    const money = cancelMoneyStep(order);
    const owed = money === 'owed' || money === 'fee' || body.payment_received === true;
    setShowCancel(false);
    move('cancelled', `/orders/${order.id}/shop-cancel`, body, {
      cancelReason: body.reason, cancelledBy: 'shop',
      ...(owed ? { refundStatus: 'due', refundPaise: money === 'fee' ? order.deliveryFeePaise : order.itemTotalPaise } : {}),
    }, undefined, 'shopOrderCancelled');
  };
  const moneyNotCome = () => {
    setAskNoMoney(false);
    move(order.state, `/orders/${order.id}/payment-not-received`, undefined,
      { paymentDeclared: false, paymentRefused: true, paymentDeadline: undefined }, undefined, 'moneyNotComeSent');
  };
  const refundGiven = (method: 'upi' | 'cash') => move(
    order.state, `/orders/${order.id}/refund-given`, { method },
    { refundStatus: 'given', refundMethod: method },
  );
  const confirmHandover = () => {
    // Viewer-aware serializer: shops never receive pickup_code, so in live
    // mode the server /collect response is the only code check. Demo
    // orders carry the code locally.
    const entered = code.trim();
    // A partial code can never be right, and every wrong code sent counts
    // toward the server's 5-in-15-minutes lockout (#486): stop it here
    // with a clear message instead of burning an attempt.
    if (!isCompletePickupCode(entered)) {
      setCodeError(t('codeIncomplete'));
      return;
    }
    if (DEMO_MODE && entered !== order.pickupCode) {
      setCodeError(t('wrongOtp'));
      return;
    }
    setCodeError('');
    move(
      isDelivery ? 'out_for_delivery' : 'collected',
      `/orders/${order.id}/collect`,
      { code: entered },
      undefined,
      (key) => setCodeError(t(key)),
      isDelivery ? 'handedToDriver' : 'handedToFarmer',
    );
  };
  const addBill = async () => {
    setPickFailed(false);
    const outcome = await pickPhoto();
    // Cancel stays quiet; denied permission / picker failure must say so
    // (#665) instead of looking like a dead tap. A bill already uploaded
    // stays untouched either way.
    if (outcome.kind === 'failed') { setPickFailed(true); return; }
    if (outcome.kind === 'cancelled') return;
    const photo = outcome.photo;
    setUploading(true);
    const url = await uploadPhoto(photo);
    setUploading(false);
    // #659: a failed retake keeps the bill already on the server (same
    // rule as the licence document, #653) — Mark ready must still send
    // its URL, with the failure shown separately.
    const next = nextDocumentPhoto(billPhoto, photo.name, url);
    setBillPhoto(next.photo);
    setBillUploadFailed(next.failed);
  };

  // Call farmer / Call driver / driver map (#645): a link no app can open
  // must say so, not look like a dead tap. Cleared on each new attempt.
  const openLink = (url: string) => {
    setLinkError(false);
    void openOrderLink(url, (u) => Linking.openURL(u)).then((opened) => {
      if (!opened) setLinkError(true);
    });
  };

  const bottom = (() => {
    switch (order.state) {
      case 'requested':
      case 'accepted':
        return acceptOpen ? (
          <PrimaryButton label={busy ? t('loading') : t('acceptOrder')} icon="check-circle-outline" disabled={busy} onPress={accept} />
        ) : (
          <PrimaryButton label={t('timeUp')} icon="timer-sand" disabled />
        );
      case 'awaiting_payment':
        if (feeFirst) return <PrimaryButton label={t('waitingForFee')} icon="timer-sand" disabled />;
        // The server refuses confirmation until the farmer declares payment;
        // say so up front instead of failing after the tap.
        return order.paymentDeclared || order.paymentRefused ? (
          <PrimaryButton
            label={busy ? t('loading') : t('confirmPayment')} icon="cash-check" disabled={busy}
            onPress={() => move('paid', `/orders/${order.id}/confirm-payment`, undefined, undefined, undefined, 'paymentConfirmed')}
          />
        ) : (
          <PrimaryButton label={t('waitingForPayment')} icon="timer-sand" disabled />
        );
      case 'paid':
        return (
          <PrimaryButton
            label={busy ? t('loading') : uploading ? t('uploading') : t('markReady')}
            icon="package-variant-closed-check" disabled={busy || uploading}
            onPress={() => move('ready', `/orders/${order.id}/ready`,
              { bill_photo_url: billPhoto?.url ?? undefined }, undefined, undefined, 'markedReady')}
          />
        );
      case 'ready':
        return <PrimaryButton label={busy ? t('loading') : t('confirmHandover')} icon="handshake-outline" disabled={busy || !isCompletePickupCode(code)} onPress={confirmHandover} />;
      case 'out_for_delivery':
        if (!bagsUnpaid(order)) return <PrimaryButton label={t('orders')} icon="receipt-text-outline" onPress={() => router.replace('/orders')} />;
        return order.paymentDeclared || order.paymentRefused ? (
          <PrimaryButton
            label={busy ? t('loading') : t('confirmPayment')} icon="cash-check" disabled={busy}
            onPress={() => move('out_for_delivery', `/orders/${order.id}/confirm-payment`, undefined,
              { bagsPaidAt: new Date().toISOString(), paymentRefused: false }, undefined, 'doorMoneyConfirmed')}
          />
        ) : <PrimaryButton label={t('waitingForDoorMoney')} icon="timer-sand" disabled />;
      case 'returning':
        // Failed delivery: the driver is bringing the bags back.
        return (
          <PrimaryButton
            label={busy ? t('loading') : t('confirmReturn')} icon="keyboard-return" disabled={busy}
            onPress={() => move('returned', `/orders/${order.id}/confirm-return`,
              undefined, undefined, undefined, 'returnConfirmed')}
          />
        );
      default:
        return <PrimaryButton label={t('orders')} icon="receipt-text-outline" onPress={() => router.replace('/orders')} />;
    }
  })();

  return (
    <Screen bottom={bottom}>
      <AppHeader eyebrow={`${order.villageName} · ${localiseTime(lang, order.createdAt)}`}
        title={order.farmerName || t('farmer')}
        subtitle={`${money(order.itemTotalPaise)} · ${t('bags', { count: orderBags(order) })}`}>
        <Row>
          {order.state === 'requested' ? <PulseDot /> : null}
          <Badge label={t(orderStateKey(order))} tone={stateTone(order.state)} icon="clock-outline" />
          <Badge label={isDelivery ? t('delivery') : t('pickup')}
            tone="amber" icon={isDelivery ? 'truck-delivery-outline' : 'storefront-outline'} />
        </Row>
      </AppHeader>
      {/* Cached order stays on screen after a failed poll (#619), but
          its payment/handover state must not read as current. */}
      {showStaleOrderDetailNotice({
        demo: DEMO_MODE, isError: query.isError, hasOrder: Boolean(order),
      }) ? (
        <>
          <Notice tone="warn" icon="alert-circle-outline">{t('networkError')}</Notice>
          <SecondaryButton label={query.isRefetching ? t('loading') : t('retry')} icon="refresh"
            disabled={query.isRefetching}
            onPress={() => { void query.refetch(); }} />
        </>
      ) : null}
      {message ? (
        <Notice tone={message.tone}
          icon={message.tone === 'warn' ? 'alert-circle-outline' : message.tone === 'info' ? 'cloud-upload-outline' : 'check-circle-outline'}>
          {message.text}
        </Notice>
      ) : null}
      {linkError ? (
        <Notice tone="warn" icon="alert-circle-outline">{t('errorGeneric')}</Notice>
      ) : null}
      {order.state === 'requested' && !acceptOpen ? (
        <Notice tone="warn" icon="timer-sand">{t('errAcceptExpired')}</Notice>
      ) : null}
      {step && !(order.state === 'requested' && !acceptOpen) ? (
        <Notice tone="info" icon="arrow-right-circle">
          {acceptMins !== null
            ? `${t(step)} · ${acceptMins > 0 ? t('minutesLeft', { minutes: acceptMins }) : t('timeUp')}`
            : t(step)}
        </Notice>
      ) : null}

      {feeFirst && ['paid', 'ready'].includes(order.state) ? (
        <Notice tone="warn" icon="cash-clock">{t('packUnpaid', { amount: rupees(order.itemTotalPaise) })}</Notice>
      ) : null}
      {atDoor && order.bagsPaidAt ? (
        <Notice tone="ok" icon="cash-check">{t('doorMoneyDone')}</Notice>
      ) : null}
      {order.refuseReason ? (
        <Card index={1}>
          <Title>{t('refusedTitle')}</Title>
          <Body>{t(`refuse_${order.refuseReason}`)}</Body>
          {order.refuseNote ? <Body muted>{order.refuseNote}</Body> : null}
          {order.refuseReason === 'changed_mind'
            ? <Caption>{t('refusedNoFault')}</Caption>
            : <Caption>{t('refusedFault', { fee: rupees(order.deliveryFeePaise) })}</Caption>}
        </Card>
      ) : null}
      <ShopRefundCard order={order} busy={busy} onGiven={refundGiven} />

      <Card index={1}>
        <SectionTitle>{t('billDetails')}</SectionTitle>
        {order.items.map((item, n) => (
          <View key={`${item.productId}-${n}`} style={{ gap: 2 }}>
            <Row>
              <View style={{ flex: 1 }}><Body>{`${item.productName} × ${item.qty}`}</Body></View>
              <Body bold>{money(item.pricePaise * item.qty)}</Body>
            </Row>
            {/* #773: before Accept, stock on hand vs ordered qty per line. */}
            {order.state === 'requested'
              ? <OrderStockLine stock={lineStockStates(order)[n]!} /> : null}
          </View>
        ))}
        <View style={{ borderTopWidth: 1.5, borderStyle: 'dashed', borderColor: tokens.borderStrong, marginVertical: 4 }} />
        <Row>
          <View style={{ flex: 1 }}><Title>{t('total')}</Title></View>
          <Title>{money(order.itemTotalPaise)}</Title>
        </Row>
        <Row>
          <Badge label={weightKg === null
            ? t('bags', { count: orderBags(order) })
            : `${t('bags', { count: orderBags(order) })} • ${t('weightKg', { kg: weightKg })}`}
            tone="neutral" icon="package-variant-closed" />
          {order.deliveryFeePaise > 0 ? (
            <Badge label={t('feePaidToDriver', { fee: Math.round(order.deliveryFeePaise / 100) })}
              tone="amber" icon="truck-delivery-outline" />
          ) : null}
        </Row>
        <Caption>{`${t('village')}: ${order.villageName}`}</Caption>
        {order.address ? <Caption>{`${t('address')}: ${order.address}`}</Caption> : null}
        {order.deliverySlot && SLOT_LABELS[order.deliverySlot] ? (
          <Caption>{t('deliverySlotChosen', { slot: t(SLOT_LABELS[order.deliverySlot]!) })}</Caption>
        ) : null}
        {order.paymentMethod ? (
          <Caption>{order.paymentMethod === 'upi' ? t('payUpi') : t('payCash')}</Caption>
        ) : null}
        {order.cancelledBy === 'shop' && order.cancelReason ? <Caption>{`${t('shopOrderCancelled')}: ${rejectReasonText(lang, order.cancelReason)}`}</Caption> : null}
        {order.rejectReason ? <Caption>{`${t('rejectReason')}: ${rejectReasonText(lang, order.rejectReason)}`}</Caption> : null}
        {order.disputeReason ? <Caption>{`${t('problemReported')}: ${disputeReasonText(lang, order.disputeReason)}`}</Caption> : null}
      </Card>
      {order.reportKind && REPORT_LABELS[order.reportKind] ? (
        <Notice tone="warn" icon="alert-circle-outline">
          {[t(REPORT_LABELS[order.reportKind]!), order.reportNote].filter(Boolean).join(' · ')}
        </Notice>
      ) : null}
      {order.farmerPhone ? (
        <SecondaryButton
          label={`${t('callFarmer')}: ${order.farmerPhone}`} icon="phone-outline"
          onPress={() => openLink(`tel:${order.farmerPhone}`)}
        />
      ) : null}
      {isDelivery && order.driverName ? (
        <Card index={2}>
          <Row>
            <View style={{ flex: 1 }}>
              <Caption>{t('driverLabel')}</Caption>
              <Title>{order.driverName}</Title>
            </View>
            <Badge label={t('delivery')} tone="neutral" icon="truck-delivery-outline" />
          </Row>
          {order.driverPhone ? (
            <SecondaryButton label={`${t('callDriver')}: ${order.driverPhone}`} icon="phone-outline"
              onPress={() => openLink(`tel:${order.driverPhone}`)} />
          ) : null}
        </Card>
      ) : null}
      {shopTracking ? (
        <DriverTrackingCard index={2} tracking={shopTracking} viewer="shop"
          onOpenMap={() => openLink(driverMapsUrl(shopTracking))} />
      ) : null}

      {order.state === 'requested' && acceptOpen && !showReject ? (
        <SecondaryButton label={t('rejectOrder')} icon="close" danger disabled={busy}
          onPress={() => setShowReject(true)} />
      ) : null}
      {/* Reject is a deliberate second step so it can't be tapped by
          mistake next to Accept. */}
      {order.state === 'requested' && acceptOpen && showReject ? (
        <Card index={2}>
          <Body bold>{t('rejectReason')}</Body>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {REJECT_REASONS.map((key) => (
              <Chip key={key} label={t(key)} selected={rejectReason === t(key)}
                onPress={() => { setRejectReason(t(key)); setRejectError(''); }} />
            ))}
          </View>
          <TextField
            label={t('rejectReasonOther')} icon="close-circle-outline"
            value={rejectReason}
            onChangeText={(v) => { setRejectReason(v); setRejectError(''); }}
            error={rejectError || undefined}
          />
          <SecondaryButton label={t('rejectOrder')} icon="close" danger disabled={busy} onPress={reject} />
          <SecondaryButton label={t('cancel')} icon="arrow-left" disabled={busy}
            onPress={() => { setShowReject(false); setRejectError(''); }} />
        </Card>
      ) : null}

      {order.state === 'awaiting_driver' ? (
        <Banner index={2} icon="truck-check-outline" title={t('shopDriverSearch')} subtitle={t('shopDriverSearchHint')} />
      ) : null}

      {feeFirst && order.state === 'awaiting_payment' ? (
        <Notice icon="clock-outline">{t('waitFeeHint')}</Notice>
      ) : null}
      {(order.state === 'awaiting_payment' && !feeFirst) || (atDoor && !order.bagsPaidAt) ? (
        <Card index={2}>
          {order.paymentDeclared ? (
            <Notice tone="ok" icon="cash-check">
              {order.paymentMethod === 'cash' ? t('farmerPaidCash')
                : atDoor ? t('farmerPaidDoor', { amount: rupees(order.itemTotalPaise) }) : t('farmerPaidUpi')}
            </Notice>
          ) : order.paymentRefused ? (
            <Notice tone="warn" icon="cash-remove">{t('moneyNotComeWaiting')}</Notice>
          ) : atDoor ? (
            <Notice icon="clock-outline">{t('doorMoneyHint', { amount: rupees(order.itemTotalPaise) })}</Notice>
          ) : (
            <Notice icon="clock-outline">
              {payMins !== null
                ? `${t('waitingForPaymentHint')} · ${payMins > 0 ? t('minutesLeft', { minutes: payMins }) : t('timeUp')}`
                : t('waitingForPaymentHint')}
            </Notice>
          )}
          {(order.shopUpiId || (DEMO_MODE ? MY_SHOP.upiId : '')) ? (
            <Body muted>{t('shopUpiId', { upi: order.shopUpiId || MY_SHOP.upiId })}</Body>
          ) : null}
          {/* Two taps (#710): it takes the farmer's "I have paid" back. */}
          {!order.paymentDeclared ? null : !askNoMoney ? (
            <SecondaryButton label={t('moneyNotCome')} icon="cash-remove" disabled={busy}
              onPress={() => setAskNoMoney(true)} />
          ) : (
            <>
              <Body>{t(atDoor ? 'doorMoneyNotComeHint' : 'moneyNotComeHint')}</Body>
              <SecondaryButton label={t('moneyNotCome')} icon="cash-remove" danger disabled={busy} onPress={moneyNotCome} />
              <SecondaryButton label={t('back')} icon="arrow-left" disabled={busy} onPress={() => setAskNoMoney(false)} />
            </>
          )}
        </Card>
      ) : null}

      {order.state === 'paid' ? (
        <Card index={2}>
          <Notice tone="info" icon="camera-outline">{t('cameraReason')}</Notice>
          <SecondaryButton
            label={uploading ? t('uploading') : billPhoto ? t('retakeBill') : t('uploadBill')}
            icon="camera-outline" disabled={uploading}
            onPress={() => { void addBill(); }}
          />
          {billPhoto?.url ? <Body muted>{`${t('billPhoto')}: ${billPhoto.name} ✓`}</Body> : null}
          {pickFailed ? (
            <Notice tone="warn" icon="alert-circle-outline">{t('photoPickFailed')}</Notice>
          ) : null}
          {billUploadFailed ? (
            <Notice tone="warn" icon="alert-circle-outline">{t('uploadFailed')}</Notice>
          ) : null}
        </Card>
      ) : null}

      {order.state === 'paid' ? null : (
        <ShopBillCard order={order} index={2}
          onSaved={(url) => { updateOrder(order.id, { billPhotoUrl: url }); void query.refetch(); }} />
      )}

      {order.state === 'ready' ? (
        <Card index={2}>
          <Body muted>{isDelivery ? t('driverCodeHint') : t('farmerCodeHint')}</Body>
          <OtpInput
            label={isDelivery ? t('enterDriverCode') : t('enterFarmerCode')}
            value={code} length={PICKUP_CODE_LENGTH}
            onChangeText={(v) => { setCode(v); setCodeError(''); }}
            error={codeError || undefined}
          />
        </Card>
      ) : null}
      {canShopCancel(order) && !showCancel ? (
        <SecondaryButton label={t('shopCancelOrder')} icon="close" danger disabled={busy}
          onPress={() => setShowCancel(true)} />
      ) : null}
      {canShopCancel(order) && showCancel ? (
        <CancelOrderCard order={order} busy={busy} onCancel={cancelByShop} onBack={() => setShowCancel(false)} />
      ) : null}
      {path.includes(order.state) ? (
        <Card index={3}>
          <SectionTitle>{t('orderProgress')}</SectionTitle>
          <ProgressStepper steps={path.map((st) => t(orderStateKey({ state: st, ...(order.payPlan ? { payPlan: order.payPlan } : {}) })))} current={path.indexOf(order.state)} />
        </Card>
      ) : null}
    </Screen>
  );
}
