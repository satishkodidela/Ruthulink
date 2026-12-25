// First-stock checklist on shop Home (#759, slice of #728). A shop that
// has listed nothing at quantity > 0 looks live but farmers cannot order
// anything from it, and Home never said orders need live stock. The card
// names the two steps — price + quantity, then stay open — and sends the
// owner to the Stock screen. It disappears on its own once any product
// is listed with quantity above zero.
import React from 'react';
import { View } from 'react-native';
import { Body, Card, Icon, PrimaryButton, useTheme, type IconName } from '@rythulink/ui';
import { useT } from '@rythulink/i18n';

/**
 * Show the checklist only when stock is known to have no quantity > 0.
 * Live: the my-stock fetch must have settled successfully — while it is
 * loading, after it failed, or before it ever ran, stock is unknown and
 * unknown is not zero, so Home shows nothing new. Demo: the seeded stock
 * is the truth, no fetch involved.
 */
export function shouldShowFirstStockChecklist(input: {
  demo: boolean;
  isSuccess: boolean;
  isError: boolean;
  stock: readonly { qty: number }[];
}): boolean {
  if (!input.demo && (!input.isSuccess || input.isError)) return false;
  return !input.stock.some((s) => s.qty > 0);
}

function Step({ icon, text }: { icon: IconName; text: string }) {
  const theme = useTheme();
  return (
    <View style={{ flexDirection: 'row', gap: 10, alignItems: 'flex-start' }}>
      <Icon name={icon} size={24} color={theme.accent} />
      <View style={{ flex: 1 }}>
        <Body>{text}</Body>
      </View>
    </View>
  );
}

export function FirstStockChecklist({ index, onAddStock }: {
  index?: number;
  onAddStock: () => void;
}) {
  const { t } = useT();
  const theme = useTheme();
  return (
    <Card index={index}>
      <View style={{ flexDirection: 'row', gap: 12, alignItems: 'flex-start' }}>
        <Icon name="format-list-checks" size={26} color={theme.accent} />
        <View style={{ flex: 1, gap: 4 }}>
          <Body bold>{t('firstStockTitle')}</Body>
          <Body muted>{t('firstStockBody')}</Body>
        </View>
      </View>
      <View style={{ gap: 10, marginTop: 12 }}>
        <Step icon="package-variant-closed" text={t('firstStockStepStock')} />
        <Step icon="storefront-outline" text={t('firstStockStepOpen')} />
      </View>
      <View style={{ marginTop: 12 }}>
        <PrimaryButton label={t('firstStockAction')} icon="package-variant-closed"
          onPress={onAddStock} />
      </View>
    </Card>
  );
}
