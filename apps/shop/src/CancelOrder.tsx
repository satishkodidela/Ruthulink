import React, { useState } from 'react';
import { View } from 'react-native';
import { Body, Card, Chip, Caption, Notice, SecondaryButton, TextField, Title } from '@rythulink/ui';
import { rejectReasonCode, useT, type TranslationKey } from '@rythulink/i18n';
import { type Order } from '@rythulink/api';
import { money } from './lib';
import { cancelMoneyStep, cancelRestocks } from './orders';

const CANCEL_REASONS: TranslationKey[] = [
  'rejectReasonOutOfStock', 'rejectReasonDamaged', 'rejectReasonFarmerAsked', 'rejectReasonClosed',
];

export interface ShopCancelBody { reason: string; payment_received?: boolean }

/** The request for POST /orders/{id}/shop-cancel, or the field still missing. */
export function cancelBody(
  order: Pick<Order, 'state' | 'paymentDeclared' | 'payPlan' | 'feeReceived'>, reasonText: string, moneyCame: boolean | null,
): { body: ShopCancelBody } | { missing: 'reason' | 'money' } {
  const text = reasonText.trim();
  if (!text) return { missing: 'reason' };
  const step = cancelMoneyStep(order);
  if (step === 'ask' && moneyCame === null) return { missing: 'money' };
  return {
    body: {
      // Presets go as codes so the farmer reads them in their own language.
      reason: rejectReasonCode(text) ?? text,
      ...(step === 'ask' ? { payment_received: moneyCame === true } : {}),
    },
  };
}

/** Second step of "Cancel this order" (#710): why, what happens to the
 *  money and to the bags, then the actual cancel. */
export function CancelOrderCard({ order, busy, onCancel, onBack }: {
  order: Pick<Order, 'state' | 'paymentDeclared' | 'itemTotalPaise' | 'payPlan' | 'feeReceived' | 'deliveryFeePaise'>;
  busy: boolean; onCancel: (body: ShopCancelBody) => void; onBack: () => void;
}) {
  const { t } = useT();
  const [reason, setReason] = useState('');
  const [moneyCame, setMoneyCame] = useState<boolean | null>(null);
  const [missing, setMissing] = useState<'reason' | 'money' | null>(null);
  const step = cancelMoneyStep(order);
  const amount = money(order.itemTotalPaise).replace('₹', '');
  const submit = () => {
    const result = cancelBody(order, reason, moneyCame);
    if ('missing' in result) { setMissing(result.missing); return; }
    setMissing(null);
    onCancel(result.body);
  };
  return (
    <Card index={2}>
      <Title>{t('shopCancelWhy')}</Title>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {CANCEL_REASONS.map((key) => (
          <Chip key={key} label={t(key)} selected={reason === t(key)}
            onPress={() => { setReason(t(key)); setMissing(null); }} />
        ))}
      </View>
      <TextField label={t('rejectReasonOther')} icon="close-circle-outline" value={reason}
        onChangeText={(v) => { setReason(v); setMissing(null); }}
        error={missing === 'reason' ? t('requiredField') : undefined} />
      {step === 'ask' ? (
        <>
          <Body bold>{t('shopCancelMoneyQuestion', { amount })}</Body>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            <Chip label={t('shopCancelMoneyYes')} selected={moneyCame === true}
              onPress={() => { setMoneyCame(true); setMissing(null); }} />
            <Chip label={t('shopCancelMoneyNo')} selected={moneyCame === false}
              onPress={() => { setMoneyCame(false); setMissing(null); }} />
          </View>
          {missing === 'money' ? <Notice tone="warn" icon="alert-circle-outline">{t('requiredField')}</Notice> : null}
        </>
      ) : null}
      {step === 'owed' || moneyCame === true ? (
        <Notice tone="warn" icon="cash-refund">{t('shopCancelRefundNote', { amount })}</Notice>
      ) : null}
      {step === 'fee' ? (
        <Notice tone="warn" icon="cash-refund">
          {t('shopCancelFeeNote', { amount: money(order.deliveryFeePaise).replace('₹', '') })}
        </Notice>
      ) : null}
      <Caption>{t(cancelRestocks(rejectReasonCode(reason)) ? 'shopCancelRestock' : 'shopCancelNoRestock')}</Caption>
      <SecondaryButton label={t('shopCancelOrder')} icon="close" danger disabled={busy} onPress={submit} />
      <SecondaryButton label={t('back')} icon="arrow-left" disabled={busy} onPress={onBack} />
    </Card>
  );
}
