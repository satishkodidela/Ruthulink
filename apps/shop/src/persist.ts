// Launch persistence: session/token/queue (packages/api) + language, so a
// restart keeps the shop logged in. expo-secure-store is already a
// dependency; web falls back to localStorage.
import * as SecureStore from 'expo-secure-store';
import { initPersistence, type KVAdapter } from '@rythulink/api';
import { hydrateLang, useLangStore } from '@rythulink/i18n';
import { useShop } from './store';

const LANG_KEY = 'rythulink.lang.v1';
const ALERTS_KEY = 'rythulink.shop.alerts.v1';
const ALERT_PROMPT_KEY = 'rythulink.shop.alertprompt.v1';

function adapter(): KVAdapter {
  const web = () => (globalThis as { localStorage?: Storage }).localStorage;
  return {
    get: async (k) => {
      try { return await SecureStore.getItemAsync(k); }
      catch { try { return web()?.getItem(k) ?? null; } catch { return null; } }
    },
    set: async (k, v) => {
      try { await SecureStore.setItemAsync(k, v); }
      catch { try { web()?.setItem(k, v); } catch { /* ignore */ } }
    },
    del: async (k) => {
      try { await SecureStore.deleteItemAsync(k); }
      catch { try { web()?.removeItem(k); } catch { /* ignore */ } }
    },
  };
}

let ready: Promise<void> | null = null;
/** Reads the saved session once; every caller waits for that same read. */
export function initAppPersistence(): Promise<void> {
  ready ??= readAppState();
  return ready;
}

async function readAppState(): Promise<void> {
  const kv = adapter();
  await initPersistence(kv);
  try { hydrateLang(await kv.get(LANG_KEY)); } catch { /* ignore */ }
  useLangStore.subscribe((s) => { void kv.set(LANG_KEY, s.lang).catch(() => undefined); });
  try { useShop.getState().setAlertsOn((await kv.get(ALERTS_KEY)) === '1'); } catch { /* ignore */ }
  let lastAlerts = useShop.getState().alertsOn;
  useShop.subscribe((s) => {
    if (s.alertsOn === lastAlerts) return;
    lastAlerts = s.alertsOn;
    void kv.set(ALERTS_KEY, s.alertsOn ? '1' : '0').catch(() => undefined);
  });
  // The Home prompt to turn on alerts (#258) stays hidden once dismissed.
  try { useShop.getState().setAlertPromptDismissed((await kv.get(ALERT_PROMPT_KEY)) === '1'); } catch { /* ignore */ }
  let lastPrompt = useShop.getState().alertPromptDismissed;
  useShop.subscribe((s) => {
    if (s.alertPromptDismissed === lastPrompt) return;
    lastPrompt = s.alertPromptDismissed;
    void kv.set(ALERT_PROMPT_KEY, s.alertPromptDismissed ? '1' : '0').catch(() => undefined);
  });
}
