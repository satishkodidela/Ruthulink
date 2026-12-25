import React from 'react';
import { View } from 'react-native';
import { Badge, Body, Card, Caption, Icon, PulseDot, Row, Title, tokens, useTheme } from '@rythulink/ui';
import { useT, localiseTime } from '@rythulink/i18n';
import { orderBags, orderStateKey, type Order } from '@rythulink/api';
import { money, stateTone } from './lib';
import { knownOrderWeightKg, minutesLeft, needsShopAction, nextStepKey } from './orders';
import { orderCardA11yLabel } from './order-card-a11y';
import { lineStockStates, type LineStock } from './order-stock';

/**
 * Stock-on-hand line under one ordered item (#773). Icon + words, never
 * colour alone: short/marked-out is a warning, ok is quiet, unknown is
 * labelled not listed. Rendered only for requested orders (before Accept
 * reserves stock); display only, no action attached.
 */
export function OrderStockLine({ stock }: { stock: LineStock }) {
  const { t } = useT();
  if (stock.kind === 'short') {
    return (
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <Icon name="alert-circle-outline" size={18} color={tokens.danger} />
        <View style={{ flex: 1 }}>
          <Body bold>{t('orderStockShort', { have: stock.have ?? 0, need: stock.need })}</Body>
        </View>
      </View>
    );
  }
  if (stock.kind === 'markedOut') {
    return (
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <Icon name="alert-circle-outline" size={18} color={tokens.danger} />
        <View style={{ flex: 1 }}><Body bold>{t('orderStockMarkedOut')}</Body></View>
      </View>
    );
  }
  if (stock.kind === 'unknown') {
    return (
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <Icon name="help-circle-outline" size={18} color={tokens.muted} />
        <View style={{ flex: 1 }}><Caption>{t('orderStockUnknown')}</Caption></View>
      </View>
    );
  }
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      <Icon name="check-circle-outline" size={18} color={tokens.okInk} />
      <View style={{ flex: 1 }}><Caption>{t('orderStockOnHand', { count: stock.have ?? 0 })}</Caption></View>
    </View>
  );
}

/** One order in a list. Pure (no router/native imports) so it is unit-testable.
 *  Layout, top to bottom: who and how much; what they ordered; what the shop
 *  does next (the line owners scan for); small facts as badges. */
export function OrderCard({ order, onPress, index }: {
  order: Order; onPress?: () => void; index?: number;
}) {
  const { t, lang } = useT();
  const theme = useTheme();
  const isNew = order.state === 'requested';
  const step = nextStepKey(order);
  const actionNeeded = needsShopAction(order);
  const acceptMins = isNew ? minutesLeft(order.shopDeadline) : null;
  const urgent = acceptMins !== null && acceptMins <= 10;
  const isDelivery = order.fulfilment === 'delivery';
  const weightKg = knownOrderWeightKg(order);
  const stockStates = isNew ? lineStockStates(order) : [];
  return (
    <Card onPress={onPress} accessibilityLabel={orderCardA11yLabel(order, t, acceptMins)}
      {...(index !== undefined ? { index } : {})}
      style={isNew ? { borderColor: theme.accent, borderWidth: 2 } : undefined}>
      <Row>
        <View style={{
          width: 48, height: 48, borderRadius: 16, alignItems: 'center', justifyContent: 'center',
          backgroundColor: theme.tint,
        }}>
          <Icon name={isDelivery ? 'truck-delivery-outline' : 'storefront-outline'}
            size={26} color={theme.tintInk} />
        </View>
        <View style={{ flex: 1, minWidth: 120 }}>
          <Row>
            {isNew ? <PulseDot /> : null}
            <View style={{ flex: 1 }}><Title>{order.farmerName || t('farmer')}</Title></View>
          </Row>
          <Caption>{`${order.villageName} • ${localiseTime(lang, order.createdAt)}`}</Caption>
        </View>
        <Title>{money(order.itemTotalPaise)}</Title>
      </Row>

      {isNew ? (
        // New order (#773): one line per item with stock on hand vs
        // ordered qty, so a shortfall shows before Accept.
        <View style={{ gap: 4 }}>
          {order.items.map((item, n) => (
            <View key={`${item.productId}-${n}`} style={{ gap: 2 }}>
              <Body muted>{`${item.productName} × ${item.qty}`}</Body>
              <OrderStockLine stock={stockStates[n]!} />
            </View>
          ))}
        </View>
      ) : (
        <Body muted>{order.items.map((i) => `${i.productName} × ${i.qty}`).join(', ')}</Body>
      )}

      {step ? (
        <View style={{
          flexDirection: 'row', alignItems: 'center', gap: 10, borderRadius: 14,
          paddingHorizontal: 12, paddingVertical: 10,
          backgroundColor: actionNeeded ? theme.tint : tokens.bgWarm,
        }}>
          <Icon name={actionNeeded ? 'arrow-right-circle' : 'timer-sand'} size={22}
            color={actionNeeded ? theme.tintInk : tokens.muted} />
          <View style={{ flex: 1 }}>
            <Body bold={actionNeeded}>{t(step)}</Body>
          </View>
          {acceptMins !== null ? (
            <Badge label={acceptMins > 0 ? t('minutesLeft', { minutes: acceptMins }) : t('timeUp')}
              tone={urgent ? 'danger' : 'neutral'} icon="timer-outline" />
          ) : null}
        </View>
      ) : null}

      <Row>
        <Badge label={t(orderStateKey(order))} tone={stateTone(order.state)} icon="clock-outline" />
        <Badge label={isDelivery ? t('delivery') : t('pickup')} tone="neutral"
          icon={isDelivery ? 'truck-delivery-outline' : 'storefront-outline'} />
        <Badge label={weightKg === null
          ? t('bags', { count: orderBags(order) })
          : `${t('bags', { count: orderBags(order) })} • ${t('weightKg', { kg: weightKg })}`}
          tone="neutral" icon="package-variant-closed" />
      </Row>
    </Card>
  );
}
