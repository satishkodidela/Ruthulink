// The bag the farmer was shown when ordering (#810), with what to compare
// before taking it. The photo stays the same whatever the shop uploads later.
import React from 'react';
import { Body, Card, Notice, SectionTitle } from '@rythulink/ui';
import { useT } from '@rythulink/i18n';
import { isFeeFirst, type Order, type OrderItem, type OrderState } from '@rythulink/api';
import { BagPhotoSummary } from './BagPhoto';

/** The bag is, or may still get, on its way to the farmer. */
const BAG_TO_COME: OrderState[] = [
  'requested', 'accepted', 'awaiting_driver', 'awaiting_payment', 'paid', 'ready', 'out_for_delivery',
];

export function OrderBags({ order, nameOf }: { order: Order; nameOf: (item: OrderItem) => string }) {
  const { t } = useT();
  const items = order.items.filter((i) => i.bagPhoto);
  if (items.length === 0) return null;
  // Pack words only when every photo is of a pack.
  const pack = items.every((i) => i.bagPhoto!.unit === 'pack');
  // Fee first: the farmer pays for the bags at the door, after this check.
  const check = isFeeFirst(order) ? (pack ? 'bagCheckDoorPack' : 'bagCheckDoor') : order.fulfilment === 'delivery'
    ? (pack ? 'bagCheckDeliveryPack' : 'bagCheckDelivery')
    : (pack ? 'bagCheckPickupPack' : 'bagCheckPickup');
  return (
    <Card index={2}>
      <SectionTitle>{t(pack ? 'bagShownFarmerPack' : 'bagShownFarmer')}</SectionTitle>
      {BAG_TO_COME.includes(order.state) && !(isFeeFirst(order) && order.bagsPaidAt) ? <Notice tone="warn" icon="eye-check-outline">{t(check)}</Notice> : null}
      {items.map((i) => (
        <React.Fragment key={i.bagPhoto!.id}>
          {items.length > 1 ? <Body bold>{nameOf(i)}</Body> : null}
          <BagPhotoSummary photo={i.bagPhoto!} unit={i.bagPhoto!.unit} warnOld={false} />
        </React.Fragment>
      ))}
    </Card>
  );
}
