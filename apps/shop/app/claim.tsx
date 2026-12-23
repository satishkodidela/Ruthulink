import React, { useEffect, useMemo, useState } from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';
import * as Location from 'expo-location';
import {
  AppHeader, Badge, Body, Caption, Card, Notice, PrimaryButton, Row, Screen,
  SecondaryButton, SearchBar, Stepper, TextField, Title,
} from '@rythulink/ui';
import { useT } from '@rythulink/i18n';
import {
  ApiError, DEMO_MODE, claimShop, fetchDirectoryShops, isNetworkError,
  useSession, type Shop,
} from '@rythulink/api';
import { pickPhoto, uploadPhoto, uploadWarningKey, type UploadVerification } from '../src/lib';
import { nextDocumentPhoto, type DocumentPhoto } from '../src/document-photo';
import { ClaimSteps } from '../src/claim-steps';
import { ClaimPin } from '../src/claim-pin';
import { claimHours, expiryDateState, formatDateInput, hourLabel, UPI_PATTERN } from '../src/orders';
import { claimFieldErrors } from '../src/claim-form';
import { CLAIM_PAGE_SIZE, claimMatches, claimPage } from '../src/claimSearch';
import { claimPhoneValid, claimSubmitErrorKey } from '../src/claim-validation';

/**
 * Claim flow: the 272 Suryapet shops are already listed, so onboarding is
 * search -> "This is my shop" -> licence/UPI/GPS -> admin approval.
 * Registering a brand-new shop stays available as the secondary path.
 */
export default function Claim() {
  const { t } = useT();
  const router = useRouter();
  const session = useSession();
  const [shops, setShops] = useState<Shop[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(CLAIM_PAGE_SIZE);
  const [selected, setSelected] = useState<Shop | null>(null);

  const [authorisationNo, setAuthorisationNo] = useState('');
  const [authorisationExpiry, setAuthorisationExpiry] = useState('');
  const [upiId, setUpiId] = useState('');
  const [phone, setPhone] = useState(session.phone ?? '');
  // Steppers, not free text (#434): the numeric hours drive the backend
  // accept deadline, the text is only what farmers read. Same as Register.
  const [openHour, setOpenHour] = useState(8);
  const [closeHour, setCloseHour] = useState(20);
  // Real upload: the server needs a file URL, not just the file name.
  const [photo, setPhoto] = useState<DocumentPhoto | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadFailed, setUploadFailed] = useState(false);
  // #656 image check for the document on file; advisory, never blocks submit.
  const [verification, setVerification] = useState<UploadVerification | null>(null);
  const addDocument = async () => {
    const picked = await pickPhoto();
    if (!picked) return;
    setUploading(true);
    const { url, verification: check } = await uploadPhoto(picked, 'shop_licence');
    setUploading(false);
    // #653: a failed re-upload keeps the document already on the server
    // (and its image-check warning, which describes that document).
    const next = nextDocumentPhoto(photo, picked.name, url);
    setPhoto(next.photo);
    setUploadFailed(next.failed);
    if (url) setVerification(check);
  };
  const [pin, setPin] = useState<{ lat: number; lng: number } | null>(null);
  const [locating, setLocating] = useState(false);
  const [gpsError, setGpsError] = useState('');
  const [busy, setBusy] = useState(false);
  const [submitError, setSubmitError] = useState('');

  const load = () => {
    setLoadError('');
    setShops(null);
    fetchDirectoryShops()
      .then(setShops)
      .catch((e) => setLoadError(isNetworkError(e) ? t('networkError') : t('errorGeneric')));
  };
  useEffect(() => { if (!DEMO_MODE) load(); }, []);

  const matches = useMemo(() => claimMatches(shops ?? [], query), [shops, query]);
  const { visible: results, remaining } = claimPage(matches, limit);

  const useGps = async () => {
    if (locating) return;
    setGpsError('');
    setLocating(true);
    try {
      const perm = await Location.requestForegroundPermissionsAsync();
      if (perm.status !== 'granted') { setGpsError(t('gpsDenied')); return; }
      const pos = await Promise.race([
        Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('gps-timeout')), 15_000)),
      ]).catch(async () => {
        const last = await Location.getLastKnownPositionAsync().catch(() => null);
        if (!last) throw new Error('gps-unavailable');
        return last;
      });
      setPin({ lat: pos.coords.latitude, lng: pos.coords.longitude });
    } catch {
      setGpsError(t('gpsFailed'));
    } finally {
      setLocating(false);
    }
  };

  // Half-typed is not expired (#414): only a real past date earns the
  // renew message; an impossible date gets the format message.
  const expiryState = expiryDateState(authorisationExpiry);
  const expiryValid = expiryState === 'ok';
  const phoneValid = claimPhoneValid(phone);
  const formValid = authorisationNo.trim().length >= 3 && expiryValid && phoneValid
    && UPI_PATTERN.test(upiId.trim());
  // A disabled submit button gives no reason (#553): name the field that
  // is wrong, like Register/Profile do. Empty fields stay quiet.
  const fieldErrors = claimFieldErrors(authorisationNo, upiId);

  const submit = async () => {
    if (!selected || busy || !formValid) return;
    setBusy(true);
    setSubmitError('');
    try {
      const shop = await claimShop(selected.id, {
        authorisationNo, authorisationExpiry, upiId,
        ...claimHours(openHour, closeHour),
        phone: phone.trim() || undefined,
        documentUrl: photo?.url ?? undefined,
        lat: pin?.lat, lng: pin?.lng,
      });
      session.set({ name: shop.name, role: 'shop', loggedIn: true });
      router.replace('/waiting');
    } catch (e) {
      if (e instanceof ApiError) setSubmitError(t(claimSubmitErrorKey(e.status, e.message)));
      else setSubmitError(isNetworkError(e) ? t('networkError') : t('errorGeneric'));
    } finally {
      setBusy(false);
    }
  };

  if (DEMO_MODE) {
    return (
      <Screen bottom={<PrimaryButton label={t('shopRegisterTitle')} icon="storefront-outline" onPress={() => router.replace('/register')} />}>
        <AppHeader eyebrow={t('welcome')} title={t('claimTitle')} subtitle={t('claimSub')} />
        <Notice tone="ok" icon="flask-outline">{t('demoMode')}</Notice>
        <ClaimSteps />
      </Screen>
    );
  }

  if (!selected) {
    return (
      <Screen>
        <AppHeader eyebrow={t('welcome')} title={t('claimTitle')} subtitle={t('claimSub')} />
        <SearchBar value={query}
          onChangeText={(v) => { setQuery(v); setLimit(CLAIM_PAGE_SIZE); }}
          placeholder={t('claimSearchPlaceholder')} label={t('claimSearchPlaceholder')} />
        {shops !== null && matches.length > 0 ? (
          <Caption>{t('shopsCount', { count: matches.length })}</Caption>
        ) : null}
        {shops === null && !loadError ? <Body muted>{t('loadingShops')}</Body> : null}
        {loadError ? (
          <>
            <Notice tone="warn" icon="alert-circle-outline">{loadError}</Notice>
            <SecondaryButton label={t('retry')} icon="refresh" onPress={load} />
          </>
        ) : null}
        {shops !== null && results.length === 0 ? (
          <Notice tone="info" icon="storefront-outline">{t('claimNoResults')}</Notice>
        ) : null}
        {results.map((shop) => (
          <Card key={shop.id} onPress={shop.claimed ? undefined : () => setSelected(shop)}>
            <Title>{shop.name}</Title>
            <Body muted>{[shop.address, shop.mandal].filter(Boolean).join(' · ')}</Body>
            {shop.claimed
              ? <Badge label={t('alreadyClaimed')} tone="neutral" icon="check-circle-outline" />
              : <Badge label={t('thisIsMyShop')} tone="ok" icon="storefront-outline" />}
          </Card>
        ))}
        {remaining > 0 ? (
          <SecondaryButton
            label={`${t('showMore')} · ${t('shopsCount', { count: remaining })}`}
            icon="chevron-down"
            onPress={() => setLimit((n) => n + CLAIM_PAGE_SIZE)} />
        ) : null}
        <SecondaryButton label={t('shopNotListed')} icon="plus-circle-outline"
          onPress={() => router.replace('/register')} />
      </Screen>
    );
  }

  return (
    <Screen bottom={
      <PrimaryButton label={busy ? t('loading') : t('claimSubmit')} icon="send-outline"
        disabled={busy || uploading || !formValid} onPress={submit} />
    }>
      <AppHeader eyebrow={t('welcome')} title={t('claimFormTitle')} subtitle={selected.name} />
      <Body muted>{[selected.address, selected.mandal].filter(Boolean).join(' · ')}</Body>
      <TextField label={t('authorisationNo')} icon="shield-check-outline"
        value={authorisationNo} onChangeText={setAuthorisationNo}
        error={fieldErrors.authorisationNo ? t(fieldErrors.authorisationNo) : undefined} />
      <TextField label={t('authorisationExpiry')} icon="calendar-outline"
        value={authorisationExpiry}
        onChangeText={(v) => setAuthorisationExpiry(formatDateInput(v))}
        placeholder="YYYY-MM-DD" keyboardType="numeric" maxLength={10}
        error={expiryState === 'expired' ? t('licenceExpired')
          : expiryState === 'invalid' ? t('expiryInvalid') : undefined} />
      <Notice tone="info" icon="camera-outline">{t('cameraReason')}</Notice>
      <SecondaryButton
        label={uploading ? t('uploading') : `${t('documentPhoto')}: ${t('uploadPhoto')}`}
        icon="camera-outline" disabled={uploading}
        onPress={() => { void addDocument(); }} />
      {photo?.url ? <Body muted>{`${t('documentPhoto')}: ${photo.name} ✓`}</Body> : null}
      {uploadFailed ? <Notice tone="warn" icon="alert-circle-outline">{t('uploadFailed')}</Notice> : null}
      {uploadWarningKey(verification) ? (
        <Notice tone="warn" icon="alert-circle-outline">{t(uploadWarningKey(verification)!)}</Notice>
      ) : null}
      <TextField label={t('upiId')} icon="cellphone-check" value={upiId}
        onChangeText={setUpiId} placeholder="shop@okbank" autoCapitalize="none"
        keyboardType="email-address"
        error={fieldErrors.upiId ? t(fieldErrors.upiId) : undefined} />
      <TextField label={t('shopPhone')} icon="cellphone" value={phone}
        onChangeText={(v) => setPhone(v.replace(/[^0-9+]/g, '').slice(0, 13))}
        placeholder={t('phonePlaceholder')} keyboardType="phone-pad" maxLength={13}
        error={!phoneValid ? t('invalidPhone') : undefined} />
      <Body bold>{t('openingHours')}</Body>
      <Row>
        <View style={{ flex: 1 }}>
          <Body>{t('opensAt')}</Body>
          <Caption>{hourLabel(openHour)}</Caption>
        </View>
        <Stepper value={openHour} min={0} max={Math.min(23, closeHour - 1)}
          onChange={setOpenHour} compact
          decreaseLabel={`${t('opensAt')}: ${t('decreaseHour')}`}
          increaseLabel={`${t('opensAt')}: ${t('increaseHour')}`}
          valueLabel={`${t('opensAt')}: ${hourLabel(openHour)}`} />
      </Row>
      <Row>
        <View style={{ flex: 1 }}>
          <Body>{t('closesAt')}</Body>
          <Caption>{hourLabel(closeHour)}</Caption>
        </View>
        <Stepper value={closeHour} min={openHour + 1} max={24}
          onChange={setCloseHour} compact
          decreaseLabel={`${t('closesAt')}: ${t('decreaseHour')}`}
          increaseLabel={`${t('closesAt')}: ${t('increaseHour')}`}
          valueLabel={`${t('closesAt')}: ${hourLabel(closeHour)}`} />
      </Row>
      <Notice tone="info" icon="map-marker-outline">{`${t('gpsPinTitle')}: ${t('gpsPinReason')} ${t('gpsOptional')}`}</Notice>
      {/* A wrong pin stays fixable (#559): re-pin replaces it on success,
          a failed re-pin keeps the previous pin and shows gpsError. */}
      <ClaimPin pinned={pin !== null} locating={locating}
        onPin={() => { void useGps(); }} />
      {gpsError ? <Notice tone="warn" icon="alert-circle-outline">{gpsError}</Notice> : null}
      {submitError ? <Notice tone="warn" icon="alert-circle-outline">{submitError}</Notice> : null}
      <SecondaryButton label={t('claimTitle')} icon="magnify"
        onPress={() => { setSelected(null); setSubmitError(''); }} />
    </Screen>
  );
}
