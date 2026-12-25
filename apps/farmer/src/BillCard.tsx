import React from 'react';
import { Body, Card, SecondaryButton, SectionTitle } from '@rythulink/ui';
import { useT } from '@rythulink/i18n';
import type { Order } from '@rythulink/api';
import { billStatus } from './bill';

/** The shop's bill on an order (#834): open it, or say honestly that it is missing. */
export function BillCard({ order, index, onView, children }: {
  order: Pick<Order, 'state' | 'billPhotoUrl'>; index?: number; onView: () => void;
  /** Shown only when the bill is missing (Call shop). */
  children?: React.ReactNode;
}) {
  const { t } = useT();
  const status = billStatus(order);
  if (!status) return null;
  return (
    <Card index={index}>
      <SectionTitle>{t('shopBill')}</SectionTitle>
      {status === 'ready' ? (
        <SecondaryButton label={t('viewBill')} icon="receipt-text-outline" onPress={onView} />
      ) : (
        <>
          <Body muted>{t('billNotAdded')}</Body>
          {children}
        </>
      )}
    </Card>
  );
}
