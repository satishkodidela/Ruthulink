import React from 'react';
import { Body, Caption, Card, Notice, PrimaryButton, SecondaryButton, SectionTitle } from '@rythulink/ui';
import { useT } from '@rythulink/i18n';
import { isFeeFirst, rupees, type Order } from '@rythulink/api';

/**
 * Whose money the trip is waiting for (fee first, bags at the door): first
 * the driver's own fee, then the shop's bag money. Every step says what to
 * do with the bags, because leaving them unpaid is the one costly mistake.
 */
export function FeeFirstCard({ order, busy, onAnswer, minutesLeft, index }: {
  order: Order;
  busy: boolean;
  /** true: the fee has come; false: it has not. */
  onAnswer: (came: boolean) => void;
  minutesLeft: number | null;
  index?: number;
}) {
  const { t } = useT();
  if (!isFeeFirst(order)) return null;
  const fee = rupees(order.deliveryFeePaise);
  const total = rupees(order.itemTotalPaise);
  const at = index !== undefined ? { index } : {};

  if (order.state === 'awaiting_payment' && order.driverName) {
    const came = (
      <PrimaryButton label={t('feeCame', { fee })} icon="cash-check" disabled={busy} onPress={() => onAnswer(true)} />
    );
    return (
      <Card {...at}>
        <SectionTitle>{t('feeFirstTitle', { fee })}</SectionTitle>
        {order.paymentDeclared ? (
          <>
            <Body>{t('feeCheckUpi', { fee })}</Body>
            {came}
            <SecondaryButton label={t('feeNotCome')} icon="cash-remove" danger disabled={busy}
              onPress={() => onAnswer(false)} />
          </>
        ) : (
          <>
            <Notice tone="warn" icon="hand-back-right-outline">{t('feeWait')}</Notice>
            {minutesLeft !== null ? (
              <Caption>{minutesLeft > 0 ? t('feeWaitMinutes', { min: minutesLeft }) : t('farmerPayTimeUp')}</Caption>
            ) : null}
            {order.paymentRefused ? <><Body>{t('feeRefusedWait')}</Body>{came}</> : null}
          </>
        )}
      </Card>
    );
  }
  if (order.state === 'paid' || order.state === 'ready') {
    return <Notice tone="ok" icon="cash-check">{t('feeGotGoShop', { fee })}</Notice>;
  }
  if (order.state === 'out_for_delivery') {
    if (order.bagsPaidAt) return <Notice tone="ok" icon="cash-check">{t('bagMoneyCame')}</Notice>;
    return (
      <Card {...at}>
        <SectionTitle>{t('bagMoneyTitle', { amount: total })}</SectionTitle>
        <Notice tone="warn" icon="hand-back-right-outline">{t('bagMoneyKeep')}</Notice>
        <Body>{t(order.paymentDeclared ? 'bagMoneyChecking' : 'bagMoneyLetCheck', { shop: order.shopName })}</Body>
      </Card>
    );
  }
  if (order.state === 'returning' || order.state === 'returned') {
    return <Notice tone="info" icon="cash-check">{t('feeKeptOnReturn', { fee })}</Notice>;
  }
  return null;
}
