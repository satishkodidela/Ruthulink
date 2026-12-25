import React, { useState } from 'react';
import { Linking, View } from 'react-native';
import {
  Body, Caption, Card, Chip, Notice, PrimaryButton, SecondaryButton, SectionTitle, TextField, TicketCard, Title,
} from '@rythulink/ui';
import { useT, type TranslationKey } from '@rythulink/i18n';
import { isFeeFirst, rupees, type Order, type RefuseReason } from '@rythulink/api';
import { openCallShop } from './callShop';
import { payMinutesLeft } from './orderActions';
import { isUpiId, upiPayUrl } from './upi';

export const REFUSE_REASONS: RefuseReason[] = ['damaged', 'wrong_item', 'expired', 'changed_mind'];

/** Pay one person by UPI: open the farmer's own UPI app, then say it is done. */
function UpiSteps({ order, upiId, payee, amountPaise, busy, onPaid }: {
  order: Order; upiId: string | undefined; payee: string; amountPaise: number; busy: boolean; onPaid: () => void;
}) {
  const { t } = useT();
  const [opened, setOpened] = useState(false);
  const [noApp, setNoApp] = useState(false);
  const url = upiPayUrl({ upiId, payeeName: payee, amountPaise, note: `RUTHU order ${order.id.slice(0, 8).toUpperCase()}` });
  const amount = rupees(amountPaise);
  if (!url || !isUpiId(upiId)) {
    return <Notice tone="warn" icon="alert-circle-outline">{t('payeeUpiMissing', { name: payee })}</Notice>;
  }
  const open = () => {
    Linking.openURL(url).then(() => setNoApp(false)).catch(() => setNoApp(true)).finally(() => setOpened(true));
  };
  return (
    <>
      <Body>{t('payeeUpi', { name: payee, upi: upiId })}</Body>
      {noApp ? <Notice tone="warn" icon="cellphone-off">{t('upiNoApp', { amount, upi: upiId })}</Notice>
        : opened ? <Notice tone="info" icon="information-outline">{t('payeeConfirmHint')}</Notice> : null}
      {opened ? (
        <>
          <PrimaryButton label={`${t('iHavePaid')} · ₹${amount}`} icon="cellphone-check" disabled={busy} onPress={onPaid} />
          <SecondaryButton label={t('upiOpenAgain')} icon="refresh" onPress={open} />
        </>
      ) : (
        <PrimaryButton label={t('payeePay', { name: payee, amount })} icon="cellphone-arrow-down" onPress={open} />
      )}
    </>
  );
}

/** The farmer has paid this driver, or is about to: let them talk. */
function CallDriver({ phone }: { phone?: string | undefined }) {
  const { t } = useT();
  const [failed, setFailed] = useState(false);
  if (!phone) return null;
  return (
    <>
      <SecondaryButton label={t('callDriver')} icon="phone-outline"
        onPress={() => { void openCallShop(phone, (u) => Linking.openURL(u)).then((ok) => setFailed(!ok)); }} />
      {failed ? <Notice tone="warn" icon="alert-circle-outline">{t('errorGeneric')}</Notice> : null}
    </>
  );
}

/** "I don't want to take them": why, and who bears the fee, before it is sent. */
function RefuseCard({ order, busy, onRefuse, onBack }: {
  order: Order; busy: boolean; onRefuse: (reason: RefuseReason, note: string) => void; onBack: () => void;
}) {
  const { t } = useT();
  const [reason, setReason] = useState<RefuseReason | null>(null);
  const [note, setNote] = useState('');
  const fee = rupees(order.deliveryFeePaise);
  return (
    <>
      <Title>{t('refuseWhy')}</Title>
      <View style={{ gap: 10, alignItems: 'flex-start' }}>
        {REFUSE_REASONS.map((r) => (
          <Chip key={r} label={t(`refuse_${r}` as TranslationKey)} selected={reason === r} onPress={() => setReason(r)} />
        ))}
      </View>
      {reason ? (
        <>
          <TextField label={t('refuseNote')} icon="text" value={note} onChangeText={setNote} placeholder={t('details')} />
          <Notice tone="warn" icon="cash-refund">
            {t(reason === 'changed_mind' ? 'refuseFeeLost' : 'refuseFeeBack', { fee, shop: order.shopName })}
          </Notice>
        </>
      ) : null}
      <SecondaryButton label={t('refuseSend')} icon="keyboard-return" danger disabled={busy || !reason}
        onPress={() => { if (reason) onRefuse(reason, note.trim()); }} />
      <SecondaryButton label={t('back')} icon="arrow-left" disabled={busy} onPress={onBack} />
    </>
  );
}

/**
 * Fee first, bags at the door: one card for whichever payment is next. The
 * bag payment opens only after the farmer says the bags are good, because
 * once the shop is paid the driver leaves.
 */
export function FeeFirstPay({ order, busy, onPaid, onRefuse, index }: {
  order: Order; busy: boolean;
  /** Declares the payment being asked for now. */
  onPaid: () => void;
  onRefuse: (reason: RefuseReason, note: string) => void;
  index?: number;
}) {
  const { t } = useT();
  const [step, setStep] = useState<'check' | 'pay' | 'refuse'>('check');
  if (!isFeeFirst(order)) return null;
  const at = index !== undefined ? { index } : {};
  const fee = rupees(order.deliveryFeePaise);
  const total = rupees(order.itemTotalPaise);
  const driver = order.driverName || t('driver');

  if (order.state === 'awaiting_driver' && order.feeBackAt) {
    return <Notice tone="warn" icon="cash-refund">{t('feeBackCheck')}</Notice>;
  }
  if (order.state === 'awaiting_payment') {
    const left = payMinutesLeft(order);
    if (order.paymentDeclared) {
      return (
        <>
          <Notice tone="ok" icon="check-circle-outline">{t('feeSentWait', { fee, name: driver })}</Notice>
          <CallDriver phone={order.driverPhone} />
        </>
      );
    }
    return (
      <Card {...at}>
        <Title>{t('feePayTitle', { fee })}</Title>
        <Body>{t('feePayWhy', { amount: total })}</Body>
        {order.paymentRefused ? <Notice tone="warn" icon="cash-remove">{t('feeRefusedFarmer')}</Notice> : null}
        {left === null ? null : left > 0
          ? <Notice tone="info" icon="clock-outline">{t('payWithin', { minutes: left })}</Notice>
          : <Notice tone="warn" icon="clock-alert-outline">{t('payTimeUpFarmer')}</Notice>}
        {left === 0 ? null : (
          <UpiSteps order={order} upiId={order.driverUpiId} payee={driver} amountPaise={order.deliveryFeePaise}
            busy={busy} onPaid={onPaid} />
        )}
        <CallDriver phone={order.driverPhone} />
      </Card>
    );
  }
  if (order.state === 'paid' || order.state === 'ready') {
    return <Notice tone="ok" icon="cash-check">{t('feeDoneNext', { amount: total, shop: order.shopName })}</Notice>;
  }
  if (order.state === 'returning' && order.refuseReason) {
    return (
      <Notice tone="info" icon="cash-refund">
        {t(order.refuseReason === 'changed_mind' ? 'refuseFeeLost' : 'refuseFeeBack', { fee, shop: order.shopName })}
      </Notice>
    );
  }
  if (order.state !== 'out_for_delivery') return null;
  if (order.bagsPaidAt) {
    return (
      <>
        <Notice tone="ok" icon="cash-check">{t('doorPaidCode')}</Notice>
        {order.deliveryOtp
          ? <TicketCard title={t('deliveryOtpTitle')} code={order.deliveryOtp} hint={t('deliveryOtpHint')} /> : null}
      </>
    );
  }
  if (order.paymentDeclared) {
    return <Notice tone="info" icon="clock-outline">{t('doorSentWait', { amount: total, shop: order.shopName })}</Notice>;
  }
  return (
    <Card {...at}>
      {step === 'refuse' ? (
        <RefuseCard order={order} busy={busy} onRefuse={onRefuse} onBack={() => setStep('check')} />
      ) : step === 'pay' ? (
        <>
          <Title>{t('doorPayTitle', { amount: total })}</Title>
          {order.paymentRefused ? <Notice tone="warn" icon="cash-remove">{t('doorRefusedFarmer')}</Notice> : null}
          <UpiSteps order={order} upiId={order.shopUpiId} payee={order.shopName} amountPaise={order.itemTotalPaise}
            busy={busy} onPaid={onPaid} />
          <SecondaryButton label={t('back')} icon="arrow-left" disabled={busy} onPress={() => setStep('check')} />
        </>
      ) : (
        <>
          <SectionTitle>{t('doorCheckTitle')}</SectionTitle>
          {order.paymentRefused ? <Notice tone="warn" icon="cash-remove">{t('doorRefusedFarmer')}</Notice> : null}
          <Body>{`1. ${t('doorCheckName')}`}</Body>
          <Body>{`2. ${t('doorCheckCount', { count: order.items.reduce((n, i) => n + i.qty, 0) })}`}</Body>
          <Body>{`3. ${t('doorCheckState')}`}</Body>
          <PrimaryButton label={t('doorBagsGood')} icon="check-circle-outline" disabled={busy} onPress={() => setStep('pay')} />
          <SecondaryButton label={t('doorBagsBad')} icon="keyboard-return" danger disabled={busy} onPress={() => setStep('refuse')} />
          <Caption>{t('doorPayLater', { amount: total })}</Caption>
          <CallDriver phone={order.driverPhone} />
        </>
      )}
    </Card>
  );
}
