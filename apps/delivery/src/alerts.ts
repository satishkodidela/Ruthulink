// New-trip alerts for drivers.
//
// Before: drivers were never told about a new trip; they had to keep the
// app open and refresh. Now:
//  - going online (a tap) asks for notification permission and sends the
//    Expo push token to the backend (POST /me/push-token); the backend pushes
//    a loud "New trip" alert to approved, online drivers near the shop whose
//    vehicle has room, so it rings with the app in the background;
//  - at launch, a driver who is already online and allowed notifications
//    before sends the token again without being asked (registerPushIfAllowed);
//  - while the app is open, every poll compares the offers with the ones
//    already seen and rings for new ones.
// expo-notifications / expo-haptics are lazy-required so web and tests
// never crash on import. Real push needs an EAS project id and a device
// build (see DELIVERY.md); Expo Go and web only get the in-app ring.
import Constants from 'expo-constants';
import { DEMO_MODE, api, type Order } from '@rythulink/api';
import { translate, useLangStore } from '@rythulink/i18n';

interface NotificationsModule {
  requestPermissionsAsync: () => Promise<{ status: string }>;
  getPermissionsAsync?: () => Promise<{ status: string }>;
  scheduleNotificationAsync: (req: unknown) => Promise<string>;
  setNotificationHandler: (handler: unknown) => void;
  getExpoPushTokenAsync: (opts?: { projectId?: string }) => Promise<{ data: string }>;
  setNotificationChannelAsync?: (id: string, channel: unknown) => Promise<unknown>;
}

function notifications(): NotificationsModule | null {
  try { return require('expo-notifications') as NotificationsModule; } catch { return null; }
}

let handlerSet = false;
/** Show + ring notifications in the foreground; create the "trips" channel. */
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
    // Android 8+: sound/vibration come from the channel the server names
    // ("trips"), not from the message.
    void N?.setNotificationChannelAsync?.('trips', {
      name: 'New trips', importance: 5, sound: 'default', vibrationPattern: [0, 500, 250, 500],
    }).catch(() => undefined);
  } catch { /* unavailable on web */ }
}

function easProjectId(): string | undefined {
  const extra = Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined;
  return extra?.eas?.projectId;
}

async function postToken(token: string): Promise<void> {
  await api('/me/push-token', { method: 'POST', body: JSON.stringify({ token, lang: useLangStore.getState().lang }) });
}

/** Get this device's Expo push token and send it to the backend. */
async function sendPushToken(
  N: NotificationsModule, post: (token: string) => Promise<void>, projectId: string | undefined,
): Promise<boolean> {
  try {
    const token = await N.getExpoPushTokenAsync(projectId ? { projectId } : undefined);
    if (!token?.data) return false;
    await post(token.data);
    return true;
  } catch {
    return false; // push is a bonus; in-app ringing still works
  }
}

/**
 * Ask permission (call only from a tap) and register for push in live mode.
 * Returns true when notifications are allowed.
 */
export async function enableTripAlerts(): Promise<boolean> {
  try {
    const N = notifications();
    if (!N) return false;
    const perm = await N.requestPermissionsAsync();
    if (perm.status !== 'granted') return false;
    if (!DEMO_MODE) await sendPushToken(N, postToken, easProjectId());
    return true;
  } catch {
    return false;
  }
}

export interface LaunchPushDeps {
  notifications: NotificationsModule | null;
  post: (token: string) => Promise<void>;
  demo: boolean;
  projectId?: string;
}

/**
 * At launch, for a driver who is already approved and online: if
 * notifications were allowed before, send the push token again. Never asks
 * for permission (that only happens from a tap), so a reinstall or a token
 * change no longer leaves the driver without new-trip pushes until they
 * toggle online. Returns true when a token was sent.
 */
export async function registerPushIfAllowed(deps: LaunchPushDeps = {
  notifications: notifications(), post: postToken, demo: DEMO_MODE, projectId: easProjectId(),
}): Promise<boolean> {
  const N = deps.notifications;
  if (deps.demo || !N?.getPermissionsAsync) return false;
  try {
    const perm = await N.getPermissionsAsync();
    if (perm.status !== 'granted') return false;
  } catch {
    return false;
  }
  return sendPushToken(N, deps.post, deps.projectId);
}

export async function ringNewTrips(count: number): Promise<void> {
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
        title: translate(lang, 'newTripAlertTitle'),
        body: translate(lang, 'newTripAlertBody', { count }),
        sound: true,
      },
      trigger: null,
    });
  } catch { /* permission missing: the badge + list still show it */ }
}

// Offer ids already seen this session. null = nothing fetched yet, so the
// first load (existing offers) never rings.
let seen: Set<string> | null = null;

/** Returns how many trip offers appeared since the last call. */
export function countNewOffers(orders: Order[]): number {
  const ids = orders.filter((o) => o.state === 'awaiting_driver' && !o.driverName).map((o) => o.id);
  if (seen === null) { seen = new Set(ids); return 0; }
  const fresh = ids.filter((id) => !seen!.has(id));
  for (const id of fresh) seen.add(id);
  return fresh.length;
}

export function resetSeenOffers(): void { seen = null; }
