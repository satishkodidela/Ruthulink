import React, { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Body, Caption, Card, Notice, PrimaryButton, SecondaryButton, SectionTitle, TextField } from '@rythulink/ui';
import { useT } from '@rythulink/i18n';
import { isUpiId } from '@rythulink/api';
import { syncActionDetailed } from './lib';

/**
 * The UPI ID farmers send the delivery fee to. One wrong letter sends the
 * driver's money to a stranger, so a change shows the new ID once more and
 * is saved only on the second tap.
 */
export function UpiCard({ upiId, index }: { upiId?: string | undefined; index?: number }) {
  const { t } = useT();
  const client = useQueryClient();
  const [editing, setEditing] = useState(!upiId);
  const [value, setValue] = useState(upiId ?? '');
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const next = () => {
    if (!isUpiId(value)) { setError(t('driverUpiInvalid')); return; }
    setError('');
    setChecking(true);
  };
  const save = () => {
    if (busy) return;
    setBusy(true);
    // Not queued: the driver must know which ID farmers will see.
    void syncActionDetailed('/drivers/me', 'PATCH', { upi_id: value.trim() }, { queue: false }).then((o) => {
      setBusy(false);
      setChecking(false);
      if (o.result !== 'ok') { setError(t(o.errorKey ?? 'errorGeneric')); return; }
      client.setQueryData(['driver-profile'], (old: object | undefined) => (old ? { ...old, upiId: value.trim() } : old));
      setEditing(false);
    });
  };
  return (
    <Card {...(index !== undefined ? { index } : {})}>
      <SectionTitle>{t('driverUpiLabel')}</SectionTitle>
      <Caption>{t('driverUpiHint')}</Caption>
      {error ? <Notice tone="warn" icon="alert-circle-outline">{error}</Notice> : null}
      {!editing ? (
        <>
          <Body bold>{value}</Body>
          <SecondaryButton label={t('driverUpiChange')} icon="pencil-outline" onPress={() => setEditing(true)} />
        </>
      ) : checking ? (
        <>
          <Notice tone="warn" icon="eye-check-outline">{t('driverUpiCheck', { upi: value.trim() })}</Notice>
          <PrimaryButton label={busy ? t('loading') : t('driverUpiRight')} icon="check" disabled={busy} onPress={save} />
          <SecondaryButton label={t('driverUpiFix')} icon="pencil-outline" disabled={busy} onPress={() => setChecking(false)} />
        </>
      ) : (
        <>
          <TextField label={t('driverUpiLabel')} icon="cash-fast" value={value} autoCapitalize="none"
            onChangeText={(v) => setValue(v.replace(/\s/g, ''))} placeholder={t('driverUpiPlaceholder')} testID="upi-id" />
          <PrimaryButton label={t('driverUpiSave')} icon="arrow-right" onPress={next} />
        </>
      )}
    </Card>
  );
}
