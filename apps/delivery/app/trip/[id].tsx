import React, { useEffect, useRef, useState } from 'react';
import { Linking, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { AppText,
  AppHeader, Badge, Body, Card, Chip, ErrorState, Notice, PrimaryButton, Row,
  Screen, SecondaryButton, SectionTitle, SkeletonCard, Stepper, TextField, ToggleRow,
  Caption, Banner, TicketCard, ProgressStepper, useTheme,
} from '@rythulink/ui';
import { useQuery } from '@tanstack/react-query';
import { useT, localiseTime, type TranslationKey } from '@rythulink/i18n';
import {
  DEMO_MODE, fetchOrder, isFeeFirst, isQueued, orderBags, orderStateKey, rupees, serverUrl, useSession,
} from '@rythulink/api';
import {
  cleanHandoverCode, isHandoverCode, knownOrderWeightKg, mapsUrl, minutesUntil, money, otherProblems, showEmergency, type ReportKind, MY_DRIVER, pickAndUploadPhoto, returnWaitLeftMin, stateTone,
  syncActionDetailed, tripDistanceKm, tripFeeKey, type SyncOutcome,
} from '../../src/lib';
import { AddressFlagCard, HandBackCard, PriorAddressNotice, ReportConfirmCard, ShareLocationCard, type AddressFlag } from '../../src/components';
import { FeeFirstCard } from '../../src/FeeFirstCard';
import { progressFor, useDelivery } from '../../src/store';
import { canCallShop } from '../../src/call-shop';
import { allBagsCounted, clampCounted, countedBagTotal } from '../../src/bag-count';
import { handoverPoint, useShareTripLocation } from '../../src/location';

const STAGES = ['offer', 'toShop', 'bags', 'handover', 'done'] as const;
const SLOT_LABELS: Record<string, TranslationKey> = {
  asap: 'slotAsap', morning: 'slotMorning', evening: 'slotEvening',
};
const isUrl = (v?: string) => !!v && (/^https?:\/\//.test(v) || v.startsWith('/'));

export default function Trip() {
  const { t, lang } = useT();
  const theme = useTheme();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const stored = useDelivery((s) => s.orders.find((o) => o.id === id));
  const progressMap = useDelivery((s) => s.progress);
  const updateOrder = useDelivery((s) => s.updateOrder);
  const setOrders = useDelivery((s) => s.setOrders);
  const allOrders = useDelivery((s) => s.orders);
  const setProgress = useDelivery((s) => s.setProgress);
  const driverName = useDelivery((s) => s.driverName);
  const capacityKg = useDelivery((s) => s.capacityKg);
  const sessionName = useSession((s) => s.name);
  const loggedIn = useSession((s) => s.loggedIn);
  const [otp, setOtp] = useState('');
  const [otpError, setOtpError] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [linkFailed, setLinkFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [showRelease, setShowRelease] = useState(false);
  const [showUnavailable, setShowUnavailable] = useState(false);
  const [arrivingSent, setArrivingSent] = useState(false);
  const [showOther, setShowOther] = useState(false);
  // #502: choosing a problem only asks; nothing is sent until confirmed.
  const [confirmReport, setConfirmReport] = useState<ReportKind | null>(null);
  // #771: bags counted one by one per line, not one tick per line.
  const [counted, setCounted] = useState<Record<number, number>>({});
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [photoState, setPhotoState] = useState<'' | 'uploading' | 'failed' | 'done'>('');
  const [, setTick] = useState(0);
  const busyRef = useRef(false);
  const isServerOrder = !DEMO_MODE && loggedIn
    && /^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(String(id ?? ''));
  const query = useQuery({
    queryKey: ['driver-trip', id],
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
  // Re-render every 30s so the wait-for-farmer countdown moves.
  useEffect(() => {
    const timer = setInterval(() => setTick((n) => n + 1), 30_000);
    return () => clearInterval(timer);
  }, []);
  const order = query.data ?? stored;
  const location = useShareTripLocation(order);
  // A photo belongs to one step: the loading photo must not be sent again
  // as the drop-point or handover photo once the trip moves on.
  useEffect(() => { setPhotoUrl(null); setPhotoState(''); }, [order?.state]);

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
      <Screen bottom={<PrimaryButton label={t('back')} icon="arrow-left" onPress={() => router.replace('/home')} />}>
        <AppHeader title={t('tripOffers')} />
        <ErrorState
          message={isServerOrder && query.isError ? t('networkError') : t('orderNotFound')}
          onRetry={isServerOrder && query.isError ? () => { void query.refetch(); } : undefined} />
      </Screen>
    );
  }

  const progress = progressFor(progressMap, order, isQueued(`/orders/${order.id}/driver-accept`));
  const stage = progress.stage;
  const pendingDelivery = progress.pendingDelivery || isQueued(`/orders/${order.id}/deliver`);
  const bags = orderBags(order);
  const weight = knownOrderWeightKg(order);
  // #637: a failed maps/tel:/bill open (no maps or dialer app) used to be
  // swallowed, so Navigate / Call farmer / emergency taps looked dead
  // mid-trip. Surface the existing generic error; a new attempt clears it.
  const open = (url: string) => {
    setLinkFailed(false);
    Linking.openURL(url).catch(() => setLinkFailed(true));
  };
  const toFarmer = order.state === 'out_for_delivery';
  const canRelease = ['awaiting_payment', 'paid', 'ready'].includes(order.state) && stage !== 'offer';
  // Fee first, bags at the door: the fee is settled before the trip, and
  // the bags stay with the driver until the shop has its money.
  const feeFirst = isFeeFirst(order);
  const waitsForFee = feeFirst && order.state === 'awaiting_payment';
  const waitsForBagMoney = feeFirst && toFarmer && !order.bagsPaidAt;
  const feeToReturn = feeFirst && (order.feeReceived || (waitsForFee && order.paymentDeclared))
    ? rupees(order.deliveryFeePaise) : undefined;
  const paid = order.state === 'paid' || order.state === 'ready';
  const allChecked = allBagsCounted(order.items, counted);
  const waitLeftMin = returnWaitLeftMin(order);
  const offerLeftMin = order.state === 'awaiting_driver' ? minutesUntil(order.driverDeadline) : null;
  const payLeftMin = order.state === 'awaiting_payment' && !feeFirst && stage !== 'offer'
    ? minutesUntil(order.paymentDeadline) : null;
  const expiredUnpaid = order.state === 'expired' && Boolean(order.driverName);

  const runSync = (
    path: string,
    body: unknown,
    opts: { revert?: () => void; onDone?: (o: SyncOutcome) => void; queue?: boolean } = {},
  ) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    void syncActionDetailed(path, 'POST', body, { queue: opts.queue ?? true }).then((outcome) => {
      busyRef.current = false;
      setBusy(false);
      if (outcome.result === 'error') {
        opts.revert?.();
        setError(t(outcome.errorKey ?? 'errorGeneric'));
      } else if (outcome.result === 'queued') {
        setMessage(t('queuedAction'));
      }
      opts.onDone?.(outcome);
      if (isServerOrder) void query.refetch();
    });
  };

  const pickPhoto = () => {
    setPhotoState('uploading');
    void pickAndUploadPhoto().then(({ url, cancelled }) => {
      if (cancelled) { setPhotoState(''); return; }
      setPhotoUrl(url);
      setPhotoState(url ? 'done' : 'failed');
    });
  };

  const accept = () => {
    if (busyRef.current) return;
    if (order.capacityFits === false) { setError(t('errVehicleTooSmall')); return; }
    const name = driverName || sessionName || (DEMO_MODE ? MY_DRIVER.name : '');
    updateOrder(order.id, { state: 'awaiting_payment', driverName: name });
    runSync(`/orders/${order.id}/driver-accept`, undefined, {
      revert: () => updateOrder(order.id, { state: 'awaiting_driver', driverName: undefined }),
    });
  };
  const release = (reason: string) => {
    // Needs the network: a hand-back must reach the server to free the trip.
    runSync(`/orders/${order.id}/driver-release`, { reason, ...(feeToReturn ? { fee_returned: true } : {}) }, {
      queue: false,
      onDone: (o) => {
        if (o.result !== 'ok') return;
        if (DEMO_MODE) updateOrder(order.id, { state: 'awaiting_driver', driverName: undefined });
        setShowRelease(false);
        setMessage(t('tripHandedBack'));
        router.replace('/trips');
      },
    });
  };
  const answerFee = (came: boolean) => {
    // Not queued: the farmer and the shop act on this answer at once.
    runSync(`/orders/${order.id}/${came ? 'confirm-fee' : 'fee-not-received'}`, undefined, { queue: false });
  };
  const confirmBags = () => {
    runSync(`/orders/${order.id}/loaded`, { bags_counted: bags, photo_url: photoUrl ?? undefined }, {
      onDone: (o) => {
        if (o.result === 'error') return;
        setMessage(t('bagsChecked'));
        updateOrder(order.id, { loadedAt: new Date().toISOString() });
        // Demo has no shop on the other side: simulate the pickup code entry.
        if (DEMO_MODE) updateOrder(order.id, { state: 'out_for_delivery' });
      },
    });
  };
  const handover = () => {
    if (busyRef.current) return;
    // Viewer-aware serializer: drivers never receive delivery_otp, so in
    // live mode the server /deliver response is the only OTP check. The trip
    // only shows delivered once the server says so; a handover saved offline
    // waits as "delivery waiting to sync" and is never shown as delivered.
    const entered = otp.trim();
    // #536: a partial/wrong-length code never reaches the server — every
    // mismatch it sees counts toward the 5-attempt lockout.
    if (!isHandoverCode(entered)) {
      setOtpError(t('handoverCodeFormat'));
      return;
    }
    if (DEMO_MODE && entered !== order.deliveryOtp) {
      setOtpError(t('wrongOtp'));
      return;
    }
    setOtpError('');
    if (DEMO_MODE) {
      updateOrder(order.id, { state: 'delivered' });
      setMessage(t('thankYou'));
      return;
    }
    const photo = photoUrl ?? undefined;
    // Proof is optional: GPS only if already allowed, and only a short wait.
    busyRef.current = true;
    setBusy(true);
    void handoverPoint().then((point) => {
      busyRef.current = false;
      setBusy(false);
      sendHandover(entered, photo, point);
    });
  };
  const sendHandover = (entered: string, photo: string | undefined, point: { lat: number; lng: number } | null) => {
    runSync(`/orders/${order.id}/deliver`, {
      otp: entered,
      fee_received: progress.feeReceived,
      fee_method: progress.feeReceived ? progress.feeMethod ?? 'cash' : undefined,
      ...(photo ? { photo_url: photo } : {}),
      ...(point ? { lat: point.lat, lng: point.lng } : {}),
    }, {
      onDone: (o) => {
        if (o.result === 'queued') {
          setProgress(order.id, { pendingDelivery: true });
          setMessage(t('deliveryPendingSync'));
        } else if (o.result === 'ok') {
          setMessage(t('thankYou'));
        } else if (o.errorKey) {
          setOtpError(t(o.errorKey));
        }
      },
    });
  };
  const flagAddress = (kind: AddressFlag, note: string) => {
    // Needs the network: a note saved later from a stale screen helps no one.
    // Send the note exactly as shown (#484): the server clears a missing
    // note, so omitting an empty one hid a deliberate clear locally while
    // wiping it remotely.
    runSync(`/orders/${order.id}/address-flag`, { kind, note }, {
      queue: false,
      onDone: (o) => {
        if (o.result !== 'ok') return;
        updateOrder(order.id, { addressFlag: kind, addressFlagNote: note || undefined });
        setMessage(t('addressFlagSaved'));
      },
    });
  };
  const recordFee = (received: boolean, method?: 'cash' | 'upi') => {
    const feeMethod = received ? method ?? progress.feeMethod ?? 'cash' : undefined;
    setProgress(order.id, { feeReceived: received, ...(feeMethod ? { feeMethod } : {}) });
    // Before handover the fee goes with /deliver; after, it syncs on its own.
    if (stage === 'done') {
      runSync(`/orders/${order.id}/fee-received`, { received, method: feeMethod }, {
        revert: () => setProgress(order.id, { feeReceived: !received }),
        onDone: (o) => { if (o.result === 'ok') setMessage(t('feeSaved')); },
      });
    }
  };
  const report = (kind: ReportKind) => {
    setProgress(order.id, { report: kind });
    runSync(`/orders/${order.id}/report`, { kind, photo_url: photoUrl ?? undefined }, {
      revert: () => setProgress(order.id, { report: undefined }),
      onDone: (o) => {
        if (o.result === 'error') return;
        setMessage(t('disputeSent'));
        setShowUnavailable(false);
        setShowOther(false);
        setConfirmReport(null);
        if (kind === 'farmer_unavailable') {
          updateOrder(order.id, { reportKind: kind, reportAt: new Date().toISOString() });
        }
      },
    });
  };
  const sendArriving = () => {
    if (DEMO_MODE) { setArrivingSent(true); setMessage(t('arrivingSent')); return; }
    // Not queued: a "10 minutes away" alert that arrives later is no use.
    runSync(`/orders/${order.id}/arriving`, undefined, {
      queue: false,
      onDone: (o) => { if (o.result === 'ok') { setArrivingSent(true); setMessage(t('arrivingSent')); } },
    });
  };
  const emergency = () => {
    // Call first: the dialer must open even if the report can't be sent.
    open('tel:112');
    report('emergency');
  };
  const startReturn = () => {
    runSync(`/orders/${order.id}/return-start`, undefined, {
      queue: false,
      onDone: (o) => { if (o.result === 'ok' && DEMO_MODE) updateOrder(order.id, { state: 'returning' }); },
    });
  };

  const bottom = (() => {
    switch (stage) {
      case 'offer':
        return (
          <PrimaryButton
            label={busy ? t('loading') : order.capacityFits === false ? t('tooHeavyForVehicle') : t('acceptTrip')}
            icon="check-circle-outline" disabled={busy || order.capacityFits === false} onPress={accept} />
        );
      case 'toShop':
        if (waitsForFee) return <PrimaryButton label={t('waitForFee')} icon="timer-sand" disabled onPress={() => undefined} />;
        return <PrimaryButton label={t('atShop')} icon="storefront-outline" onPress={() => setProgress(order.id, { stage: 'bags' })} />;
      case 'bags':
        return order.loadedAt
          ? <PrimaryButton label={t('waitingForShopCode')} icon="timer-sand" disabled onPress={() => undefined} />
          : (
            <PrimaryButton
              label={busy ? t('loading') : t('confirmBagsChecked', { count: bags })} icon="package-variant-closed-check"
              disabled={busy || !allChecked || !paid || photoState === 'uploading'} onPress={confirmBags}
            />
          );
      case 'handover':
        if (waitsForBagMoney) return <PrimaryButton label={t('waitForBagMoney')} icon="timer-sand" disabled onPress={() => undefined} />;
        return pendingDelivery
          ? <PrimaryButton label={t('deliveryPendingSync')} icon="cloud-upload-outline" disabled onPress={() => undefined} />
          : <PrimaryButton label={busy ? t('loading') : t('confirmHandover')} icon="handshake-outline" disabled={busy || photoState === 'uploading'} onPress={handover} />;
      default:
        return <PrimaryButton label={t('home')} icon="home-outline" onPress={() => router.replace('/home')} />;
    }
  })();

  const stageLabels = [
    t('newTripOffer'), t('atShop'), t('confirmBagCount', { count: bags }),
    t('handoverTitle'), t(order.state === 'returned' ? 'state_returned' : 'state_delivered'),
  ];
  const stepIndex = stage === 'returning' ? 3 : stage === 'closed' ? 0 : STAGES.indexOf(stage);

  const photoLine = photoState === 'uploading' ? t('photoUploading')
    : photoState === 'failed' ? t('photoUploadFailed')
      : photoState === 'done' ? t('photoUploaded') : '';

  const feeMethodChips = (
    <Row>
      <Chip label={t('feeMethodCash')} icon="cash" selected={(progress.feeMethod ?? 'cash') === 'cash'}
        onPress={() => recordFee(true, 'cash')} />
      <Chip label={t('feeMethodUpi')} icon="qrcode" selected={progress.feeMethod === 'upi'}
        onPress={() => recordFee(true, 'upi')} />
    </Row>
  );

  return (
    <Screen bottom={bottom}>
      <AppHeader eyebrow={`${order.villageName} · ${localiseTime(lang, order.createdAt)}`}
        title={t('tripOffers')} subtitle={order.shopName}>
        <Row>
          <Badge label={t(orderStateKey(order))} tone={stateTone(order.state)} icon="clock-outline" />
          {tripDistanceKm(order) > 0 ? (
            <Badge label={t('shopToVillageKm', { km: tripDistanceKm(order).toFixed(1) })} tone="amber" icon="map-marker-distance" />
          ) : null}
        </Row>
      </AppHeader>
      {message ? <Notice tone="ok" icon="check-circle-outline">{message}</Notice> : null}
      {error ? <Notice tone="warn" icon="alert-circle-outline">{error}</Notice> : null}
      {linkFailed ? <Notice tone="warn" icon="alert-circle-outline">{t('errorGeneric')}</Notice> : null}
      {pendingDelivery ? <Notice tone="info" icon="cloud-upload-outline">{t('deliveryPendingSync')}</Notice> : null}
      {location.active ? (
        location.sharing ? (
          <Notice tone="ok" icon="crosshairs-gps">{t('sharingLocation')}</Notice>
        ) : (
          <ShareLocationCard index={2} busy={location.asking}
            onShare={() => { void location.enable(); }} />
        )
      ) : null}

      <Card index={1}>
        <SectionTitle>{t('status')}</SectionTitle>
        <ProgressStepper steps={stageLabels} current={stepIndex} />
      </Card>

      <Card index={2}>
        <SectionTitle>{t('items')}</SectionTitle>
        {order.items.map((item, n) => (
          <Body key={`${item.productId}-${n}`}>{`${item.productName} × ${item.qty}`}</Body>
        ))}
        <Row>
          <Badge label={t('bags', { count: bags })} tone="neutral" icon="package-variant-closed" />
          {weight !== null ? (
            <Badge label={t('weightKg', { kg: weight })} tone="neutral" icon="weight-kilogram" />
          ) : null}
          {order.capacityFits === false ? (
            <Badge label={t('tooHeavyForVehicle')} tone="danger" icon="alert-outline" />
          ) : null}
        </Row>
        <Caption>{`${t('shop')}: ${order.shopName}`}</Caption>
        <Caption>{`${t('village')}: ${order.villageName}`}</Caption>
        {order.farmerName ? <Caption>{`${t('farmer')}: ${order.farmerName}`}</Caption> : null}
        {order.address ? <Caption>{`${t('address')}: ${order.address}`}</Caption> : null}
        {order.deliverySlot && SLOT_LABELS[order.deliverySlot] ? (
          <Caption>{t('deliverySlotChosen', { slot: t(SLOT_LABELS[order.deliverySlot]!) })}</Caption>
        ) : null}
        <View>
          <AppText style={{ fontSize: 27, fontWeight: '800', color: theme.accent, lineHeight: 35 }}>
            {t(tripFeeKey(order.state), { fee: rupees(order.deliveryFeePaise) })}
          </AppText>
          <Caption>{`${t('total')}: ${money(order.itemTotalPaise)} · ${t(feeFirst ? 'feeFirstNote' : 'deliveryFeeNote')}`}</Caption>
        </View>
      </Card>

      {stage !== 'done' && stage !== 'closed' && stage !== 'returning' ? (
        <SecondaryButton
          label={toFarmer ? t('navigateToFarmer') : t('navigateToShop')}
          icon="navigation-variant-outline" onPress={() => open(mapsUrl(order))} />
      ) : null}
      {toFarmer && !order.address ? <Caption>{t('dropPointVillage')}</Caption> : null}
      {order.farmerPhone && stage !== 'offer' ? (
        <SecondaryButton
          label={`${t('call')}: ${order.farmerPhone}`} icon="phone-outline"
          onPress={() => open(`tel:${order.farmerPhone}`)}
        />
      ) : null}
      {/* #742: shop closed / bags not ready / returning bags — the driver
          needs the shop too, not only the farmer. Same open() as above, so
          a failed dialler tap surfaces the generic error (#637). */}
      {canCallShop(order.shopPhone, stage) ? (
        <SecondaryButton
          label={`${t('callShop')}: ${order.shopPhone}`} icon="phone-outline"
          onPress={() => open(`tel:${order.shopPhone}`)}
        />
      ) : null}

      {/* Accept-first from the driver's side (#792), as on Home. */}
      {stage === 'offer' ? (feeFirst
          ? <Banner index={3} icon="truck-check-outline" title={t('driverAcceptFeeFirst')} />
          : <Banner index={3} icon="truck-check-outline" title={t('driverAcceptBeforePay')} />
      ) : null}
      {stage === 'offer' && offerLeftMin !== null ? (
        <Notice tone={offerLeftMin <= 5 ? 'warn' : 'info'} icon="timer-sand">
          {offerLeftMin > 0 ? t('offerOpenFor', { min: offerLeftMin }) : t('offerClosing')}
        </Notice>
      ) : null}
      {payLeftMin !== null ? (
        <Notice tone={payLeftMin > 0 ? 'info' : 'warn'} icon="clock-outline">
          {payLeftMin > 0 ? t('farmerNotPaidYet', { min: payLeftMin }) : t('farmerPayTimeUp')}
        </Notice>
      ) : null}

      {feeFirst ? (
        <FeeFirstCard index={2} order={order} busy={busy} onAnswer={answerFee}
          minutesLeft={minutesUntil(order.paymentDeadline)} />
      ) : null}

      {stage === 'toShop' || stage === 'bags' || stage === 'handover' ? <PriorAddressNotice order={order} /> : null}

      {(stage === 'toShop' || stage === 'bags') && order.pickupCode ? (
        <TicketCard title={t('showCodeAtShop')} code={order.pickupCode}
          hint={t('confirmBagCount', { count: bags })} />
      ) : null}

      {stage === 'bags' && !order.loadedAt ? (
        <Card index={3}>
          <SectionTitle>{t('bagCheckTitle')}</SectionTitle>
          {!paid ? <Notice tone="info" icon="clock-outline">{t('state_awaiting_payment')}</Notice> : null}
          <Caption>{t('bagCheckHint')}</Caption>
          <Caption>{t('bagsCountedOf', { counted: countedBagTotal(order.items, counted), total: bags })}</Caption>
          {order.items.map((item, n) => {
            const lineCounted = clampCounted(counted[n], item.qty);
            return (
              <View key={`check-${item.productId}-${n}`}>
                <Body>{`${item.productName} × ${item.qty}`}</Body>
                <Row>
                  <View style={{ flex: 1, minWidth: 100 }}>
                    <Caption>{t('bagsCountedOf', { counted: lineCounted, total: item.qty })}</Caption>
                  </View>
                  <Stepper value={lineCounted} min={0} max={item.qty}
                    onChange={(v) => setCounted((c) => ({ ...c, [n]: clampCounted(v, item.qty) }))}
                    decreaseLabel={t('bagCountRemove', { name: item.productName })}
                    increaseLabel={t('bagCountAdd', { name: item.productName })}
                    valueLabel={t('bagCountValue', { name: item.productName, counted: lineCounted, total: item.qty })} />
                </Row>
              </View>
            );
          })}
          <SecondaryButton label={t('loadingPhoto')} icon="camera-outline"
            disabled={photoState === 'uploading'} onPress={pickPhoto} />
          {photoLine ? <Caption>{photoLine}</Caption> : null}
          <SecondaryButton label={t('bagsMismatch')} icon="alert-circle-outline" danger
            disabled={busy} onPress={() => setConfirmReport('bag_mismatch')} />
        </Card>
      ) : null}
      {stage === 'bags' && order.loadedAt ? (
        <Notice tone="ok" icon="check-circle-outline">{t('bagsChecked')}</Notice>
      ) : null}
      {confirmReport === 'bag_mismatch' ? (
        <ReportConfirmCard index={3} kind={confirmReport} busy={busy}
          onConfirm={() => report(confirmReport)}
          onCancel={() => setConfirmReport(null)} />
      ) : null}

      {stage === 'bags' || stage === 'handover' ? (
        <Card index={4}>
          <SectionTitle>{t('safetyTitle')}</SectionTitle>
          <Caption>{`• ${t('safetyBill')}`}</Caption>
          <Caption>{`• ${t('safetyRain')}`}</Caption>
          {capacityKg > 0 && weight !== null ? <Caption>{`• ${t('safetyLoad', { kg: capacityKg, load: weight })}`}</Caption> : null}
          <Caption>{`• ${t('safetyPesticide')}`}</Caption>
          {isUrl(order.billPhotoUrl) ? (
            <SecondaryButton label={t('viewBill')} icon="file-document-outline"
              onPress={() => open(serverUrl(order.billPhotoUrl!))} />
          ) : null}
        </Card>
      ) : null}

      {stage === 'handover' && !pendingDelivery && !arrivingSent && order.reportKind !== 'farmer_unavailable' ? (
        <SecondaryButton label={t('arrivingButton')} icon="bell-ring-outline" disabled={busy} onPress={sendArriving} />
      ) : null}
      {stage === 'handover' && !pendingDelivery && !waitsForBagMoney ? (
        <Card index={3}>
          <SectionTitle>{t('handoverTitle')}</SectionTitle>
          <TextField
            label={t('enterFarmerOtp')} icon="key-outline"
            value={otp}
            onChangeText={(v) => setOtp(cleanHandoverCode(v))}
            placeholder={t('otpPlaceholder')}
            keyboardType="numeric"
            maxLength={6}
            error={otpError || undefined}
          />
          <Caption>{t('supportCodeHint')}</Caption>
          <SecondaryButton label={t('handoverPhoto')} icon="camera-outline"
            disabled={photoState === 'uploading'} onPress={pickPhoto} />
          <Caption>{photoLine || t('handoverPhotoHint')}</Caption>
          {feeFirst ? null : (
            <ToggleRow label={t('feeReceived')} value={progress.feeReceived} onChange={(v) => recordFee(v)} />
          )}
          {!feeFirst && progress.feeReceived ? feeMethodChips : null}
        </Card>
      ) : null}

      {stage === 'handover' && waitLeftMin !== null ? (
        <Card index={5}>
          <Notice tone="warn" icon="account-off-outline">{t('reportLabel_farmer_unavailable')}</Notice>
          {waitLeftMin > 0 ? <Body>{t('waitForFarmer', { min: waitLeftMin })}</Body> : null}
          <SecondaryButton label={t('returnToShop')} icon="keyboard-return"
            disabled={busy || waitLeftMin > 0} onPress={startReturn} />
        </Card>
      ) : null}

      {stage === 'returning' ? (
        <Card index={3}>
          <Notice tone="warn" icon="keyboard-return">{t('returningHint', { shop: order.shopName })}</Notice>
          <SecondaryButton label={t('navigateToShop')} icon="navigation-variant-outline" onPress={() => open(mapsUrl(order))} />
        </Card>
      ) : null}

      {stage === 'done' ? (
        <Card index={3}>
          <Notice tone="ok" icon="check-circle-outline">{t(orderStateKey(order))}</Notice>
          {feeFirst ? null : (
            <ToggleRow label={t('feeReceived')} value={progress.feeReceived} onChange={(v) => recordFee(v)} />
          )}
          {!feeFirst && progress.feeReceived ? feeMethodChips : null}
        </Card>
      ) : null}

      {(stage === 'done' || stage === 'returning') && isServerOrder ? (
        <AddressFlagCard index={4} order={order} busy={busy} onSave={flagAddress} />
      ) : null}

      {stage === 'closed' ? (
        <Notice tone="warn" icon="information-outline">
          {expiredUnpaid ? t('tripExpiredUnpaid') : t(orderStateKey(order))}
        </Notice>
      ) : null}

      {canRelease ? (
        showRelease ? (
          <HandBackCard index={6} busy={busy} {...(feeToReturn ? { feeToReturn } : {})}
            onConfirm={release} onCancel={() => setShowRelease(false)} />
        ) : (
          <SecondaryButton label={t('handBackTrip')} icon="truck-remove-outline" danger
            onPress={() => setShowRelease(true)} />
        )
      ) : null}

      {confirmReport && confirmReport !== 'bag_mismatch' ? (
        <ReportConfirmCard index={6} kind={confirmReport} busy={busy}
          onConfirm={() => report(confirmReport)}
          onCancel={() => setConfirmReport(null)} />
      ) : (
        <>
          {stage === 'handover' || stage === 'bags' ? (
            <SecondaryButton label={t('reportDamage')} icon="alert-circle-outline" danger
              disabled={busy} onPress={() => setConfirmReport('damage')} />
          ) : null}
          {otherProblems(stage).length > 0 ? (
            showOther ? (
              <Card index={6}>
                <SectionTitle>{t('reportOtherProblem')}</SectionTitle>
                <View style={{ gap: 10 }}>
                  {otherProblems(stage).map((kind) => (
                    <SecondaryButton key={kind} label={t(`problem_${kind}` as TranslationKey)} icon="alert-outline"
                      disabled={busy} onPress={() => setConfirmReport(kind)} />
                  ))}
                </View>
                {/* #609: an accidental tap must be undoable without sending
                    a report — same Cancel the hand-back card already has. */}
                <SecondaryButton label={t('cancel')} icon="close"
                  onPress={() => setShowOther(false)} />
              </Card>
            ) : (
              <SecondaryButton label={t('reportOtherProblem')} icon="alert-outline"
                onPress={() => setShowOther(true)} />
            )
          ) : null}
        </>
      )}
      {showEmergency(stage) ? (
        <Card index={7}>
          <SecondaryButton label={t('emergencyCall')} icon="phone-alert" danger onPress={emergency} />
          <Caption>{t('emergencyHint')}</Caption>
        </Card>
      ) : null}
      {stage === 'handover' && !pendingDelivery && order.reportKind !== 'farmer_unavailable' ? (
        showUnavailable ? (
          <Card index={6}>
            <SectionTitle>{t('farmerUnavailable')}</SectionTitle>
            {/* #685: no competing second pick while the spot photo uploads,
                matching the loading/handover photo buttons (#508). */}
            <SecondaryButton label={t('spotPhoto')} icon="camera-outline"
              disabled={photoState === 'uploading'} onPress={pickPhoto} />
            {photoLine ? <Caption>{photoLine}</Caption> : null}
            <PrimaryButton label={busy ? t('loading') : t('reportSubmit')} icon="send-outline"
              disabled={busy || photoState === 'uploading'} onPress={() => report('farmer_unavailable')} />
            {/* #609: collapse without reporting if tapped by accident. */}
            <SecondaryButton label={t('cancel')} icon="close" disabled={busy}
              onPress={() => setShowUnavailable(false)} />
          </Card>
        ) : (
          <SecondaryButton
            label={t('farmerUnavailable')} icon="account-off-outline" danger
            onPress={() => setShowUnavailable(true)}
          />
        )
      ) : null}
    </Screen>
  );
}
