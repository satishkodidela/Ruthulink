// Launch persistence: session/token/queue (packages/api) + language, so a
// restart keeps the driver logged in. expo-secure-store is already a
// dependency; web falls back to localStorage.
import * as SecureStore from 'expo-secure-store';
import { initPersistence, type KVAdapter } from '@rythulink/api';
import { hydrateLang, useLangStore } from '@rythulink/i18n';

const LANG_KEY = 'rythulink.lang.v1';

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
}
