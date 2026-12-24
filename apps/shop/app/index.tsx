import React, { useEffect, useRef, useState } from 'react';
import { Linking } from 'react-native';
import { useRouter } from 'expo-router';
import {
  AppHeader, Body, LanguagePicker, Notice, PrimaryButton, Screen,
  SecondaryButton, TextField, FadeInView, Banner, GoogleSignInButton,
} from '@rythulink/ui';
import { useT } from '@rythulink/i18n';
import {
  ApiError, DEMO_MODE, fetchMyShop, isNetworkError, isValidIndianPhone,
  normaliseIndianPhone, useSession, googleErrorKey, loginWithGoogle, savedLoginRoute, type AuthResult,
  loginWithPassword, registerWithPassword, resetPasswordWithCode, isValidResetCode, SUPPORT,
} from '@rythulink/api';
import { DEMO_PHONE, MY_SHOP } from '../src/lib';
import { initAppPersistence } from '../src/persist';

export default function Index() {
  const { t } = useT();
  const router = useRouter();
  const session = useSession();
  const [mode, setMode] = useState<'login' | 'register' | 'reset'>('login');
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  // #677: a failed tel: open (no dialer app) used to be swallowed, so the
  // Call support tap looked dead for a locked-out shop owner (cf. #613).
  const [linkFailed, setLinkFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  // The phone keeps the login, so an opening app goes straight in. Until
  // that is known the form stays hidden: nobody retypes a password for nothing.
  const [checking, setChecking] = useState(true);
  useEffect(() => {
    let shown = true;
    void savedLoginRoute({
      hydrated: initAppPersistence(), demo: DEMO_MODE, fetchProfile: fetchMyShop, noProfileRoute: '/claim',
    }).then((route) => {
      if (!shown) return;
      if (route) router.replace(route);
      else setChecking(false);
    });
    return () => { shown = false; };
    // Once per opening of this screen.
  }, []);

  // Existing account (password or Google): route by shop profile status
  // instead of dropping a pending/unregistered user into an empty home.
  const routeExisting = async () => {
    try {
      const profile = await fetchMyShop();
      router.replace(profile.approved ? '/home' : '/waiting');
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) router.replace('/claim');
      else router.replace('/home'); // transient failure: home shows retry
    }
  };

  const signInWithGoogle = async (idToken: string) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setError(''); setBusy(true);
    try {
      const r: AuthResult = await loginWithGoogle(idToken, 'shop');
      session.set({
        phone: r.user.phone ?? '', email: r.user.email ?? '', role: 'shop', loggedIn: true,
        name: r.user.name || session.name,
      });
      // A new Google account still has to claim/register its shop and wait
      // for admin approval (#266): fetchMyShop 404 sends it to /claim.
      await routeExisting();
    } catch (e) {
      setError(t(googleErrorKey(e)));
    } finally { busyRef.current = false; setBusy(false); }
  };

  const submit = async () => {
    if (busyRef.current) return; // double-tap guard
    setError('');
    const normalised = normaliseIndianPhone(phone);
    if (!isValidIndianPhone(normalised)) { setError(t('invalidPhone')); return; }
    if (password.length < 6) { setError(t('passwordTooShort')); return; }
    if (mode === 'register' && !name.trim()) { setError(t('nameRequired')); return; }
    if (mode === 'reset' && !isValidResetCode(code)) { setError(t('resetCodeFormat')); return; }
    busyRef.current = true;
    setBusy(true);
    try {
      const r = mode === 'register'
        ? await registerWithPassword(name.trim(), normalised, password, 'shop')
        : mode === 'reset'
          ? await resetPasswordWithCode(normalised, code, password, 'shop')
          : await loginWithPassword(normalised, password, 'shop');
      session.set({
        phone: r.user.phone ?? normalised, email: r.user.email ?? '', role: 'shop', loggedIn: true,
        name: DEMO_MODE && normalised === DEMO_PHONE ? MY_SHOP.name : (r.user.name || session.name),
      });
      if (DEMO_MODE) {
        router.replace(normalised === DEMO_PHONE || mode !== 'register' ? '/home' : '/claim');
        return;
      }
      if (mode === 'register') { router.replace('/claim'); return; }
      await routeExisting();
    } catch (e) {
      if (isNetworkError(e) || (e instanceof ApiError && e.status >= 500)) {
        setError(t('networkError'));
      } else if (mode === 'reset' && e instanceof ApiError) {
        setError(e.status === 429 ? t('tooManyTries') : t(SUPPORT.phone?.trim() ? 'resetCodeInvalid' : 'resetCodeInvalidUnavailable'));
      } else {
        setError(mode === 'register' ? t('registerFailed') : t('loginFailed'));
      }
    } finally { busyRef.current = false; setBusy(false); }
  };

  if (checking) {
    return (
      <Screen>
        <AppHeader eyebrow={t('greeting')} title={t('appShop')} />
        <Notice tone="info" icon="cloud-outline">{t('serverWaking')}</Notice>
      </Screen>
    );
  }

  return (
    <Screen bottom={
      <PrimaryButton label={busy ? t('loading') : mode === 'register' ? t('createAccount') : mode === 'reset' ? t('resetSubmit') : t('login')}
        icon="login" disabled={busy} onPress={submit} />}>
      <AppHeader eyebrow={t('greeting')} title={t('appShop')} subtitle={t('shopHomeSub')} />
      <FadeInView index={1}><LanguagePicker /></FadeInView>
      {DEMO_MODE ? <Notice tone="ok" icon="flask-outline">{t('demoMode')}</Notice> : null}
      <FadeInView index={2}>
        <GoogleSignInButton disabled={busy} onIdToken={signInWithGoogle}
          onError={() => setError(t('googleFailed'))} />
        <Body muted>{t('orUseMobile')}</Body>
        {mode === 'register' ? (
          <TextField label={t('yourName')} icon="account-outline" value={name}
            onChangeText={setName} placeholder={t('namePlaceholder')}
            autoCapitalize="words" testID="name" />
        ) : null}
        <TextField label={t('phoneTitle')} icon="cellphone" value={phone}
          onChangeText={(v) => setPhone(v.replace(/[^0-9+]/g, '').slice(0, 13))}
          placeholder={t('phonePlaceholder')} keyboardType="phone-pad" maxLength={13}
          testID="phone" />
        {mode === 'reset' ? (
          <>
            {/* #628: no fake support number — call action only once a real
                phone is configured in SUPPORT (#4); honest copy until then. */}
            <Notice tone="info" icon="lock-reset">{t(SUPPORT.phone?.trim() ? 'resetHelp' : 'resetHelpUnavailable')}</Notice>
            {linkFailed ? <Notice tone="warn" icon="alert-circle-outline">{t('errorGeneric')}</Notice> : null}
            {SUPPORT.phone?.trim() ? (
              <SecondaryButton label={`${t('call')} ${SUPPORT.phone.trim()}`} icon="phone-outline"
                onPress={() => {
                  setLinkFailed(false);
                  Linking.openURL(`tel:${SUPPORT.phone?.trim()}`).catch(() => setLinkFailed(true));
                }} />
            ) : null}
            <TextField label={t('resetCodeLabel')} icon="numeric" value={code}
              onChangeText={(v) => setCode(v.replace(/[^0-9 ]/g, '').slice(0, 10))}
              placeholder={t('resetCodePlaceholder')} keyboardType="numeric" maxLength={10}
              testID="reset-code" />
          </>
        ) : null}
        <TextField label={mode === 'reset' ? t('newPasswordLabel') : t('passwordLabel')} icon="lock-outline" value={password}
          onChangeText={setPassword} placeholder={t('passwordPlaceholder')}
          secureTextEntry autoCapitalize="none" testID="password" />
        {error ? <Notice tone="warn" icon="alert-circle-outline">{error}</Notice> : null}
        <Body muted>{t('phoneHint')}</Body>
        <SecondaryButton
          label={mode === 'register' ? t('alreadyHaveAccount') : mode === 'reset' ? t('backToLogin') : t('newHere')}
          icon={mode === 'login' ? 'account-plus-outline' : 'arrow-left'}
          onPress={() => { setError(''); setLinkFailed(false); setMode(mode === 'login' ? 'register' : 'login'); }} />
        {mode === 'login' ? (
          <SecondaryButton label={t('forgotPassword')} icon="lock-reset"
            onPress={() => { setError(''); setLinkFailed(false); setPassword(''); setMode('reset'); }} />
        ) : null}
      </FadeInView>
      {/* Shop-owner pitch, not farmer promo copy (#784, cf. #595):
          promoSub ("You pay the shop directly") talks to the owner as
          if they were the farmer. shopFreeJoin is the same free /
          no-commission / direct-UPI line claim and register show. */}
      <Banner index={3} icon="storefront-outline" title={t('promoTitle')} subtitle={t('shopFreeJoin')} />
    </Screen>
  );
}
