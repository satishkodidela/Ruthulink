import React, { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import {
  Body, Caption, Card, ErrorState, Notice, PrimaryButton, Row, SecondaryButton, SkeletonCard,
  Stepper, TextField, Title, ToggleRow,
} from '@rythulink/ui';
import { useT } from '@rythulink/i18n';
import { DEMO_MODE, useSession } from '@rythulink/api';
import { syncAction, syncActionDetailed } from '../src/lib';
import { ProfileScreen } from '../src/common-screens';
import { MY_SHOP } from '../src/lib';
import { useShop } from '../src/store';
import { useLiveShopProfile } from '../src/hooks';
import { licenceExpiryLabel, profileDetailsState, showStaleProfileNotice } from '../src/profile-details';
import {
  daysUntil, hourLabel, openSyncOutcome, openingHoursText, parseOpeningHours, syncErrorKey, UPI_PATTERN,
} from '../src/orders';
import { shopPhoneDraft } from '../src/profile-phone';
import { shopUpiDraft } from '../src/profile-upi';
import { profileDraftChangedDuringSave, type ProfileDraft } from '../src/profile-save';

export default function Profile() {
  const { t, lang } = useT();
  const isOpen = useShop((s) => s.isOpen);
  const setOpen = useShop((s) => s.setOpen);
  const shopName = useShop((s) => s.shopName);
  const setOrders = useShop((s) => s.setOrders);
  const profile = useShop((s) => s.profile);
  const setProfile = useShop((s) => s.setProfile);
  const sessionName = useSession((s) => s.name);
  const [openNotice, setOpenNotice] = useState<{ text: string; tone: 'warn' | 'info' } | null>(null);
  const openSyncingRef = useRef(false);
  // #689: mirror the guard in state so the switch reads disabled while
  // syncing instead of silently swallowing the next tap.
  const [openSyncing, setOpenSyncing] = useState(false);
  const profileQuery = useLiveShopProfile();

  const shop = profile ?? (DEMO_MODE ? MY_SHOP : null);
  // #406: never let the details card vanish silently in live mode — show
  // loading/error (with retry) until a profile exists; a cached profile
  // keeps the card through background refetch errors.
  const detailsState = profileDetailsState({
    demoMode: DEMO_MODE,
    hasShop: !!shop,
    isLoading: profileQuery.isLoading,
    isError: profileQuery.isError,
  });
  const [upi, setUpi] = useState(shop?.upiId ?? '');
  const [upiConfirm, setUpiConfirm] = useState('');
  const [phone, setPhone] = useState(shop?.phone ?? '');
  const [openHour, setOpenHour] = useState(() => parseOpeningHours(shop?.openingHours)[0]);
  const [closeHour, setCloseHour] = useState(() => parseOpeningHours(shop?.openingHours)[1]);
  const [saving, setSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState<{ text: string; tone: 'ok' | 'warn' | 'info' } | null>(null);

  // When the server profile arrives (or changes), refresh the form unless the owner is editing.
  const [touched, setTouched] = useState(false);
  useEffect(() => {
    if (!shop || touched) return;
    setUpi(shop.upiId);
    setPhone(shop.phone ?? '');
    const [o, c] = parseOpeningHours(shop.openingHours);
    setOpenHour(o); setCloseHour(c);
  }, [shop?.upiId, shop?.phone, shop?.openingHours, touched]);

  // Latest draft, readable from the async save completion (#565): fields
  // stay editable while saving, so completion compares against this.
  const draftRef = useRef<ProfileDraft>({ phone, upi, openHour, closeHour });
  draftRef.current = { phone, upi, openHour, closeHour };

  const hoursText = openingHoursText(openHour, closeHour);
  const phoneDraft = shopPhoneDraft(shop?.phone, phone);
  const dirty = !!shop && (upi.trim() !== shop.upiId || hoursText !== shop.openingHours
    || phoneDraft.dirty);
  const upiBad = upi.trim().length > 0 && !UPI_PATTERN.test(upi.trim());
  // #755: a changed UPI ID must be typed twice — one typo sends farmer
  // payments to a wrong ID and the platform never holds money to recover it.
  const upiDraft = shopUpiDraft(shop?.upiId, upi, upiConfirm);
  const expiryDays = shop?.authorisationExpiry ? daysUntil(shop.authorisationExpiry) : null;

  const saveDetails = async () => {
    if (!shop || upiBad || !upi.trim() || phoneDraft.blocksSave || upiDraft.blocksSave) return;
    setSaving(true); setSaveMsg(null);
    const submitted: ProfileDraft = { phone, upi, openHour, closeHour };
    const body = {
      upi_id: upi.trim(), opening_hours: hoursText, open_hour: openHour, close_hour: closeHour,
      // Only send the phone when the owner changed it (#450); an untouched
      // empty phone must not blank or block a UPI/hours-only save.
      ...(phoneDraft.dirty ? { phone: phoneDraft.normalised } : {}),
    };
    const out = await syncActionDetailed('/shops/me', 'PATCH', body);
    setSaving(false);
    if (out.result === 'error') {
      setSaveMsg({ text: t(syncErrorKey(out.status, out.message)), tone: 'warn' });
      return;
    }
    setProfile({
      ...shop, upiId: upi.trim(), openingHours: hoursText,
      phone: phoneDraft.dirty ? phoneDraft.normalised : shop.phone,
    });
    // Edits made while saving (#565) were not sent: keep them (stay
    // touched so the sync effect cannot overwrite them with the submitted
    // snapshot) and leave them dirty under a "Not saved" notice, instead
    // of clearing touched and reporting "Saved" over lost edits.
    if (profileDraftChangedDuringSave(submitted, draftRef.current)) {
      setTouched(true);
      setSaveMsg({ text: t('unsaved'), tone: 'warn' });
      return;
    }
    setTouched(false);
    setUpiConfirm('');
    setSaveMsg(out.result === 'queued'
      ? { text: t('queuedAction'), tone: 'info' }
      : { text: t('saved'), tone: 'ok' });
  };

  return (
    <ProfileScreen
      titleKey="appShop"
      displayName={shopName || sessionName || (DEMO_MODE ? MY_SHOP.name : t('appShop'))}
      onLogout={() => setOrders([])}
    >
      <Card index={2}>
        <ToggleRow
          label={isOpen ? t('openForOrders') : t('closedForOrders')}
          sub={isOpen ? t('shopOpen') : t('shopClosed')}
          value={isOpen}
          disabled={openSyncing}
          onChange={(open) => {
            // One sync at a time (#474): parallel PATCHes can land out of
            // order and leave the server opposite to the switch.
            if (openSyncingRef.current) return;
            openSyncingRef.current = true;
            setOpenSyncing(true);
            setOpen(open);
            setOpenNotice(null);
            void syncAction('/shops/me', 'PATCH', { is_open: open }).then((result) => {
              openSyncingRef.current = false;
              setOpenSyncing(false);
              const outcome = openSyncOutcome(result);
              if (outcome.revert) setOpen(!open); // server rejected: revert the toggle
              if (outcome.messageKey) {
                setOpenNotice({
                  text: t(outcome.messageKey),
                  tone: outcome.revert ? 'warn' : 'info',
                });
              }
            });
          }}
        />
        {openNotice ? (
          <Notice tone={openNotice.tone}
            icon={openNotice.tone === 'warn' ? 'alert-circle-outline' : 'cloud-upload-outline'}>
            {openNotice.text}
          </Notice>
        ) : null}
      </Card>

      {detailsState === 'loading' ? (
        <><Notice tone="info" icon="cloud-outline">{t('serverWaking')}</Notice>
        <SkeletonCard /></>
      ) : null}
      {detailsState === 'error' ? (
        <ErrorState message={t('networkError')} onRetry={() => { void profileQuery.refetch(); }} />
      ) : null}
      {/* Cached details stay after a failed refetch (#406) but must not
          read as current (#625). */}
      {showStaleProfileNotice({
        demoMode: DEMO_MODE, hasShop: !!shop,
        isLoading: profileQuery.isLoading, isError: profileQuery.isError,
      }) ? (
        <>
          <Notice tone="warn" icon="alert-circle-outline">{t('networkError')}</Notice>
          <SecondaryButton label={profileQuery.isRefetching ? t('loading') : t('retry')} icon="refresh"
            disabled={profileQuery.isRefetching}
            onPress={() => { void profileQuery.refetch(); }} />
        </>
      ) : null}

      {shop ? (
        <Card index={3}>
          <Title>{t('shopDetails')}</Title>
          {shop.authorisationNo ? <Body>{t('licenceNo', { no: shop.authorisationNo })}</Body> : null}
          {shop.authorisationExpiry ? (
            <Caption>{`${t('authorisationExpiry')}: ${licenceExpiryLabel(shop.authorisationExpiry, lang)}`}</Caption>
          ) : null}
          {expiryDays !== null && expiryDays < 0 ? (
            <Notice tone="warn" icon="shield-alert-outline">{t('licenceExpiredRenew')}</Notice>
          ) : expiryDays !== null && expiryDays <= 30 ? (
            <Notice tone="warn" icon="shield-alert-outline">{t('licenceExpiresSoon', { days: expiryDays })}</Notice>
          ) : null}
          {/* Editable (#450): this is the number farmers call; a shop with
              no/old phone must be able to fix it here. */}
          <TextField
            label={t('shopPhone')} icon="cellphone"
            value={phone}
            onChangeText={(v) => {
              setPhone(v.replace(/[^0-9+]/g, '').slice(0, 13));
              setTouched(true); setSaveMsg(null);
            }}
            keyboardType="phone-pad"
            maxLength={13}
            placeholder={t('phonePlaceholder')}
            error={phoneDraft.blocksSave ? t('invalidPhone') : undefined}
          />

          <TextField
            label={t('upiId')}
            value={upi}
            onChangeText={(v) => { setUpi(v); setTouched(true); setSaveMsg(null); }}
            autoCapitalize="none"
            keyboardType="email-address"
            placeholder="shop@okbank"
            error={upiBad || (touched && !upi.trim()) ? t('upiInvalid') : undefined}
          />
          {upiDraft.needsConfirm ? (
            <>
              <Body>{t('upiPayPreview', { upi: upi.trim() })}</Body>
              <TextField
                label={t('upiConfirmLabel')}
                value={upiConfirm}
                onChangeText={(v) => { setUpiConfirm(v); setTouched(true); setSaveMsg(null); }}
                autoCapitalize="none"
                keyboardType="email-address"
                placeholder="shop@okbank"
                error={upiDraft.showMismatch ? t('upiConfirmMismatch') : undefined}
              />
            </>
          ) : null}

          <Body bold>{t('openingHours')}</Body>
          <Row>
            <View style={{ flex: 1 }}>
              <Body>{t('opensAt')}</Body>
              <Caption>{hourLabel(openHour)}</Caption>
            </View>
            <Stepper value={openHour} min={0} max={Math.min(23, closeHour - 1)}
              onChange={(v) => { setOpenHour(v); setTouched(true); setSaveMsg(null); }} compact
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
              onChange={(v) => { setCloseHour(v); setTouched(true); setSaveMsg(null); }} compact
              decreaseLabel={`${t('closesAt')}: ${t('decreaseHour')}`}
          increaseLabel={`${t('closesAt')}: ${t('increaseHour')}`}
          valueLabel={`${t('closesAt')}: ${hourLabel(closeHour)}`} />
          </Row>

          {saveMsg ? (
            <Notice tone={saveMsg.tone} icon={saveMsg.tone === 'warn' ? 'alert-circle-outline' : 'check-circle-outline'}>
              {saveMsg.text}
            </Notice>
          ) : null}
          <PrimaryButton
            label={saving ? t('loading') : dirty ? t('saveShopDetails') : t('noChanges')}
            icon="content-save-outline"
            disabled={!dirty || saving || upiBad || !upi.trim() || phoneDraft.blocksSave || upiDraft.blocksSave}
            onPress={() => { void saveDetails(); }}
          />
        </Card>
      ) : null}
    </ProfileScreen>
  );
}
