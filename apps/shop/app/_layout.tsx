import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Linking, Platform, View } from 'react-native';
import Constants from 'expo-constants';
import { Stack, usePathname, useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import * as SplashScreen from 'expo-splash-screen';
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import {
  AppHeader, Body, Notice, OfflineBanner, PrimaryButton, SecondaryButton, Screen, ThemeProvider,
  TabBar, ToastHost, showToast, useAppFonts, tokens,
} from '@rythulink/ui';
import { translate, useT } from '@rythulink/i18n';
import { api, ApiError, DEMO_MODE, flushQueue, onQueuedActionRejected, openStoreListing, registerOnUnauthorized, updateRequired, useSession } from '@rythulink/api';
import { useShop } from '../src/store';
import { initAppPersistence } from '../src/persist';
import { useLiveShopOrders, useLiveShopProfile } from '../src/hooks';
import { resetSeenOrders, setupForegroundAlerts } from '../src/alerts';
import { appendRejected, queuedRejectionMessage } from '../src/queuedAction';
import { SHOP_TABS, TAB_ROUTES } from '../src/tabs';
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

/**
 * App-wide background work, mounted once:
 *  - polls orders for approved shops whatever tab is open, so new-order
 *    alerts ring on the Stock/Profile tabs too (before, polling only ran on
 *    Home/Orders and alerts never rang at all);
 *  - on logout clears the query cache and the shop store, so the next
 *    account never sees the previous shop's orders, stock or name.
 */
function ShopWatcher() {
  const queryClient = useQueryClient();
  const loggedIn = useSession((s) => s.loggedIn);
  const profile = useLiveShopProfile();
  useLiveShopOrders(true, Boolean(profile.data?.approved));
  const wasLoggedIn = useRef(loggedIn);
  useEffect(() => { setupForegroundAlerts(); }, []);
  useEffect(() => {
    if (wasLoggedIn.current && !loggedIn) {
      queryClient.clear();
      useShop.getState().reset();
      resetSeenOrders();
    }
    wasLoggedIn.current = loggedIn;
  }, [loggedIn, queryClient]);
  return null;
}

function AppTabs() {
  const { t } = useT();
  const router = useRouter();
  const pathname = usePathname();
  const newCount = useShop((s) => s.orders.filter((o) => o.state === 'requested').length);
  if (!TAB_ROUTES.includes(pathname)) return null;
  return (
    <TabBar
      active={pathname}
      onPress={(key) => { if (key !== pathname) router.replace(key as never); }}
      tabs={SHOP_TABS.map((tab) => ({
        key: tab.key,
        label: t(tab.labelKey),
        icon: tab.icon,
        ...(tab.key === '/orders' ? { badge: newCount } : {}),
      }))}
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

  // An action saved offline that the server later refuses (accept window
  // expired, stock short, price above MRP) used to vanish silently, and
  // queued actions only retried at launch (#468). Now the owner is told,
  // and the queue retries every 20s while the app is open. Declared before
  // the launch-flush effect below so a refusal during that flush is heard.
  useEffect(() => {
    if (DEMO_MODE) return undefined;
    const off = onQueuedActionRejected((r) => {
      setRejected((list) => appendRejected(list, queuedRejectionMessage(r, (k, params) => translate(lang, k, params))));
      // Optimistic state may now be wrong; pull fresh orders/profile/stock.
      void queryClient.invalidateQueries({ queryKey: ['shop-orders'] });
      void queryClient.invalidateQueries({ queryKey: ['shop-profile'] });
      void queryClient.invalidateQueries({ queryKey: ['shop-stock'] });
      void queryClient.invalidateQueries({ queryKey: ['shop-my-stock'] });
    });
    const timer = setInterval(() => { void flushQueue().catch(() => undefined); }, 20_000);
    return () => { off(); clearInterval(timer); };
    // Keyed on lang, not the per-render t closure, so the timer is stable.
  }, [lang]);
  // Expired/invalid session (401 on a token-bearing request, issue #25):
  // log out cleanly, tell the user, and route to the sign-in screen (index)
  // instead of leaving every screen erroring while half logged in.
  useEffect(() => {
    registerOnUnauthorized(() => {
      const wasLoggedIn = useSession.getState().loggedIn;
      useSession.getState().logout(); // also clears the bearer token
      queryClient.clear(); // drop cached private data (orders/profile)
      showToast(translate(lang, 'sessionExpired'), 'account-alert-outline');
      if (wasLoggedIn) {
        try { router.replace('/' as never); } catch { /* nav not ready yet */ }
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
    initAppPersistence().then(() => flushQueue()).catch(() => undefined);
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
      checkVersion();
      return () => {
        g.removeEventListener?.('online', update);
        g.removeEventListener?.('online', flush);
        g.removeEventListener?.('offline', update);
      };
    } catch {
      return undefined;
    }
  }, [checkVersion]);

  if (blocked) {
    return (
      <Screen bottom={(
        <View style={{ gap: 10 }}>
          <PrimaryButton label={t('updateNow')} icon="download-outline"
            onPress={() => {
              setUpdateFailed(false);
              void openStoreListing('in.rythulink.shop', Platform.OS, (url) => Linking.openURL(url))
                .then((ok) => { if (!ok) setUpdateFailed(true); });
            }} />
          <SecondaryButton label={t('retry')} icon="refresh" disabled={checking} onPress={checkVersion} />
        </View>
      )}>
        <AppHeader title={t('appShop')} />
        <Body>{t('updateRequired')}</Body>
        {updateFailed ? <Notice tone="warn" icon="alert-circle-outline">{t('errorGeneric')}</Notice> : null}
      </Screen>
    );
  }
  return (
    <View style={{ flex: 1, backgroundColor: tokens.bg }}>
      <View style={{ paddingHorizontal: 14, paddingTop: offline || rejected.length > 0 ? 10 : 0 }}>
        <OfflineBanner offline={offline} />
        {rejected.map((msg, i) => (
          <Notice key={`${i}-${msg}`} tone="warn" icon="alert-circle-outline">{msg}</Notice>
        ))}
        {rejected.length > 0 ? (
          <PrimaryButton label={t('continue')} icon="check" onPress={() => setRejected([])} />
        ) : null}
      </View>
      <View style={{ flex: 1 }}>{children}</View>
      <AppTabs />
      <ShopWatcher />
      <ToastHost />
    </View>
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
      <ThemeProvider accent="shop">
        <StatusBar style="dark" />
        <ForcedUpdateGate>
          <Stack screenOptions={{ headerShown: false, animation: 'slide_from_right', animationDuration: 260 }} />
        </ForcedUpdateGate>
      </ThemeProvider>
    </QueryClientProvider>
    </SafeAreaProvider>
  );
}
