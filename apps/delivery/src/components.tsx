import React, { useEffect, useState } from 'react';
import { View } from 'react-native';
import { AppText,
  Badge, Body, Card, Caption, Chip, Icon, Notice, PrimaryButton, PulseDot, Row, SecondaryButton, SectionTitle, TextField, Title, useTheme, ToggleRow,
} from '@rythulink/ui';
import { useT, localiseTime, type TranslationKey } from '@rythulink/i18n';
import { isFeeFirst, orderBags, orderStateKey, rupees, type Order } from '@rythulink/api';
import { heldForMeSeconds, knownOrderWeightKg, minutesUntil, reportLabelKey, stateTone, tripDistanceKm, tripFeeKey, type OfferBatch, type ReportKind } from './lib';

/** One trip offer / past trip. Pure (no router/native imports) so it is unit-testable. */
export function TripCard({ order, onPress, onAccept, onPass, index, acceptBusy, accepting }: {
  order: Order;
  onPress?: () => void;
  onAccept?: () => void;
  /** Auto-assign (#49): say no to a trip held only for this driver, so it
   *  goes to the next driver straight away. */
  onPass?: () => void;
  index?: number;
  /** #679: an accept (this trip's or another's) is in flight — the button
   *  must not look tappable while taps would be silently dropped. */
  acceptBusy?: boolean;
  /** This trip is the one being accepted: show the loading label. */
  accepting?: boolean;
}) {
  const { t, lang } = useT();
  const theme = useTheme();
  const isOffer = order.state === 'awaiting_driver' || order.state === 'requested';
  // After driver_deadline the farmer is offered pickup or cancel, so the offer may go.
  const offerMin = isOffer && order.state === 'awaiting_driver' ? minutesUntil(order.driverDeadline) : null;
  const weightKg = knownOrderWeightKg(order);
  // Auto-assign (#49): seconds left in which only this driver can take it.
  // Ticks once a second while held; text only, so reduced motion is unaffected.
  const [now, setNow] = useState(() => Date.now());
  const forYouSec = onAccept ? heldForMeSeconds(order, now) : null;
  const held = forYouSec !== null;
  useEffect(() => {
    if (!held) return undefined;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [held]);
  // #579: the card is one button; announce the decision info already shown
  // on it (existing EN/TE strings only). Weight stays out: it can be
  // unknown/partial (#514) and must not be announced as fact.
  const a11yLabel = [
    order.shopName || t('shop'),
    `${t('village')}: ${order.villageName}`,
    t(orderStateKey(order)),
    t('bags', { count: orderBags(order) }),
    forYouSec !== null ? t('offerForYouA11y', { sec: forYouSec }) : null,
    offerMin !== null
      ? (offerMin > 0 ? t('offerOpenFor', { min: offerMin }) : t('offerClosing')) : null,
    tripDistanceKm(order) > 0 ? t('shopToVillageKm', { km: tripDistanceKm(order).toFixed(1) }) : null,
    onAccept && order.capacityFits === false ? t('tooHeavyForVehicle') : null,
    t(tripFeeKey(order.state), { fee: rupees(order.deliveryFeePaise) }),
  ].filter(Boolean).join(', ');
  return (
    <Card onPress={onPress} accessibilityLabel={a11yLabel}
      {...(index !== undefined ? { index } : {})}
      style={onAccept ? { borderColor: theme.accent, borderWidth: 2 } : undefined}>
      <Row>
        <View style={{
          width: 52, height: 52, borderRadius: 17, alignItems: 'center', justifyContent: 'center',
          backgroundColor: theme.tint,
        }}>
          <Icon name="truck-delivery-outline" size={28} color={theme.tintInk} />
        </View>
        <View style={{ flex: 1 }}>
          <Title>{order.shopName || t('shop')}</Title>
          <Caption>{`${t('village')}: ${order.villageName} • ${localiseTime(lang, order.createdAt)}`}</Caption>
        </View>
        {isOffer && onAccept ? <PulseDot /> : null}
      </Row>
      <Body>{order.items.map((i) => `${i.productName} × ${i.qty}`).join(', ')}</Body>
      {forYouSec !== null ? (
        <Badge label={t('offerForYou', { sec: forYouSec })} tone="ok" icon="account-check-outline" />
      ) : null}
      <Row>
        <Badge label={t(orderStateKey(order))} tone={stateTone(order.state)} icon="clock-outline" />
        <Badge label={t('bags', { count: orderBags(order) })} tone="neutral" icon="package-variant-closed" />
        {weightKg !== null ? (
          <Badge label={t('weightKg', { kg: weightKg })} tone="neutral" icon="weight-kilogram" />
        ) : null}
        {offerMin !== null ? (
          <Badge label={offerMin > 0 ? t('offerOpenFor', { min: offerMin }) : t('offerClosing')}
            tone={offerMin <= 5 ? 'warn' : 'neutral'} icon="timer-sand" />
        ) : null}
        {tripDistanceKm(order) > 0 ? (
          <Badge label={t('shopToVillageKm', { km: tripDistanceKm(order).toFixed(1) })} tone="neutral" icon="map-marker-distance" />
        ) : null}
      </Row>
      <Row>
        <View style={{ flex: 1 }}>
          <AppText style={{ fontSize: 26, fontWeight: '800', color: theme.accent, lineHeight: 34 }}>
            {t(tripFeeKey(order.state), { fee: rupees(order.deliveryFeePaise) })}
          </AppText>
          <Caption>{t(isFeeFirst(order) ? 'feeFirstNote' : 'deliveryFeeNote')}</Caption>
        </View>
      </Row>
      {onAccept && order.capacityFits === false ? (
        <Badge label={t('tooHeavyForVehicle')} tone="danger" icon="alert-outline" />
      ) : null}
      {onAccept ? (
        <PrimaryButton
          label={order.capacityFits === false ? t('tooHeavyForVehicle')
            : accepting ? t('loading') : t('acceptTrip')}
          icon="check-circle-outline"
          disabled={order.capacityFits === false || acceptBusy} onPress={onAccept} />
      ) : null}
      {onAccept && onPass && forYouSec !== null ? (
        <SecondaryButton label={t('passTrip')} icon="arrow-right-circle-outline"
          disabled={acceptBusy} onPress={onPass} />
      ) : null}
    </Card>
  );
}

/** #41: several offers from one shop, with one button when they fit together. */
export function BatchCard({ batch, onAcceptAll, index, acceptBusy, accepting }: {
  batch: OfferBatch;
  onAcceptAll: () => void;
  index?: number;
  /** #679: see TripCard — no tappable-looking button while an accept runs. */
  acceptBusy?: boolean;
  /** This batch is the one being accepted: show the loading label. */
  accepting?: boolean;
}) {
  const { t } = useT();
  const theme = useTheme();
  return (
    <Card {...(index !== undefined ? { index } : {})} style={{ borderColor: theme.accent, borderWidth: 2 }}>
      <Row>
        <Icon name="package-variant" size={28} color={theme.tintInk} />
        <View style={{ flex: 1 }}>
          <Title>{t('batchTitle', { count: batch.orders.length, shop: batch.shopName || t('shop') })}</Title>
          {batch.weightKg !== null && batch.freeKg !== null ? (
            <Caption>{t('batchLoad', { kg: batch.weightKg, free: Math.round(batch.freeKg) })}</Caption>
          ) : batch.weightKg !== null ? (
            <Caption>{t('weightKg', { kg: batch.weightKg })}</Caption>
          ) : null}
        </View>
      </Row>
      <Body>{batch.orders.map((o) => o.villageName).filter(Boolean).join(', ')}</Body>
      {/* The fee is what the driver decides on (#555): show the batch total
          here, not just on each offer card below. */}
      <View>
        <AppText style={{ fontSize: 26, fontWeight: '800', color: theme.accent, lineHeight: 34 }}>
          {t('tripFee', { fee: rupees(batch.orders.reduce((sum, o) => sum + o.deliveryFeePaise, 0)) })}
        </AppText>
        <Caption>{t(batch.orders.every(isFeeFirst) ? 'feeFirstNote' : 'deliveryFeeNote')}</Caption>
      </View>
      {batch.fits ? (
        <PrimaryButton
          label={accepting ? t('loading') : t('acceptTogether', { count: batch.orders.length })}
          icon="check-all" disabled={acceptBusy} onPress={onAcceptAll} />
      ) : batch.weightKg === null ? (
        // #661: unknown weight used to render nothing here — no button and
        // no reason. Say what is unknown; one-by-one accept still works.
        <Caption>{t('batchWeightUnknown')}</Caption>
      ) : batch.freeKg === null ? (
        // #661: unknown vehicle space is not "too heavy" — don't claim it.
        <Caption>{t('batchSpaceUnknown')}</Caption>
      ) : (
        <Caption>{t('batchTooHeavy')}</Caption>
      )}
    </Card>
  );
}

/** #48: the reasons a driver can give; matches ADDRESS_FLAGS on the server. */
export const ADDRESS_FLAGS = ['narrow_road', 'hard_to_find', 'no_vehicle_access', 'other'] as const;
export type AddressFlag = typeof ADDRESS_FLAGS[number];
const FLAG_KEYS: Record<AddressFlag, TranslationKey> = {
  narrow_road: 'addressFlag_narrow_road', hard_to_find: 'addressFlag_hard_to_find',
  no_vehicle_access: 'addressFlag_no_vehicle_access', other: 'addressFlag_other',
};
const flagKey = (kind: string): TranslationKey => FLAG_KEYS[kind as AddressFlag] ?? 'addressFlag_other';

/** A note an earlier driver left about this farmer's drop point (#48). */
export function PriorAddressNotice({ order }: { order: Order }) {
  const { t } = useT();
  const prior = order.priorAddressFlag;
  if (!prior) return null;
  const flag = t(flagKey(prior.kind)) + (prior.note ? `: ${prior.note}` : '');
  return <Notice tone="info" icon="map-marker-alert-outline">{t('priorAddressFlag', { flag })}</Notice>;
}

/** After reaching the drop point, the driver can leave a note for the next driver (#48). */
export function AddressFlagCard({ order, busy, onSave, index }: {
  order: Order;
  busy?: boolean;
  onSave: (kind: AddressFlag, note: string) => void;
  index?: number;
}) {
  const { t } = useT();
  // Start from what is already saved (#484): a blank field hid the saved
  // note, Save stayed disabled behind a visibly-selected chip, and
  // re-saving blank wiped the note on the server.
  const savedKind = (ADDRESS_FLAGS as readonly string[]).includes(order.addressFlag ?? '')
    ? order.addressFlag as AddressFlag : null;
  const [kind, setKind] = useState<AddressFlag | null>(savedKind);
  const [note, setNote] = useState(order.addressFlagNote ?? '');
  const [touched, setTouched] = useState(false);
  // The saved flag can arrive after mount (trip refetch); adopt it until
  // the driver starts editing, then never overwrite his typing.
  useEffect(() => {
    if (touched) return;
    setKind(savedKind);
    setNote(order.addressFlagNote ?? '');
  }, [touched, savedKind, order.addressFlagNote]);
  return (
    <Card {...(index !== undefined ? { index } : {})}>
      <SectionTitle>{t('addressFlagTitle')}</SectionTitle>
      {order.addressFlag ? <Caption>{t('addressFlagSaved')}</Caption> : null}
      {/* Column, not Row: the long "vehicle could not reach" label overflowed
          the card edge at 360px instead of wrapping (#484 screenshots). */}
      <View style={{ gap: 10, alignItems: 'flex-start' }}>
        {ADDRESS_FLAGS.map((k) => (
          <Chip key={k} label={t(flagKey(k))} selected={kind === k}
            onPress={() => { setTouched(true); setKind(k); }} />
        ))}
      </View>
      <TextField label={t('addressFlagNote')} icon="note-text-outline" value={note}
        onChangeText={(v) => { setTouched(true); setNote(v); }} maxLength={200} />
      <PrimaryButton label={t('addressFlagSend')} icon="content-save-outline"
        disabled={busy || !kind} onPress={() => { if (kind) onSave(kind, note.trim()); }} />
    </Card>
  );
}

/**
 * #502: a trip report notifies the shop and the farmer at once and cannot be
 * undone, so choosing a problem only opens this card — nothing is sent until
 * the driver taps Send report. Cancel returns to the trip untouched.
 */
export function ReportConfirmCard({ kind, busy, onConfirm, onCancel, index }: {
  kind: ReportKind;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  index?: number;
}) {
  const { t } = useT();
  return (
    <Card {...(index !== undefined ? { index } : {})}>
      <SectionTitle>{t(reportLabelKey(kind))}</SectionTitle>
      <Caption>{t('reportConfirmHint')}</Caption>
      <PrimaryButton label={busy ? t('loading') : t('reportSubmit')} icon="send-outline"
        disabled={busy} onPress={onConfirm} />
      <SecondaryButton label={t('cancel')} icon="close" disabled={busy} onPress={onCancel} />
    </Card>
  );
}

/** Hand-back reasons; values are what driver-release has always received. */
export const RELEASE_REASONS: { key: TranslationKey; value: string }[] = [
  { key: 'reasonBreakdown', value: 'breakdown' },
  { key: 'reasonTooFar', value: 'too far' },
  { key: 'reasonShopClosed', value: 'shop closed' },
  { key: 'reasonOther', value: 'other' },
];

/**
 * #597: a reason chip used to send driver-release on the tap itself, so one
 * mis-tap lost the trip with no undo. Chips now only select (as they do for
 * the address flag); nothing is sent until the explicit confirm button.
 */
export function HandBackCard({ busy, onConfirm, onCancel, index, feeToReturn }: {
  busy?: boolean;
  /** Fee first: the farmer's fee ("100") this driver must send back first. */
  feeToReturn?: string;
  onConfirm: (reason: string) => void;
  onCancel: () => void;
  index?: number;
}) {
  const { t } = useT();
  const [reason, setReason] = useState<string | null>(null);
  const [feeSent, setFeeSent] = useState(false);
  return (
    <Card {...(index !== undefined ? { index } : {})}>
      <SectionTitle>{t('handBackReason')}</SectionTitle>
      <Caption>{t('handBackConfirmHint')}</Caption>
      <View style={{ gap: 10, alignItems: 'flex-start' }}>
        {RELEASE_REASONS.map((r) => (
          <Chip key={r.value} label={t(r.key)} icon="truck-remove-outline"
            selected={reason === r.value} disabled={busy}
            onPress={() => setReason(r.value)} />
        ))}
      </View>
      {feeToReturn ? (
        <>
          <Notice tone="warn" icon="cash-refund">{t('feeBackFirst', { fee: feeToReturn })}</Notice>
          <ToggleRow label={t('feeBackSent', { fee: feeToReturn })} value={feeSent} onChange={setFeeSent} />
        </>
      ) : null}
      <PrimaryButton label={busy ? t('loading') : t('handBackTrip')} icon="truck-remove-outline"
        disabled={busy || !reason || (Boolean(feeToReturn) && !feeSent)}
        onPress={() => { if (reason) onConfirm(reason); }} />
      <SecondaryButton label={t('cancel')} icon="close" disabled={busy} onPress={onCancel} />
    </Card>
  );
}

/**
 * #699: while the OS location-permission prompt is in flight the button
 * must look busy and stop taking taps (repeat taps fired repeat prompts),
 * matching the Accept/Retry busy states. Existing EN/TE strings only.
 */
export function ShareLocationCard({ busy, onShare, index }: {
  busy?: boolean;
  onShare: () => void;
  index?: number;
}) {
  const { t } = useT();
  return (
    <Card {...(index !== undefined ? { index } : {})}>
      <SectionTitle>{t('shareLocationTitle')}</SectionTitle>
      <Caption>{t('shareLocationHint')}</Caption>
      <SecondaryButton label={busy ? t('loading') : t('shareLocationButton')}
        icon="crosshairs-gps" disabled={busy} onPress={onShare} />
    </Card>
  );
}
