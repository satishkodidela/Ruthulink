import React, { useMemo, useState } from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';
import * as Location from 'expo-location';
import { Controller, useForm, type Control } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import {
  AppHeader, Body, Caption, Card, Chip, EmptyState, Notice, PrimaryButton, Row, Screen, SearchBar,
  SecondaryButton, Stepper, TextField, Title, type IconName,
} from '@rythulink/ui';
import { useT, type TranslationKey } from '@rythulink/i18n';
import {
  ApiError, DEMO_MODE, SURYAPET_MANDALS, api, isNetworkError, nearestMandal, useSession,
} from '@rythulink/api';
import { MY_SHOP, pickPhoto, uploadPhoto } from '../src/lib';
import { nextDocumentPhoto, type DocumentPhoto } from '../src/document-photo';
import { expiryDateError, formatDateInput, hourLabel, openingHoursText } from '../src/orders';
import { registerLocationPayload, type ShopLocation } from '../src/register-location';
import { MANDAL_PAGE_SIZE, mandalMatches, mandalPage } from '../src/mandalSearch';
import { claimPhoneValid } from '../src/claim-validation';
import { FreeJoinNotice } from '../src/free-join-notice';

const schema = z.object({
  shopName: z.string().trim().min(2),
  authorisationNo: z.string().trim().min(3),
  // expiryDateError rejects impossible dates JS Date would roll over
  // (2027-02-30); its return value rides as the zod message so the field
  // can show format-vs-expired correctly (#438).
  authorisationExpiry: z.string().superRefine((d, ctx) => {
    const error = expiryDateError(d);
    if (error) ctx.addIssue({ code: 'custom', message: error });
  }),
  upiId: z.string().trim().regex(/^[\w.\-]{2,}@[a-zA-Z]{2,}$/),
  // Optional like claim (#796): empty falls back to the account phone on
  // the server, but a typed number must be a real mobile — the backend
  // 422s anything else. Without this field a Google sign-in owner (no
  // session phone) registered with no number farmers could call.
  phone: z.string().refine(claimPhoneValid),
});
type Values = z.infer<typeof schema>;

const ERROR_KEY: Record<keyof Values, TranslationKey> = {
  shopName: 'requiredField',
  authorisationNo: 'requiredField',
  authorisationExpiry: 'expiryInvalid',
  upiId: 'upiInvalid',
  phone: 'invalidPhone',
};

function Field({ control, name, labelKey, placeholder, error, icon, keyboardType, format, autoCapitalize }: {
  control: Control<Values>;
  name: keyof Values;
  labelKey: TranslationKey;
  placeholder?: string;
  error?: string;
  icon?: IconName;
  keyboardType?: 'default' | 'numeric' | 'email-address' | 'phone-pad';
  format?: (v: string) => string;
  autoCapitalize?: 'none' | 'sentences' | 'words';
}) {
  const { t } = useT();
  return (
    <Controller control={control} name={name} render={({ field }) => (
      <TextField
        label={t(labelKey)} icon={icon}
        value={field.value}
        onChangeText={(v) => field.onChange(format ? format(v) : v)}
        placeholder={placeholder}
        error={error}
        keyboardType={keyboardType}
        autoCapitalize={autoCapitalize}
      />
    )} />
  );
}

export default function Register() {
  const { t } = useT();
  const router = useRouter();
  const session = useSession();
  const [photo, setPhoto] = useState<DocumentPhoto | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadFailed, setUploadFailed] = useState(false);
  const [pickFailed, setPickFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [openHour, setOpenHour] = useState(8);
  const [closeHour, setCloseHour] = useState(20);
  const [location, setLocation] = useState<ShopLocation | null>(
    DEMO_MODE ? { lat: MY_SHOP.lat, lng: MY_SHOP.lng, label: MY_SHOP.villageName || 'Suryapet', source: 'mandal' } : null,
  );
  const [locating, setLocating] = useState(false);
  const [locationError, setLocationError] = useState('');
  const [mandalQuery, setMandalQuery] = useState('');
  const { control, handleSubmit, formState } = useForm<Values>({
    resolver: zodResolver(schema),
    // Live registration starts blank — demo licence/UPI must never be
    // submitted as a real shop's details by accident.
    defaultValues: DEMO_MODE ? {
      shopName: MY_SHOP.name,
      authorisationNo: MY_SHOP.authorisationNo,
      authorisationExpiry: MY_SHOP.authorisationExpiry ?? '',
      upiId: MY_SHOP.upiId,
      phone: MY_SHOP.phone,
    } : {
      shopName: '', authorisationNo: '', authorisationExpiry: '', upiId: '',
      // Prefill the login number; Google sign-in has none, so the owner
      // can add the counter number here instead of registering phoneless.
      phone: session.phone ?? '',
    },
  });
  const err = (name: keyof Values) => {
    const issue = formState.errors[name];
    if (!issue) return undefined;
    // Expiry carries its specific key as the message (format vs expired).
    return t(issue.message === 'licenceExpired' ? 'licenceExpired' : ERROR_KEY[name]);
  };
  const [mandalLimit, setMandalLimit] = useState(MANDAL_PAGE_SIZE);
  const allMandalMatches = useMemo(
    () => mandalMatches(SURYAPET_MANDALS, mandalQuery),
    [mandalQuery],
  );
  const { visible: mandals, remaining: mandalsRemaining } =
    mandalPage(allMandalMatches, mandalLimit);

  // Without a real location a new shop was saved at 0,0 and sorted last
  // ("thousands of km away") for every farmer. Ask for it here.
  const useGps = async () => {
    setLocationError('');
    setLocating(true);
    try {
      const perm = await Location.requestForegroundPermissionsAsync();
      if (perm.status !== 'granted') { setLocationError(t('gpsDenied')); return; }
      const pos = await Promise.race([
        Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High }),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('gps-timeout')), 15_000)),
      ]).catch(async () => {
        const last = await Location.getLastKnownPositionAsync().catch(() => null);
        if (!last) throw new Error('gps-unavailable');
        return last;
      });
      const { latitude, longitude } = pos.coords;
      setLocation({ lat: latitude, lng: longitude, label: nearestMandal(latitude, longitude).name, source: 'gps' });
    } catch {
      setLocationError(t('gpsFailed'));
    } finally {
      setLocating(false);
    }
  };

  const addDocument = async () => {
    setPickFailed(false);
    const outcome = await pickPhoto();
    // Cancel stays quiet; denied permission / picker failure must say so
    // (#665) instead of looking like a dead tap. Any document already
    // uploaded stays untouched either way (#653).
    if (outcome.kind === 'failed') { setPickFailed(true); return; }
    if (outcome.kind === 'cancelled') return;
    const picked = outcome.photo;
    setUploading(true);
    const url = await uploadPhoto(picked);
    setUploading(false);
    // #653: a failed re-upload keeps the document already on the server.
    const next = nextDocumentPhoto(photo, picked.name, url);
    setPhoto(next.photo);
    setUploadFailed(next.failed);
  };

  const submit = async (values: Values) => {
    if (busy || uploading) return;
    if (!location) { setLocationError(t('shopLocationRequired')); return; }
    setBusy(true);
    setSubmitError('');
    // Never queue registration (#462, same rule as claim and #454): the
    // offline queue returned 'queued', the owner was still sent to
    // /waiting, and the server had never received the registration — from
    // there "Check approval" 404s back to /claim, and a refused replay was
    // silent. Only a real server answer moves on; a network failure stays
    // on the form with the values intact so the owner can retry.
    if (!DEMO_MODE) {
      try {
        await api('/shops/register', {
          method: 'POST',
          body: JSON.stringify({
            name: values.shopName.trim(),
            authorisation_no: values.authorisationNo.trim(),
            authorisation_expiry: values.authorisationExpiry,
            upi_id: values.upiId.trim(),
            opening_hours: openingHoursText(openHour, closeHour),
            open_hour: openHour,
            close_hour: closeHour,
            // Mandal pick = mandal centre, labelled as such (#446); GPS = exact.
            ...registerLocationPayload(location),
            phone: values.phone.trim() || undefined,
            document_url: photo?.url ?? undefined,
          }),
        });
      } catch (e) {
        setBusy(false);
        if (e instanceof ApiError && e.status === 409) { router.replace('/waiting'); return; } // already registered
        setSubmitError(isNetworkError(e) ? t('networkError') : t('errorGeneric'));
        return; // stay on the form; do not pretend registration succeeded
      }
    }
    setBusy(false);
    session.set({ name: values.shopName.trim(), role: 'shop', loggedIn: true });
    router.replace('/waiting');
  };

  return (
    <Screen bottom={(
      <PrimaryButton label={busy ? t('loading') : t('submitForApproval')} icon="send-outline"
        disabled={busy || uploading} onPress={handleSubmit(submit)} />
    )}>
      <AppHeader eyebrow={t('welcome')} title={t('shopRegisterTitle')} subtitle={t('shopHomeSub')} />
      {/* No farmer promo Banner here (#784, cf. #595): promoSub ("You
          pay the shop directly") contradicted the FreeJoinNotice below
          it on who pays whom. The notice is the single pitch. */}
      <FreeJoinNotice />
      <Field control={control} name="shopName" labelKey="shopName" icon="storefront-outline"
        autoCapitalize="words" error={err('shopName')} />
      <Field control={control} name="authorisationNo" labelKey="authorisationNo" icon="shield-check-outline"
        autoCapitalize="none" error={err('authorisationNo')} />
      <Field
        control={control}
        name="authorisationExpiry"
        labelKey="authorisationExpiry"
        placeholder="YYYY-MM-DD" icon="calendar-outline"
        keyboardType="numeric" format={formatDateInput}
        error={err('authorisationExpiry')}
      />
      <Notice tone="info" icon="camera-outline">{t('cameraReason')}</Notice>
      <SecondaryButton
        label={uploading ? t('uploading') : `${t('documentPhoto')}: ${t('uploadPhoto')}`} icon="camera-outline"
        disabled={uploading}
        onPress={() => { void addDocument(); }}
      />
      {photo?.url ? <Body muted>{`${t('documentPhoto')}: ${photo.name} ✓`}</Body> : null}
      {pickFailed ? <Notice tone="warn" icon="alert-circle-outline">{t('photoPickFailed')}</Notice> : null}
      {uploadFailed ? <Notice tone="warn" icon="alert-circle-outline">{t('uploadFailed')}</Notice> : null}
      <Field control={control} name="upiId" labelKey="upiId" placeholder="shop@okbank" icon="cellphone-check"
        autoCapitalize="none" keyboardType="email-address" error={err('upiId')} />
      <Field control={control} name="phone" labelKey="shopPhone" icon="cellphone"
        placeholder={t('phonePlaceholder')} keyboardType="phone-pad"
        format={(v) => v.replace(/[^0-9+]/g, '').slice(0, 13)} error={err('phone')} />
      <Caption>{t('shopPhoneHint')}</Caption>

      <Card index={2}>
        <Title>{t('openingHours')}</Title>
        <Row>
          <View style={{ flex: 1 }}>
            <Body bold>{t('opensAt')}</Body>
            <Caption>{hourLabel(openHour)}</Caption>
          </View>
          <Stepper value={openHour} min={0} max={Math.min(23, closeHour - 1)} onChange={setOpenHour} compact
            decreaseLabel={`${t('opensAt')}: ${t('decreaseHour')}`}
            increaseLabel={`${t('opensAt')}: ${t('increaseHour')}`}
            valueLabel={`${t('opensAt')}: ${hourLabel(openHour)}`} />
        </Row>
        <Row>
          <View style={{ flex: 1 }}>
            <Body bold>{t('closesAt')}</Body>
            <Caption>{hourLabel(closeHour)}</Caption>
          </View>
          <Stepper value={closeHour} min={openHour + 1} max={24} onChange={setCloseHour} compact
            decreaseLabel={`${t('closesAt')}: ${t('decreaseHour')}`}
            increaseLabel={`${t('closesAt')}: ${t('increaseHour')}`}
            valueLabel={`${t('closesAt')}: ${hourLabel(closeHour)}`} />
        </Row>
      </Card>

      <Card index={3}>
        <Title>{t('shopLocation')}</Title>
        <Body muted>{t('shopLocationHint')}</Body>
        {location ? (
          <Notice tone="ok" icon="map-marker-check-outline">
            {location.source === 'gps'
              ? t('shopLocationGps', { area: location.label })
              : t('shopLocationArea', { area: location.label })}
          </Notice>
        ) : null}
        <SecondaryButton label={locating ? t('locating') : t('useShopLocation')} icon="crosshairs-gps"
          disabled={locating} onPress={() => { void useGps(); }} />
        {locationError ? <Notice tone="warn" icon="map-marker-alert-outline">{locationError}</Notice> : null}
        <Caption>{t('orPickMandal')}</Caption>
        <SearchBar value={mandalQuery}
          onChangeText={(v) => { setMandalQuery(v); setMandalLimit(MANDAL_PAGE_SIZE); }}
          placeholder={t('searchMandal')} label={t('searchMandal')} />
        {allMandalMatches.length === 0 ? (
          <>
            <EmptyState title={t('noMandalMatch')} hint={t('locationSearchHint')} kind="search" />
            <SecondaryButton label={t('clearSearch')} icon="close-circle-outline"
              onPress={() => { setMandalQuery(''); setMandalLimit(MANDAL_PAGE_SIZE); }} />
          </>
        ) : (
          <Caption>{t('mandalsCount', { count: allMandalMatches.length })}</Caption>
        )}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {mandals.map((m) => (
            <Chip key={m.name} label={m.name}
              selected={location?.source === 'mandal' && location.label === m.name}
              onPress={() => { setLocationError(''); setLocation({ lat: m.lat, lng: m.lng, label: m.name, source: 'mandal' }); }} />
          ))}
        </View>
        {mandalsRemaining > 0 ? (
          <SecondaryButton
            label={`${t('showMore')} · ${t('mandalsCount', { count: mandalsRemaining })}`}
            icon="chevron-down"
            onPress={() => setMandalLimit((n) => n + MANDAL_PAGE_SIZE)} />
        ) : null}
      </Card>
      {submitError ? <Notice tone="warn" icon="alert-circle-outline">{submitError}</Notice> : null}
      <SecondaryButton label={t('claimTitle')} icon="magnify"
        onPress={() => router.replace('/claim')} />
    </Screen>
  );
}
