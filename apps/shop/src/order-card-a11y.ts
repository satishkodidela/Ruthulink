import { orderBags, orderStateKey, type Order } from '@rythulink/api';
import type { TranslationKey } from '@rythulink/i18n';
import { money } from './lib';
import { nextStepKey } from './orders';
import { lineStockStates } from './order-stock';

type Translate = (key: TranslationKey, params?: Record<string, string | number>) => string;

/**
 * One screen-reader label for a pressable OrderCard (#583), composed only
 * from strings already on the card (no new EN/TE strings): who, where,
 * total, what, what the shop does next, state, fulfilment, bags, and the
 * accept countdown for a new request. Weight is deliberately not announced
 * while unknown item weight can read as 0 kg (#510).
 */
export function orderCardA11yLabel(
  order: Order,
  t: Translate,
  acceptMins: number | null,
): string {
  const step = nextStepKey(order);
  const parts = [
    order.farmerName || t('farmer'),
    order.villageName,
    money(order.itemTotalPaise),
    order.items.map((i) => `${i.productName} × ${i.qty}`).join(', '),
    // #773: announce stock on hand / shortfall on a new request too.
    ...(order.state === 'requested'
      ? lineStockStates(order).map((s) => (s.kind === 'short'
        ? t('orderStockShort', { have: s.have ?? 0, need: s.need })
        : s.kind === 'markedOut' ? t('orderStockMarkedOut')
          : s.kind === 'unknown' ? t('orderStockUnknown')
            : t('orderStockOnHand', { count: s.have ?? 0 })))
      : []),
    ...(step ? [t(step)] : []),
    t(orderStateKey(order)),
    t(order.fulfilment === 'delivery' ? 'delivery' : 'pickup'),
    t('bags', { count: orderBags(order) }),
    ...(acceptMins !== null
      ? [acceptMins > 0 ? t('minutesLeft', { minutes: acceptMins }) : t('timeUp')]
      : []),
  ];
  return parts.filter((p) => p.trim().length > 0).join(', ');
}
