import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Linking, Platform, View } from 'react-native';
import Constants from 'expo-constants';
import { Stack, usePathname, useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import * as SplashScreen from 'expo-splash-screen';
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import {
  ThemeProvider, Screen, AppHeader, Body, Notice, OfflineBanner, PrimaryButton, SecondaryButton, TabBar, ToastHost, showToast,
  useAppFonts, tokens,
} from '@rythulink/ui';
import { translate, useT } from '@rythulink/i18n';
import { api, ApiError, DEMO_MODE, flushQueue, onQueuedActionRejected, openStoreListing, registerOnUnauthorized, updateRequired, useSession } from '@rythulink/api';
import { useFarmer } from '../src/store';
import { AlertsWatcher } from '../src/AlertsWatcher';
import { initAppPersistence } from '../src/persist';
import { clearSharedBills } from '../src/bill';
import { clearPrivateFarmerDataOnLogout } from '../src/logoutCache';
import { appendRejectionNotice, queuedRejectionMessage } from '../src/queuedOrder';

SplashScreen.preventAutoHideAsync().catch(() => undefined);

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry: (count, error) => count < 1
        && !(error instanceof ApiError && error.status >= 400 && error.status < 500),
    },
  },
});
const TAB_ROUTES = ['/home', '/orders', '/cart', '/profile'];

/**
 * On any logout (manual, account deletion, 401) drop the previous
 * farmer's private queries + orders, so the next login on a shared
 * phone never sees them (#432; shop app has the same watcher). The
 * guest cart and public catalogue/directory cache are kept.
 */
function FarmerWatcher() {
  const queryClient = useQueryClient();
  const loggedIn = useSession((s) => s.loggedIn);
  const wasLoggedIn = useRef(loggedIn);
  useEffect(() => {
    const left = clearPrivateFarmerDataOnLogout(
      wasLoggedIn.current, loggedIn, queryClient,
      (orders) => useFarmer.getState().setOrders(orders),
    );
    if (left) clearSharedBills();
    wasLoggedIn.current = loggedIn;
  }, [loggedIn, queryClient]);
  return null;
}

function FarmerTabs() {
  const { t } = useT();
  const router = useRouter();
  const pathname = usePathname();
  const cartCount = useFarmer((s) => s.cart.reduce((n, l) => n + l.qty, 0));
  if (!TAB_ROUTES.includes(pathname)) return null;
  return (
    <TabBar
      active={pathname}
      onPress={(key) => { if (key !== pathname) router.replace(key as never); }}
      tabs={[
        { key: '/home', label: t('home'), icon: 'home-outline' },
        { key: '/orders', label: t('orders'), icon: 'receipt-text-outline' },
        { key: '/cart', label: t('cart'), icon: 'cart-outline', badge: cartCount },
        { key: '/profile', label: t('profile'), icon: 'account-outline' },
      ]}
    />
  );
}

function ForcedUpdateGate({ children }: { children: React.ReactNode }) {
  const { t, lang } = useT();
  const router = useRouter();
  const [blocked, setBlocked] = useState(false);
  const [updateFailed, setUpdateFailed] = useState(false);
  const [offline, setOffline] = useState(false);
  const [rejected, setRejected] = useState<string[]>([]);
  // #456: an order saved offline must actually send when internet returns
  // while the app stays open (checkout promises exactly that), and a server
  // refusal on replay must be shown — the cart is already cleared, so a
  // silent drop leaves the farmer waiting for an order nobody has. Mirrors
  // the delivery app: 20s retry timer + rejection notices. Keyed on lang
  // (not t, which is a new closure every render) so the timer is stable.
  useEffect(() => {
    if (DEMO_MODE) return undefined;
    const off = onQueuedActionRejected((r) => {
      setRejected((list) => appendRejectionNotice(
        list, queuedRejectionMessage(r, (key, params) => translate(lang, key, params))));
    });
    const timer = setInterval(() => {
      void flushQueue()
        .then((synced) => {
          // A queued order that just reached the shop should appear in
          // Orders without waiting for a manual refresh.
          if (synced > 0) void queryClient.invalidateQueries({ queryKey: ['farmer-orders'] });
        })
        .catch(() => undefined);
    }, 20_000);
    return () => { off(); clearInterval(timer); };
  }, [lang]);
  // Expired/invalid session (401 on a token-bearing request, issue #25):
  // log out cleanly, tell the user, and route to the login screen
  // (guest browsing and the cart are kept)
  // instead of leaving every screen erroring while half logged in.
  useEffect(() => {
    registerOnUnauthorized(() => {
      const wasLoggedIn = useSession.getState().loggedIn;
      useSession.getState().logout(); // also clears the bearer token
      queryClient.clear(); // drop cached private data (orders/profile)
      showToast(translate(lang, 'sessionExpired'), 'account-alert-outline');
      if (wasLoggedIn) {
        try { router.replace('/login' as never); } catch { /* nav not ready yet */ }
      }
    });
    return () => registerOnUnauthorized(null);
  }, [lang, router]);
  const [checking, setChecking] = useState(false);
  // Re-checkable so "Try again" can unblock after an update / server fix
  // without killing the app. A failed check never blocks (offline-safe).
  const checkVersion = useCallback(() => {
    if (DEMO_MODE) return;
    setChecking(true);
    api<{ min_version: string }>('/app/version')
      .then((v) => setBlocked(updateRequired(v.min_version, Constants.expoConfig?.version)))
      .catch(() => undefined)
      .finally(() => setChecking(false));
  }, []);
  useEffect(() => {
    try {
      const g = globalThis as {
        navigator?: { onLine?: boolean };
        addEventListener?: (type: string, fn: () => void) => void;
        removeEventListener?: (type: string, fn: () => void) => void;
      };
      const update = () => setOffline(g.navigator?.onLine === false);
      update();
      const flush = () => { void flushQueue().catch(() => undefined); };
      g.addEventListener?.('online', update);
      g.addEventListener?.('online', flush);
      g.addEventListener?.('offline', update);
      return () => {
        g.removeEventListener?.('online', update);
        g.removeEventListener?.('online', flush);
        g.removeEventListener?.('offline', update);
      };
    } catch { return undefined; }
  }, []);
  useEffect(() => {
    // Restore session/cart/language, then retry queued offline actions.
    initAppPersistence().then(() => flushQueue()).catch(() => undefined);
    checkVersion();
  }, [checkVersion]);
  if (blocked) {
    return (
      <Screen bottom={(
        <View style={{ gap: 10 }}>
          <PrimaryButton label={t('updateNow')} icon="download-outline"
            onPress={() => {
              setUpdateFailed(false);
              void openStoreListing('in.rythulink.farmer', Platform.OS, (url) => Linking.openURL(url))
                .then((ok) => { if (!ok) setUpdateFailed(true); });
            }} />
          <SecondaryButton label={t('retry')} icon="refresh" disabled={checking} onPress={checkVersion} />
        </View>
      )}>
        <AppHeader title={t('appFarmer')} />
        <Body>{t('updateRequired')}</Body>
        {updateFailed ? <Notice tone="warn" icon="alert-circle-outline">{t('errorGeneric')}</Notice> : null}
      </Screen>
    );
  }
  return (
    <>
      <View style={{ paddingHorizontal: 14, paddingTop: offline || rejected.length ? 10 : 0, backgroundColor: tokens.bg }}>
        <OfflineBanner offline={offline} />
        {rejected.map((msg, i) => (
          <Notice key={`${i}-${msg}`} tone="warn" icon="alert-circle-outline">{msg}</Notice>
        ))}
        {rejected.length > 0 ? (
          <PrimaryButton label={t('continue')} icon="check" onPress={() => setRejected([])} />
        ) : null}
      </View>
      {children}
    </>
  );
}

export default function Layout() {
  const { ready } = useAppFonts();
  useEffect(() => {
    if (ready) SplashScreen.hideAsync().catch(() => undefined);
  }, [ready]);
  if (!ready) return <View style={{ flex: 1, backgroundColor: tokens.bg }} />;
  return (
    <SafeAreaProvider>
    <QueryClientProvider client={queryClient}>
      <FarmerWatcher />
      <ThemeProvider accent="farmer">
        <StatusBar style="dark" />
        <ForcedUpdateGate>
          <View style={{ flex: 1, backgroundColor: tokens.bg }}>
            <View style={{ flex: 1 }}>
              <Stack screenOptions={{ headerShown: false, animation: 'slide_from_right', animationDuration: 260 }} />
            </View>
            <FarmerTabs />
            <AlertsWatcher />
            <ToastHost />
          </View>
        </ForcedUpdateGate>
      </ThemeProvider>
    </QueryClientProvider>
    </SafeAreaProvider>
  );
}
