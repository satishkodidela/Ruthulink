// New-order alerts for the shop owner.
//
// Before: "Turn on sound alert" fired one notification at tap time and
// nothing ever rang for real orders. Now:
//  - while the app is open, every poll compares the "requested" orders with
//    the ones already seen and rings (sound + vibration) for new ones;
//  - when alerts are turned on in live mode, the Expo push token is sent to
//    the backend (POST /me/push-token), which already pushes "New order"
//    to the shop owner, so alerts also arrive with the app in the background.
// expo-notifications / expo-haptics are lazy-required so web and tests
// never crash on import.
import Constants from 'expo-constants';
import { DEMO_MODE, api, type Order } from '@rythulink/api';
import { translate, useLangStore } from '@rythulink/i18n';

interface NotificationsModule {
  requestPermissionsAsync: () => Promise<{ status: string }>;
  scheduleNotificationAsync: (req: unknown) => Promise<string>;
  setNotificationHandler: (handler: unknown) => void;
  getExpoPushTokenAsync: (opts?: { projectId?: string }) => Promise<{ data: string }>;
  setNotificationChannelAsync?: (id: string, channel: unknown) => Promise<unknown>;
}

function notifications(): NotificationsModule | null {
  try { return require('expo-notifications') as NotificationsModule; } catch { return null; }
}

let handlerSet = false;
/** Show + ring notifications even when the app is in the foreground. */
export function setupForegroundAlerts(): void {
  if (handlerSet) return;
  handlerSet = true;
  try {
    const N = notifications();
    N?.setNotificationHandler({
      handleNotification: async () => ({
        shouldPlaySound: true, shouldSetBadge: false,
        shouldShowBanner: true, shouldShowList: true,
      }),
    });
    // Android 8+: sound/vibration come from the channel, not the message.
    void N?.setNotificationChannelAsync?.('orders', {
      name: 'New orders', importance: 5, sound: 'default', vibrationPattern: [0, 400, 200, 400],
    }).catch(() => undefined);
  } catch { /* unavailable on web */ }
}

/**
 * Ask permission (call only from a tap) and register for push in live mode.
 * Returns true when notifications are allowed.
 */
export async function enableOrderAlerts(): Promise<boolean> {
  try {
    const N = notifications();
    if (!N) return false;
    const perm = await N.requestPermissionsAsync();
    if (perm.status !== 'granted') return false;
    if (!DEMO_MODE) {
      try {
        const extra = Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined;
        const projectId = extra?.eas?.projectId;
        const token = await N.getExpoPushTokenAsync(projectId ? { projectId } : undefined);
        if (token?.data) {
          await api('/me/push-token', { method: 'POST', body: JSON.stringify({ token: token.data, lang: useLangStore.getState().lang }) });
        }
      } catch { /* push is a bonus; in-app ringing still works */ }
    }
    return true;
  } catch {
    return false;
  }
}

export async function ringNewOrder(count: number): Promise<void> {
  const lang = useLangStore.getState().lang;
  try {
    const Haptics = require('expo-haptics') as {
      notificationAsync: (t: unknown) => Promise<void>;
      NotificationFeedbackType: { Success: unknown };
    };
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => undefined);
  } catch { /* no haptics on web */ }
  try {
    await notifications()?.scheduleNotificationAsync({
      content: {
        title: translate(lang, 'newOrderAlertTitle'),
        body: translate(lang, 'newOrderAlertBody', { count }),
        sound: true,
      },
      trigger: null,
    });
  } catch { /* permission missing: the badge + list still show it */ }
}

// Requested-order ids already seen this session. null = nothing fetched yet,
// so the first load (existing orders) never rings.
let seen: Set<string> | null = null;

/** Returns how many requested orders appeared since the last call. */
export function countNewRequests(orders: Order[]): number {
  const ids = orders.filter((o) => o.state === 'requested').map((o) => o.id);
  if (seen === null) { seen = new Set(ids); return 0; }
  const fresh = ids.filter((id) => !seen!.has(id));
  for (const id of fresh) seen.add(id);
  return fresh.length;
}

export function resetSeenOrders(): void { seen = null; }
