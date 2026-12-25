// Which bag the farmer saw when ordering (#810), so the counter gives that
// company and batch, not simply the next bag on the stack.
import React from 'react';
import { View } from 'react-native';
import { Body, Caption, Card, Notice, PhotoFrame, SectionTitle } from '@rythulink/ui';
import { useT } from '@rythulink/i18n';
import type { Order, OrderState } from '@rythulink/api';
import { bagKey } from './bag-photo';

/** The shop still has the bags to hand over. */
const STILL_TO_GIVE: OrderState[] = ['requested', 'accepted', 'awaiting_driver', 'awaiting_payment', 'paid', 'ready'];

export function OrderBags({ order }: { order: Order }) {
  const { t } = useT();
  const items = order.items.filter((i) => i.bagPhoto);
  if (items.length === 0) return null;
  const pack = items.every((i) => i.bagPhoto!.unit === 'pack');
  return (
    <Card>
      <SectionTitle>{t(pack ? 'bagShownShopPack' : 'bagShownShop')}</SectionTitle>
      {STILL_TO_GIVE.includes(order.state)
        ? <Notice tone="info" icon="information-outline">{t('bagGiveSame')}</Notice> : null}
      {items.map(({ bagPhoto, productName }) => {
        const company = t('bagCompanyLine', { name: bagPhoto!.company });
        return (
          <View key={bagPhoto!.id} style={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}>
            <PhotoFrame uri={bagPhoto!.thumbUrl} width={96} height={96} label={`${productName}. ${company}`} failedLabel={t('retry')} />
            <View style={{ flex: 1, gap: 2 }}>
              <Body bold>{productName}</Body>
              <Body>{company}</Body>
              <Caption>
                {bagPhoto!.batchNo ? t('bagBatchLine', { no: bagPhoto!.batchNo }) : t(bagKey('bagNoBatchTick', bagPhoto!.unit))}
              </Caption>
            </View>
          </View>
        );
      })}
    </Card>
  );
}
