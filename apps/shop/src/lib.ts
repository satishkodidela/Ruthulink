import {
  ApiError, api, apiOrQueue, DEMO_MODE, demoShops, inferMimeType, queueAction, rupees, uploadFile,
  type OrderState,
} from '@rythulink/api';
import type { TranslationKey } from '@rythulink/i18n';

export const MY_SHOP = demoShops.find((s) => s.id === 's1') ?? demoShops[0]!;
export const DEMO_PHONE = '9000000000';

export const money = (paise: number) => `₹${rupees(paise)}`;

export const stateKey: Record<OrderState, TranslationKey> = {
  requested: 'state_requested',
  accepted: 'state_accepted',
  awaiting_driver: 'state_awaiting_driver',
  awaiting_payment: 'state_awaiting_payment',
  paid: 'state_paid',
  ready: 'state_ready',
  collected: 'state_collected',
  out_for_delivery: 'state_out_for_delivery',
  delivered: 'state_delivered',
  rejected: 'state_rejected',
  cancelled: 'state_cancelled',
  expired: 'state_expired',
  disputed: 'state_disputed',
  returning: 'state_returning',
  returned: 'state_returned',
};

export function stateTone(state: OrderState): 'ok' | 'warn' | 'danger' | 'neutral' {
  if (state === 'rejected' || state === 'cancelled' || state === 'expired' || state === 'disputed') return 'danger';
  if (state === 'requested' || state === 'awaiting_driver' || state === 'awaiting_payment') return 'warn';
  if (state === 'paid' || state === 'ready' || state === 'collected' || state === 'delivered') return 'ok';
  return 'neutral';
}

/**
 * Sync an action to the real API. Demo mode is a no-op (local state is the
 * source of truth). Returns:
 *  - 'ok'     server accepted (or demo)
 *  - 'queued' network down; queued for retry, optimistic UI may stay
 *  - 'error'  server rejected it; caller must revert optimistic UI and
 *             show an error (queueing would replay a doomed action)
 * Never throws.
 */
export type SyncResult = 'ok' | 'queued' | 'error';
export interface SyncOutcome { result: SyncResult; status?: number; message?: string }

/** Like syncAction, but also returns the server's status/message on error
 *  so screens can say *why* (e.g. not enough stock) instead of a generic
 *  "something went wrong". Never throws. */
export async function syncActionDetailed(
  path: string,
  method: 'POST' | 'PATCH' | 'PUT' | 'DELETE' = 'POST',
  body?: unknown,
): Promise<SyncOutcome> {
  if (DEMO_MODE) return { result: 'ok' };
  try {
    if (method === 'POST') {
      const res = await apiOrQueue(path, body);
      return { result: res.queued ? 'queued' : 'ok' };
    }
    await api(path, { method, body: body ? JSON.stringify(body) : undefined });
    return { result: 'ok' };
  } catch (e) {
    if (e instanceof ApiError) return { result: 'error', status: e.status, message: e.message };
    try { queueAction({ path, method, body }); return { result: 'queued' }; } catch { return { result: 'error' }; }
  }
}

export async function syncAction(
  path: string,
  method: 'POST' | 'PATCH' | 'PUT' | 'DELETE' = 'POST',
  body?: unknown,
): Promise<SyncResult> {
  return (await syncActionDetailed(path, method, body)).result;
}

type PickerResult = {
  canceled: boolean;
  assets?: { uri: string; fileName?: string | null; mimeType?: string | null }[];
};
interface ImagePickerModule {
  requestCameraPermissionsAsync: () => Promise<{ status: string }>;
  requestMediaLibraryPermissionsAsync: () => Promise<{ status: string }>;
  launchCameraAsync: (opts: { quality: number }) => Promise<PickerResult>;
  launchImageLibraryAsync: (opts: { quality: number }) => Promise<PickerResult>;
}

export interface PickedPhoto { uri: string; name: string; mimeType: string }

/**
 * Outcome of a photo pick (#665). `cancelled` is a deliberate choice and
 * stays quiet; `failed` (camera + gallery permission denied, or the picker
 * itself failing) must be announced — it used to return the same `null` as
 * a cancel, so the upload tap looked dead and the owner never learned the
 * licence document / bill was not attached.
 */
export type PhotoPickOutcome =
  | { kind: 'picked'; photo: PickedPhoto }
  | { kind: 'cancelled' }
  | { kind: 'failed' };

/**
 * Photo pick, called only from a tap handler after the camera-reason notice
 * has been shown. Lazy-requires expo-image-picker so tests/web never load it
 * at import time. Falls back to the gallery when the camera is refused.
 */
export async function pickPhoto(): Promise<PhotoPickOutcome> {
  try {
    const ImagePicker = require('expo-image-picker') as ImagePickerModule;
    let result: PickerResult | null = null;
    try {
      const perm = await ImagePicker.requestCameraPermissionsAsync();
      if (perm.status === 'granted') result = await ImagePicker.launchCameraAsync({ quality: 0.6 });
    } catch { result = null; }
    if (!result) {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (perm.status !== 'granted') return { kind: 'failed' };
      result = await ImagePicker.launchImageLibraryAsync({ quality: 0.6 });
    }
    if (result.canceled) return { kind: 'cancelled' };
    const asset = result.assets?.[0];
    if (!asset) return { kind: 'failed' };
    const name = asset.fileName ?? asset.uri.split('/').pop() ?? 'photo.jpg';
    const mimeType = inferMimeType(name, asset.mimeType);
    return { kind: 'picked', photo: { uri: asset.uri, name, mimeType } };
  } catch {
    return { kind: 'failed' };
  }
}

/** Outcome of a bag photo (#803). `refused` = the camera is not allowed. */
export type CameraOutcome =
  | { kind: 'picked'; photo: PickedPhoto }
  | { kind: 'cancelled' | 'refused' | 'failed' };

/**
 * Camera only, never the gallery: farmers are told this is the shop's own
 * photo of the bag, so an old or forwarded picture must not get in here.
 */
export async function takeBagPhoto(): Promise<CameraOutcome> {
  try {
    const ImagePicker = require('expo-image-picker') as ImagePickerModule;
    if ((await ImagePicker.requestCameraPermissionsAsync()).status !== 'granted') return { kind: 'refused' };
    const result = await ImagePicker.launchCameraAsync({ quality: 0.6 });
    if (result.canceled) return { kind: 'cancelled' };
    const asset = result.assets?.[0];
    if (!asset) return { kind: 'failed' };
    const name = asset.fileName ?? asset.uri.split('/').pop() ?? 'bag.jpg';
    return { kind: 'picked', photo: { uri: asset.uri, name, mimeType: inferMimeType(name, asset.mimeType) } };
  } catch {
    return { kind: 'failed' };
  }
}

/**
 * Upload a picked photo to the backend's private storage via the shared
 * uploadFile helper (POST /uploads, then PUT the bytes to the signed URL).
 * Returns the stored file URL to send with the order/registration, or null
 * if the upload failed. Demo mode returns the name without uploading.
 */
export async function uploadPhoto(photo: PickedPhoto): Promise<string | null> {
  if (DEMO_MODE) return photo.name;
  return uploadFile(photo);
}
