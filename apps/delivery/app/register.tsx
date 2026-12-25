import React, { useMemo, useState } from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';
import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import {
  AppHeader, Body, Chip, EmptyState, Notice, PrimaryButton, Screen, SecondaryButton,
  SectionTitle, TextField, Banner, Caption,
} from '@rythulink/ui';
import { useQuery } from '@tanstack/react-query';
import { useT } from '@rythulink/i18n';
import {
  DEMO_MODE, demoVillages, fetchVillages, isUpiId, isValidIndianPhone, normaliseIndianPhone, useSession, vehicleFits,
} from '@rythulink/api';
import type { TranslationKey } from '@rythulink/i18n';
import {
  capacityWithinCap, isFutureDate, MY_DRIVER, nextLicencePhoto, pickAndUploadPhoto,
  syncActionDetailed, TWO_WHEELER, TWO_WHEELER_MAX_KG, VEHICLE_CAPACITY_CAPS_KG, VEHICLE_TYPES,
  type PhotoSource, type VehicleType,
} from '../src/lib';
import { VILLAGE_PAGE_SIZE, villageMatches, villagePage } from '../src/villageSearch';

const VEHICLE_LABEL_KEYS: Record<VehicleType, TranslationKey> = {
  'Tractor trolley': 'vehicleTractor',
  'Mini truck': 'vehicleMiniTruck',
  'Auto rickshaw': 'vehicleAuto',
  'Pickup van': 'vehiclePickup',
  'Two-wheeler': 'vehicleTwoWheeler',
};

const schema = z.object({
  name: z.string().min(2),
  capacityKg: z.string().refine((v) => vehicleFits(Number(v) || 0, 1)),
  // Admin checks these before approval; the server enforces the same.
  vehicleNumber: z.string().refine((v) => v.replace(/\s/g, '').length >= 6),
  licenceNumber: z.string().refine((v) => v.replace(/\s/g, '').length >= 6),
  licenceExpiry: z.string().refine((v) => isFutureDate(v)),
});
type Values = z.infer<typeof schema>;

export default function Register() {
  const { t } = useT();
  const router = useRouter();
  const session = useSession();
  // #775: no preselected vehicle in live mode — a defaulted tractor
  // silently misdeclares bike/auto drivers. Demo keeps its driver's.
  const [vehicleType, setVehicleType] = useState<VehicleType | null>(
    DEMO_MODE ? (MY_DRIVER.vehicleType as VehicleType) : null);
  const [photo, setPhoto] = useState<string | null>(null);
  const [photoState, setPhotoState] = useState<'' | 'uploading' | 'failed' | 'pickFailed'>('');
  const [villageId, setVillageId] = useState<string>(DEMO_MODE ? MY_DRIVER.villageId : '');
  const [villageSearch, setVillageSearch] = useState('');
  const villagesQuery = useQuery({
    queryKey: ['villages'],
    enabled: !DEMO_MODE,
    queryFn: fetchVillages,
    staleTime: 60 * 60_000,
  });
  const villages = DEMO_MODE ? demoVillages : (villagesQuery.data ?? []);
  const [villageLimit, setVillageLimit] = useState(VILLAGE_PAGE_SIZE);
  const allMatches = useMemo(
    () => villageMatches(villages, villageSearch),
    [villages, villageSearch],
  );
  const { visible: matches, remaining: villagesRemaining } = villagePage(allMatches, villageLimit);
  const villagesLoading = !DEMO_MODE && villagesQuery.isLoading;
  const villagesFailed = !DEMO_MODE && villagesQuery.isError;
  const village = villages.find((v) => v.id === villageId);
  // A Google-only account has no mobile on file; farmers need one to call
  // the driver, so ask for a contact number (not a login) (#267).
  const needsContactPhone = !DEMO_MODE && !session.phone;
  const [contactPhone, setContactPhone] = useState('');
  // Farmers send the delivery fee here before the driver starts.
  const [upiId, setUpiId] = useState(DEMO_MODE ? 'ravi@okbank' : '');
  const [extraError, setExtraError] = useState('');
  const [busy, setBusy] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const { control, handleSubmit, formState } = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: DEMO_MODE
      ? { name: MY_DRIVER.name, capacityKg: String(MY_DRIVER.capacityKg),
        vehicleNumber: 'TS 29 AB 1234', licenceNumber: 'TS2920200001234', licenceExpiry: '2030-03-31' }
      : { name: session.name || '', capacityKg: '', vehicleNumber: '', licenceNumber: '', licenceExpiry: '' },
  });

  const submit = async (values: Values) => {
    // #703: never submit while the licence photo is still uploading — the
    // first upload would fail as "photo required", a replacement would
    // silently send the old photo admin then checks.
    if (busy || photoState === 'uploading') return;
    setExtraError('');
    if (!villageId) { setExtraError(t('homeVillage')); return; }
    if (!vehicleType) { setExtraError(t('vehicleTypeRequired')); return; }
    if (!capacityWithinCap(vehicleType, Number(values.capacityKg))) {
      setExtraError(vehicleType === TWO_WHEELER
        ? t('vehicleTwoWheelerHint')
        : t('vehicleCapacityTooHigh', { kg: VEHICLE_CAPACITY_CAPS_KG[vehicleType] }));
      return;
    }
    if (!photo) { setExtraError(t('licencePhotoRequired')); return; }
    if (needsContactPhone && !isValidIndianPhone(contactPhone)) { setExtraError(t('invalidPhone')); return; }
    if (!isUpiId(upiId)) { setExtraError(t('driverUpiInvalid')); return; }
    setBusy(true);
    setSubmitError('');
    // Not queued: approval needs the details to reach the server now.
    const outcome = await syncActionDetailed('/drivers/register', 'POST', {
      name: values.name.trim(),
      vehicle_type: vehicleType,
      capacity_kg: Number(values.capacityKg),
      licence_photo_url: photo,
      village_id: villageId,
      vehicle_number: values.vehicleNumber.trim(),
      licence_number: values.licenceNumber.trim(),
      licence_expiry: values.licenceExpiry.trim(),
      upi_id: upiId.trim(),
      ...(needsContactPhone ? { phone: normaliseIndianPhone(contactPhone) } : {}),
    }, { queue: false });
    setBusy(false);
    if (outcome.result === 'error') {
      // errorKey maps the server's specific reasons to translated text.
      setSubmitError(t(outcome.errorKey ?? 'errorGeneric'));
      return;
    }
    session.set({ name: values.name.trim(), role: 'driver', loggedIn: true });
    router.replace('/waiting');
  };

  // #765: the licence photo may already be on the phone (a scan/photo from
  // earlier) — offer camera and gallery as two clear choices instead of
  // camera-only with gallery reached only on camera error. Cancelling
  // either keeps the uploaded photo; permission denied for the chosen
  // source shows the photoPickFailed notice, never silence.
  const pickLicencePhoto = (source: PhotoSource) => {
    setPhotoState('uploading');
    void pickAndUploadPhoto(source).then((result) => {
      // #573: a failed replacement keeps the photo already uploaded.
      const next = nextLicencePhoto(photo, result);
      setPhoto(next.photo);
      setPhotoState(next.state);
    });
  };

  return (
    <Screen bottom={<PrimaryButton label={busy ? t('loading') : photoState === 'uploading' ? t('photoUploading') : t('submitForApproval')} icon="send-outline" disabled={busy || photoState === 'uploading'} onPress={handleSubmit(submit)} />}>
      <AppHeader eyebrow={t('welcome')} title={t('driverRegisterTitle')} subtitle={t('deliveryHomeSub')} />
      {/* Driver pitch, not farmer promo copy (#792, cf. #784). */}
      <Banner index={1} icon="truck-delivery-outline" title={t('driverPromoTitle')} subtitle={t('deliveryHomeSub')} />
      <Controller control={control} name="name" render={({ field }) => (
        <TextField
          label={t('yourName')} icon="account-outline"
          value={field.value}
          onChangeText={field.onChange}
          placeholder={t('namePlaceholder')}
          error={formState.errors.name ? t('requiredField') : undefined}
        />
      )} />
      {needsContactPhone ? (
        <TextField label={t('driverContactPhoneLabel')} icon="cellphone" value={contactPhone}
          onChangeText={(v) => setContactPhone(v.replace(/[^0-9+]/g, '').slice(0, 13))}
          placeholder={t('phonePlaceholder')} keyboardType="phone-pad" maxLength={13}
          testID="contact-phone" />
      ) : null}
      <TextField label={t('driverUpiLabel')} icon="cash-fast" value={upiId}
        onChangeText={(v) => setUpiId(v.replace(/\s/g, ''))} autoCapitalize="none"
        placeholder={t('driverUpiPlaceholder')} testID="upi-id" />
      <Caption>{t('driverUpiHint')}</Caption>
      <SectionTitle>{t('vehicleType')}</SectionTitle>
      <View style={{ gap: 10 }}>
        {VEHICLE_TYPES.map((vehicle) => (
          <Chip
            key={vehicle}
            label={t(VEHICLE_LABEL_KEYS[vehicle])} icon="truck-outline"
            selected={vehicleType === vehicle}
            onPress={() => setVehicleType(vehicle)}
          />
        ))}
      </View>
      {!vehicleType ? <Caption>{t('vehicleTypeRequired')}</Caption> : null}
      {vehicleType === TWO_WHEELER ? <Notice tone="info" icon="motorbike">{t('vehicleTwoWheelerHint')}</Notice> : null}
      {vehicleType && vehicleType !== TWO_WHEELER ? (
        <Notice tone="info" icon="weight-kilogram">
          {t('vehicleCapacityHint', { kg: VEHICLE_CAPACITY_CAPS_KG[vehicleType] })}
        </Notice>
      ) : null}
      <Controller control={control} name="capacityKg" render={({ field }) => (
        <TextField
          label={t('capacityKg')} icon="weight-kilogram"
          value={field.value}
          onChangeText={field.onChange}
          keyboardType="numeric"
          error={formState.errors.capacityKg ? t('requiredField') : undefined}
        />
      )} />
      <Controller control={control} name="vehicleNumber" render={({ field }) => (
        <TextField
          label={t('vehicleNumber')} icon="card-text-outline"
          value={field.value}
          onChangeText={field.onChange}
          placeholder={t('vehicleNumberPlaceholder')}
          error={formState.errors.vehicleNumber ? t('requiredField') : undefined}
        />
      )} />
      <Controller control={control} name="licenceNumber" render={({ field }) => (
        <TextField
          label={t('licenceNumber')} icon="card-account-details-outline"
          value={field.value}
          onChangeText={field.onChange}
          error={formState.errors.licenceNumber ? t('requiredField') : undefined}
        />
      )} />
      <Controller control={control} name="licenceExpiry" render={({ field }) => (
        <TextField
          label={t('licenceExpiry')} icon="calendar-outline"
          value={field.value}
          onChangeText={field.onChange}
          placeholder="2028-03-31"
          error={formState.errors.licenceExpiry ? t('invalidDate') : undefined}
        />
      )} />
      <SectionTitle>{t('homeVillage')}</SectionTitle>
      {village ? <Body bold>{`${village.name} · ${village.mandal}`}</Body> : null}
      <TextField label={t('searchVillage')} icon="magnify" value={villageSearch}
        onChangeText={(v) => { setVillageSearch(v); setVillageLimit(VILLAGE_PAGE_SIZE); }} />
      {villagesLoading ? <Caption>{t('loading')}</Caption> : null}
      {villagesFailed ? (
        <>
          <Notice tone="warn" icon="alert-circle-outline">{t('errorGeneric')}</Notice>
          {/* #693: while the refetch runs the button reads loading and
              is disabled, instead of looking tappable and dead. */}
          <SecondaryButton label={villagesQuery.isFetching ? t('loading') : t('retry')} icon="refresh"
            disabled={villagesQuery.isFetching}
            onPress={() => { void villagesQuery.refetch(); }} />
        </>
      ) : null}
      {!villagesLoading && !villagesFailed && allMatches.length === 0 ? (
        <>
          <EmptyState title={t('noVillageMatch')} hint={t('locationSearchHint')} kind="search" />
          <SecondaryButton label={t('clearSearch')} icon="close-circle-outline"
            onPress={() => { setVillageSearch(''); setVillageLimit(VILLAGE_PAGE_SIZE); }} />
        </>
      ) : null}
      {!villagesLoading && !villagesFailed && allMatches.length > 0 ? (
        <Caption>{t('villagesCount', { count: allMatches.length })}</Caption>
      ) : null}
      <View style={{ gap: 10 }}>
        {matches.map((v) => (
          <Chip key={v.id} label={`${v.name} · ${v.mandal}`} icon="home-map-marker"
            selected={v.id === villageId} onPress={() => setVillageId(v.id)} />
        ))}
      </View>
      {villagesRemaining > 0 ? (
        <SecondaryButton
          label={`${t('showMore')} · ${t('villagesCount', { count: villagesRemaining })}`}
          icon="chevron-down"
          onPress={() => setVillageLimit((n) => n + VILLAGE_PAGE_SIZE)} />
      ) : null}
      <Notice tone="info" icon="camera-outline">{t('cameraReason')}</Notice>
      <SectionTitle>{t('licencePhoto')}</SectionTitle>
      <SecondaryButton
        label={t('takePhoto')} icon="camera-outline"
        disabled={photoState === 'uploading'}
        onPress={() => pickLicencePhoto('camera')}
      />
      <SecondaryButton
        label={t('chooseFromGallery')} icon="image-outline"
        disabled={photoState === 'uploading'}
        onPress={() => pickLicencePhoto('gallery')}
      />
      {photoState === 'uploading' ? <Caption>{t('photoUploading')}</Caption> : null}
      {photoState === 'failed' ? <Caption>{t('photoUploadFailed')}</Caption> : null}
      {photoState === 'pickFailed' ? <Caption>{t('photoPickFailed')}</Caption> : null}
      {photo ? <Body muted>{`${t('licencePhoto')}: ${t('photoUploaded')}`}</Body> : null}
      {extraError ? <Notice tone="warn" icon="alert-circle-outline">{extraError}</Notice> : null}
      {submitError ? <Notice tone="warn" icon="alert-circle-outline">{submitError}</Notice> : null}
    </Screen>
  );
}
