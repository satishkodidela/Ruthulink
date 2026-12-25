// "Show me this bag" for farmers (#803): the shop's own photo with the
// company, batch and price the shop read off it. Never worded as a check.
import React, { useState } from 'react';
import { Modal, View } from 'react-native';
import {
  Body, Caption, Notice, PhotoFrame, PrimaryButton, Screen, SecondaryButton, Title,
} from '@rythulink/ui';
import { localiseDay, useT, type Lang, type TranslationKey } from '@rythulink/i18n';
import { bagPhotoIsOld, rupees, type BagPhoto } from '@rythulink/api';

type T = (key: TranslationKey, params?: Record<string, string | number>) => string;
const forUnit = (unit: string | undefined, bag: TranslationKey, pack: TranslationKey) => (unit === 'pack' ? pack : bag);

/** The lines a farmer compares with the bag in their hands. */
export function bagPhotoLines(t: T, photo: BagPhoto, unit: string | undefined): [string, string, string] {
  return [
    t('bagCompanyLine', { name: photo.company }),
    photo.batchNo ? t('bagBatchLine', { no: photo.batchNo }) : t(forUnit(unit, 'bagNoBatchTick', 'bagNoBatchTickPack')),
    t(forUnit(unit, 'bagPrintedLine', 'bagPrintedLinePack'), { price: rupees(photo.printedPricePaise) }),
  ];
}

export function bagPhotoA11y(t: T, lang: Lang, photo: BagPhoto | null | undefined, unit: string | undefined): string {
  if (!photo) return '';
  return [...bagPhotoLines(t, photo, unit), t('bagPhotoBy', { date: localiseDay(lang, photo.takenAt) }),
    bagPhotoIsOld(photo.takenAt) ? t('bagPhotoOld') : ''].filter(Boolean).join(', ');
}

/** Small photo and its lines; a tap opens the large ones. */
export function BagPhotoSummary({ photo, unit, warnOld = true }: {
  photo: BagPhoto; unit: string | undefined;
  /** Off where the batch is settled already, e.g. on an order. */
  warnOld?: boolean;
}) {
  const { t, lang } = useT();
  const [open, setOpen] = useState(false);
  const [company, batch, printed] = bagPhotoLines(t, photo, unit);
  const by = t('bagPhotoBy', { date: localiseDay(lang, photo.takenAt) });
  const show = t(forUnit(unit, 'bagShowMe', 'bagShowMePack'));
  const old = warnOld && bagPhotoIsOld(photo.takenAt)
    ? <Notice icon="clock-alert-outline">{t('bagPhotoOld')}</Notice> : null;
  return (
    <>
      <View style={{ flexDirection: 'row', gap: 12, alignItems: 'flex-start' }}>
        <PhotoFrame uri={photo.thumbUrl} width={96} height={96} label={`${by}. ${company}`}
          failedLabel={t('retry')} onPress={() => setOpen(true)} />
        <View style={{ flex: 1, gap: 2 }}>
          <Body bold>{company}</Body>
          <Caption>{batch}</Caption>
          <Caption>{printed}</Caption>
          <Caption>{by}</Caption>
        </View>
      </View>
      {old}
      <SecondaryButton label={show} icon="image-search-outline" onPress={() => setOpen(true)} />
      {/* Mounted only when opened: the large photos cost data on a slow phone. */}
      {open ? (
        <Modal visible animationType="slide" onRequestClose={() => setOpen(false)}>
          <Screen bottom={<PrimaryButton label={t('back')} icon="arrow-left" onPress={() => setOpen(false)} />}>
            <Title>{company}</Title>
            <PhotoFrame uri={photo.frontUrl} height={440} contain label={`${by}. ${company}`} failedLabel={t('photoNotLoaded')} />
            {photo.labelUrl ? (
              <PhotoFrame uri={photo.labelUrl} height={440} contain label={t('bagLabel')} failedLabel={t('photoNotLoaded')} />
            ) : null}
            <Body>{batch}</Body>
            <Body>{printed}</Body>
            <Caption>{by}</Caption>
            {old}
            <Notice tone="info" icon="information-outline">{t(forUnit(unit, 'bagOnlyOutside', 'bagOnlyOutsidePack'))}</Notice>
          </Screen>
        </Modal>
      ) : null}
    </>
  );
}

/** The bag on a price card, or what to do when the shop has not shown it. */
export function BagPhotoOffer({ photo, unit, askCompany, hideMissing, companyUnknown }: {
  photo: BagPhoto | null | undefined; unit: string | undefined;
  /** The catalogue doesn't say who makes it, so the farmer has to ask. */
  askCompany: boolean;
  hideMissing?: boolean;
  /** The company rule stops this order until the shop shows its bag (#814). */
  companyUnknown?: boolean;
}) {
  const { t } = useT();
  if (photo) return <BagPhotoSummary photo={photo} unit={unit} />;
  if (companyUnknown) return <Notice icon="help-circle-outline">{t('companyUnknownFarmer')}</Notice>;
  if (hideMissing) return null;
  return (
    <Caption>
      {askCompany ? t(forUnit(unit, 'bagNoPhotoAsk', 'bagNoPhotoAskPack')) : t(forUnit(unit, 'bagNoPhoto', 'bagNoPhotoPack'))}
    </Caption>
  );
}
