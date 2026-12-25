import React, { useRef, useState } from 'react';
import { Image } from 'react-native';
import {
  Body, Caption, Card, Notice, PrimaryButton, SecondaryButton, SectionTitle, showToast,
} from '@rythulink/ui';
import { useT, type TranslationKey } from '@rythulink/i18n';
import { DEMO_MODE, serverUrl, type Order, type OrderState } from '@rythulink/api';
import { pickPhoto, syncActionDetailed, uploadPhoto, type PickedPhoto } from './lib';
import { syncErrorKey } from './orders';

/** When the shop can add a bill here, as the server allows. While the order
 *  is only paid, the bill still goes with "Mark ready". */
const CAN_ADD: OrderState[] = ['ready', 'out_for_delivery', 'collected', 'delivered', 'disputed'];

export function billSource(url: string | undefined): string | null {
  if (!url) return null;
  if (/^(https?|file|content|blob|data):/.test(url)) return url;
  return url.startsWith('/') ? serverUrl(url) : null;
}

/** The server takes a new photo until the bags leave; after that the bill is
 *  the farmer's proof, so only a missing one can be added. */
export function billChange(order: Pick<Order, 'state' | 'billPhotoUrl'>): 'add' | 'retake' | null {
  if (!CAN_ADD.includes(order.state)) return null;
  if (!order.billPhotoUrl) return 'add';
  return order.state === 'ready' ? 'retake' : null;
}

/** The shop's own bill photo on an order (#836): see it, or add it after the bags
 *  have left. The photo is shown before it is sent, because it stays. */
export function ShopBillCard({ order, index, onSaved }: {
  order: Pick<Order, 'id' | 'state' | 'billPhotoUrl'>; index?: number; onSaved: (url: string) => void;
}) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const [openFailed, setOpenFailed] = useState(false);
  const [picked, setPicked] = useState<PickedPhoto | null>(null);
  const [uploaded, setUploaded] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<TranslationKey | null>(null);
  const busyRef = useRef(false);

  const change = billChange(order);
  const source = billSource(order.billPhotoUrl);
  if (!change && !order.billPhotoUrl) return null;

  const pick = async () => {
    setProblem(null);
    const outcome = await pickPhoto();
    if (outcome.kind === 'failed') setProblem('photoPickFailed');
    if (outcome.kind !== 'picked') return;
    setPicked(outcome.photo); setUploaded(null);
  };
  const send = async () => {
    if (!picked || busyRef.current) return; // double-tap guard
    busyRef.current = true; setBusy(true); setProblem(null);
    // A photo that is already up is not sent twice when only the last step failed.
    const url = uploaded ?? await uploadPhoto(picked);
    setUploaded(url);
    const outcome = url
      ? await syncActionDetailed(`/orders/${order.id}/bill`, 'POST', { bill_photo_url: url }) : null;
    busyRef.current = false; setBusy(false);
    if (!url || !outcome) { setProblem('uploadFailed'); return; }
    if (outcome.result === 'error') { setProblem(syncErrorKey(outcome.status, outcome.message)); return; }
    setPicked(null); setUploaded(null); setOpen(false); setOpenFailed(false);
    if (outcome.result === 'queued') { setProblem('queuedAction'); return; }
    showToast(t('shopBillSent'));
    onSaved(DEMO_MODE ? picked.uri : url);
  };

  const photo = (uri: string, onError?: () => void) => (
    <Image source={{ uri }} resizeMode="contain" style={{ width: '100%', height: 420 }}
      accessible accessibilityLabel={t('billPhoto')} onError={onError} />
  );
  return (
    <Card index={index}>
      <SectionTitle>{t('billPhoto')}</SectionTitle>
      {picked ? (
        <>
          {photo(picked.uri)}
          <Body>{t(order.state === 'ready' ? 'shopBillCheckReady' : 'shopBillCheck')}</Body>
          <PrimaryButton label={busy ? t('uploading') : t('shopBillSend')} icon="send-outline"
            disabled={busy} onPress={() => { void send(); }} />
          <SecondaryButton label={t('retakeBill')} icon="camera-outline" disabled={busy}
            onPress={() => { void pick(); }} />
        </>
      ) : (
        <>
          {order.billPhotoUrl ? null : <Body muted>{t('shopBillMissing')}</Body>}
          {source ? (
            <SecondaryButton label={t(open ? 'shopBillHide' : 'viewBill')} icon="receipt-text-outline"
              onPress={() => { setOpen(!open); setOpenFailed(false); }} />
          ) : null}
          {source && open && !openFailed ? photo(source, () => setOpenFailed(true)) : null}
          {open && openFailed ? (
            <Notice tone="warn" icon="alert-circle-outline">{t('shopBillOpenFailed')}</Notice>
          ) : null}
          {change ? (
            <SecondaryButton label={t(change === 'add' ? 'uploadBill' : 'retakeBill')} icon="camera-outline"
              onPress={() => { void pick(); }} />
          ) : <Caption>{t('shopBillFixed')}</Caption>}
        </>
      )}
      {problem ? (
        <Notice tone={problem === 'queuedAction' ? 'info' : 'warn'}>{t(problem)}</Notice>
      ) : null}
    </Card>
  );
}
