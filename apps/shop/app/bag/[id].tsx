// "Show farmers this bag" (#803): photograph one batch and type what the bag
// says. The words on the bag stay the shop's own; nothing here claims a check.
import React, { useRef, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import {
  AppHeader, Body, Caption, Card, Chip, ErrorState, Notice, PhotoFrame, PrimaryButton, Row, Screen,
  SecondaryButton, SkeletonCard, TextField, Title, ToggleRow,
} from '@rythulink/ui';
import { useT, type TranslationKey } from '@rythulink/i18n';
import {
  ApiError, DEMO_MODE, demoProducts, rupees, saveBagPhoto, uploadFileWithId, type MyBagPhoto,
} from '@rythulink/api';
import { bagFormErrors, bagKey, bagSaveErrorKey, companyChoices, type BagField } from '../../src/bag-photo';
import { useShopStock } from '../../src/hooks';
import { takeBagPhoto, type PickedPhoto } from '../../src/lib';
import { cleanPriceInput, paiseFromPriceText } from '../../src/price';
import { useShop } from '../../src/store';

const COMPANIES_SHOWN = 6;
type Slot = 'front' | 'label';

export default function BagPhotoScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { t, lang } = useT();
  const router = useRouter();
  const client = useQueryClient();
  const query = useShopStock({ fresh: true });
  const demoStock = useShop((s) => s.stock);
  const products = DEMO_MODE ? demoProducts : query.data?.products ?? [];
  const product = products.find((p) => p.id === id);
  const stock = (DEMO_MODE ? demoStock : query.data?.myStock ?? []).find((s) => s.productId === id);

  const [photos, setPhotos] = useState<Partial<Record<Slot, PickedPhoto>>>({});
  const [company, setCompany] = useState('');
  const [otherCompany, setOtherCompany] = useState(false);
  const [allCompanies, setAllCompanies] = useState(false);
  const [batchNo, setBatchNo] = useState('');
  const [noBatch, setNoBatch] = useState(false);
  const [printedText, setPrintedText] = useState('');
  const [showErrors, setShowErrors] = useState(false);
  const [message, setMessage] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<Pick<MyBagPhoto, 'state' | 'unclear'> | null>(null);
  const busyRef = useRef(false);
  // Photos already on the server, by local address: after a weak-signal
  // failure only what is missing is sent again, and the server answers a
  // repeated save with the first result instead of a second photo.
  const uploaded = useRef(new Map<string, string>());

  const back = () => { if (router.canGoBack()) router.back(); else router.replace('/stock'); };
  const backButton = <PrimaryButton label={t('back')} icon="arrow-left" onPress={back} />;

  if (!product || (!stock && query.isFetching)) {
    return (
      <Screen bottom={backButton}>
        {query.isFetching ? <><SkeletonCard /><SkeletonCard /></> : (
          <ErrorState message={t(query.isError ? 'networkError' : 'productNotFound')}
            {...(query.isError ? { onRetry: () => { void query.refetch(); } } : {})} />
        )}
      </Screen>
    );
  }
  const name = lang === 'te' ? (product.nameTe || product.name) : product.name;
  if (!stock || product.availabilityOnly) {
    return (
      <Screen bottom={backButton}>
        <AppHeader title={t(bagKey('bagShow', product.unit))} subtitle={name} />
        <Notice icon="information-outline">{t(product.availabilityOnly ? 'ureaAvailabilityOnly' : 'bagStockFirst')}</Notice>
      </Screen>
    );
  }

  const errors = bagFormErrors({ company, batchNo, noBatch, printedText }, product, stock.pricePaise);
  // A price above the bag's is worth saying at once; the rest after a tap.
  const errorText = (field: BagField): string | undefined => {
    const key = errors[field];
    const tooHigh = field === 'printed' && key !== 'enterPrice';
    return key && (showErrors || tooHigh) ? t(key, { mrp: rupees(paiseFromPriceText(printedText)) }) : undefined;
  };
  const choices = companyChoices(products, product);

  const take = async (slot: Slot) => {
    setMessage(null);
    const got = await takeBagPhoto();
    if (got.kind === 'picked') setPhotos((p) => ({ ...p, [slot]: got.photo }));
    else if (got.kind !== 'cancelled') setMessage(got.kind === 'refused' ? 'bagCameraRefused' : 'bagCameraFailed');
  };

  const send = async (photo: PickedPhoto): Promise<string | null> => {
    const known = uploaded.current.get(photo.uri);
    if (known) return known;
    const up = await uploadFileWithId(photo);
    if (up) uploaded.current.set(photo.uri, up.id);
    return up?.id ?? null;
  };

  const save = async () => {
    if (busyRef.current || !photos.front) return;
    if (Object.keys(errors).length > 0) { setShowErrors(true); return; }
    busyRef.current = true;
    setBusy(true);
    setMessage(null);
    try {
      if (DEMO_MODE) { setSaved({ state: 'live', unclear: false }); return; }
      const uploadId = await send(photos.front);
      const labelUploadId = photos.label ? await send(photos.label) : null;
      if (!uploadId || (photos.label && !labelUploadId)) { setMessage('photoUploadFailed'); return; }
      const photo = await saveBagPhoto(product.id, {
        uploadId, labelUploadId, company: product.manufacturer || company.trim(),
        batchNo: noBatch ? null : batchNo.trim(), printedPricePaise: paiseFromPriceText(printedText),
      });
      setSaved(photo);
      void client.invalidateQueries({ queryKey: ['bag-photos'] });
      void client.invalidateQueries({ queryKey: ['shop-stock'] });
    } catch (e) {
      const refused = e instanceof ApiError;
      const key = bagSaveErrorKey(refused ? e.status : undefined, refused ? e.message : undefined, product.unit);
      // A photo the server refused must not be offered to it again.
      if (key === 'bagNeedNewPhoto') { uploaded.current.clear(); setPhotos({}); }
      setMessage(key);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  if (saved) {
    return (
      <Screen bottom={backButton}>
        <AppHeader title={t(bagKey('bagShow', product.unit))} subtitle={name} />
        {saved.state === 'live'
          ? <Notice tone="ok" icon="check-circle-outline">{t(bagKey('bagSaved', product.unit))}</Notice>
          : <Notice tone="info" icon="clock-outline">{t('bagHeld')}</Notice>}
        {photos.front ? <PhotoFrame uri={photos.front.uri} height={260} contain
          label={t(bagKey('bagFront', product.unit))} failedLabel={t('photoNotLoaded')} /> : null}
        {saved.unclear ? (
          <>
            <Notice icon="alert-circle-outline">{t('bagUnclear')}</Notice>
            <SecondaryButton label={t('bagRetake')} icon="camera-outline"
              onPress={() => { setSaved(null); setPhotos({}); void take('front'); }} />
          </>
        ) : null}
      </Screen>
    );
  }

  const photoCard = (slot: Slot, title: string, hint?: string) => {
    const photo = photos[slot];
    return (
      <Card>
        <Title>{title}</Title>
        {hint ? <Caption>{hint}</Caption> : null}
        {photo ? <PhotoFrame uri={photo.uri} height={260} contain label={title} failedLabel={t('photoNotLoaded')} /> : null}
        <SecondaryButton label={photo ? t('bagRetake') : title} icon="camera-outline" disabled={busy}
          onPress={() => { void take(slot); }} />
      </Card>
    );
  };

  return (
    <Screen bottom={(
      <>
        {photos.front ? <Body bold>{t('bagReadable')}</Body> : null}
        <PrimaryButton label={busy ? t('uploading') : t('bagYesShow')} icon="eye-outline"
          disabled={busy || !photos.front} onPress={() => { void save(); }} />
      </>
    )}>
      <AppHeader title={t(bagKey('bagShow', product.unit))} subtitle={name} />
      <Notice tone="info" icon="information-outline">{t('bagHint')}</Notice>
      <Notice icon="camera-outline">{t('bagCameraNote')}</Notice>
      {message ? <Notice icon="alert-circle-outline">{t(message, { mrp: printedText })}</Notice> : null}
      {photoCard('front', t(bagKey('bagFront', product.unit)))}
      {photoCard('label', t('bagLabel'), t('bagLabelHint'))}
      <Card>
        {product.manufacturer ? <Body bold>{t('bagCompanyLine', { name: product.manufacturer })}</Body> : (
          <>
            <Title>{t(bagKey('bagCompanyAsk', product.unit))}</Title>
            <Row>
              {(allCompanies ? choices : choices.slice(0, COMPANIES_SHOWN)).map((c) => (
                <Chip key={c} label={c} selected={!otherCompany && company === c}
                  onPress={() => { setOtherCompany(false); setCompany(c); }} />
              ))}
              {!allCompanies && choices.length > COMPANIES_SHOWN
                ? <Chip label={t('showMore')} icon="chevron-down" onPress={() => setAllCompanies(true)} /> : null}
              <Chip label={t('bagOtherCompany')} icon="pencil-outline" selected={otherCompany}
                onPress={() => { if (!otherCompany) setCompany(''); setOtherCompany(true); }} />
            </Row>
            {otherCompany ? <TextField label={t('bagCompanyName')} value={company} onChangeText={setCompany}
              icon="factory" maxLength={120} autoCapitalize="words" /> : null}
            {errorText('company') ? <Notice icon="alert-circle-outline">{errorText('company')}</Notice> : null}
          </>
        )}
        {noBatch ? null : (
          <TextField label={t(bagKey('bagBatchBox', product.unit))} value={batchNo} onChangeText={setBatchNo}
            icon="barcode" maxLength={60} autoCapitalize="none" error={errorText('batch')} />
        )}
        <ToggleRow label={t(bagKey('bagNoBatchTick', product.unit))} value={noBatch} onChange={setNoBatch} />
        <TextField label={t(bagKey('bagPrintedBox', product.unit))} value={printedText}
          onChangeText={(v) => setPrintedText(cleanPriceInput(v))} keyboardType="numeric"
          icon="currency-inr" error={errorText('printed')} />
      </Card>
    </Screen>
  );
}
