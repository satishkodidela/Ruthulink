// The bag photo inside a Stock row (#803): what farmers see now, or the way
// to show them a bag. Only for products the shop has saved.
import React from 'react';
import { View } from 'react-native';
import { Body, Notice, PhotoFrame, SecondaryButton } from '@rythulink/ui';
import { bagHideReasonText, localiseDay, useT } from '@rythulink/i18n';
import type { MyBagPhoto, Product } from '@rythulink/api';
import { bagKey, bagPhotoLine } from './bag-photo';

export function BagPhotoRow({ product, listed, photo, companyUnknown, onOpen }: {
  product: Product; listed: boolean; photo?: MyBagPhoto; onOpen: () => void;
  /** The company rule stops orders for this one (#814). */
  companyUnknown?: boolean;
}) {
  const { t, lang } = useT();
  if (!listed) return null;
  const line = photo ? bagPhotoLine(photo) : null;
  const text = line ? t(line.key, { date: localiseDay(lang, photo!.takenAt), reason: bagHideReasonText(lang, photo!.hideReason) }) : '';
  return (
    <>
      {photo && line ? (
        <>
          <View style={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}>
            <PhotoFrame uri={photo.thumbUrl} width={84} height={84}
              label={t('bagCompanyLine', { name: photo.company })} failedLabel={t('retry')} />
            <View style={{ flex: 1 }}>
              <Body bold>{photo.company}</Body>
              {line.tone === 'ok' ? <Body muted>{text}</Body> : null}
            </View>
          </View>
          {line.tone === 'ok' ? null
            : <Notice tone={line.tone} icon={line.key === 'bagHidden' ? 'eye-off-outline' : 'clock-outline'}>{text}</Notice>}
        </>
      ) : null}
      {companyUnknown ? <Notice icon="alert-circle-outline">{t('companyUnknownShop')}</Notice> : null}
      <SecondaryButton icon="camera-outline" onPress={onOpen}
        label={photo ? t('bagTakeNew') : t(bagKey('bagShow', product.unit))} />
    </>
  );
}
