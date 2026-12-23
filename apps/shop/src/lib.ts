import {
  ApiError, api, apiOrQueue, DEMO_MODE, demoShops, inferMimeType, queueAction, rupees,
  uploadFileWithVerification,
  type OrderState, type UploadPurpose, type UploadVerification,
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
 * Photo pick, called only from a tap handler after the camera-reason notice
 * has been shown. Lazy-requires expo-image-picker so tests/web never load it
 * at import time. Falls back to the gallery when the camera is refused.
 */
export async function pickPhoto(): Promise<PickedPhoto | null> {
  try {
    const ImagePicker = require('expo-image-picker') as ImagePickerModule;
    let result: PickerResult | null = null;
    try {
      const perm = await ImagePicker.requestCameraPermissionsAsync();
      if (perm.status === 'granted') result = await ImagePicker.launchCameraAsync({ quality: 0.6 });
    } catch { result = null; }
    if (!result) {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (perm.status !== 'granted') return null;
      result = await ImagePicker.launchImageLibraryAsync({ quality: 0.6 });
    }
    if (result.canceled) return null;
    const asset = result.assets?.[0];
    if (!asset) return null;
    const name = asset.fileName ?? asset.uri.split('/').pop() ?? 'photo.jpg';
    const mimeType = inferMimeType(name, asset.mimeType);
    return { uri: asset.uri, name, mimeType };
  } catch {
    return null;
  }
}

export type { UploadPurpose, UploadVerification };

/**
 * Warning to show after an upload's image check (#656), or null. Advisory
 * only: retake guidance, submit stays allowed. A duplicate is the most
 * specific message, so it wins over warn/manual_review.
 */
export type UploadWarningKey =
  | 'uploadQualityWarn' | 'uploadQualityManualReview' | 'uploadQualityDuplicate';
export function uploadWarningKey(
  verification: UploadVerification | null | undefined,
): UploadWarningKey | null {
  if (!verification) return null;
  if (verification.duplicate) return 'uploadQualityDuplicate';
  if (verification.status === 'warn') return 'uploadQualityWarn';
  if (verification.status === 'manual_review') return 'uploadQualityManualReview';
  return null;
}

/**
 * Upload a picked photo to the backend's private storage (POST /uploads
 * with purpose, then PUT the bytes to the signed URL, #656). Returns the
 * stored file URL to send with the order/registration plus the server's
 * image check; url is null if the upload failed. Demo mode returns the
 * name without uploading (verification null).
 */
export async function uploadPhoto(
  photo: PickedPhoto,
  purpose: UploadPurpose = 'other',
): Promise<{ url: string | null; verification: UploadVerification | null }> {
  if (DEMO_MODE) return { url: photo.name, verification: null };
  return (await uploadFileWithVerification(photo, purpose))
    ?? { url: null, verification: null };
}
