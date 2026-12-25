// Bag photos (#812): what shops show to farmers. An admin can take one away
// or let one through. There is no "verified": a photo proves nothing about
// what is inside a bag.
import { useCallback, useEffect, useState } from 'react';
import {
  BAG_PAGE, HIDE_REASONS, bagWarnings, fetchBagPhotos, hideBagPhoto, hideProblem, hideReasonLabel, showBagPhoto,
  type AdminBagPhoto, type HideReason,
} from './bagPhotos';
import type { AdminResult } from './api';
import { formatPaise } from './lib';

const STATE: Record<AdminBagPhoto['state'], { label: string; badge: string }> = {
  live: { label: 'Farmers see it', badge: 'badge ok' },
  held: { label: 'Waiting for you', badge: 'badge warn' },
  hidden: { label: 'Hidden', badge: 'badge bad' },
  replaced: { label: 'Older photo', badge: 'badge' },
};

export function BagPhotoCard({ photo, busy, onHide, onShow }: {
  photo: AdminBagPhoto; busy: boolean;
  onHide: (reason: HideReason, note: string) => void; onShow: () => void;
}) {
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState<HideReason | ''>('');
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState('');
  const what = `${photo.productName} at ${photo.shopName}`;
  const send = () => {
    const missing = hideProblem(reason, note);
    setProblem(missing);
    if (!missing && reason) onHide(reason, note);
  };
  return (
    <article className={photo.state === 'held' ? 'card stuck' : 'card'}>
      {photo.thumbUrl ? (
        <a href={photo.frontUrl ?? photo.thumbUrl} target="_blank" rel="noreferrer">
          <img className="bag-photo" src={photo.thumbUrl} loading="lazy" alt={`Bag photo: ${what}. Opens the large photo`} />
        </a>
      ) : null}
      <h3>{photo.productName} <span className={STATE[photo.state].badge}>{STATE[photo.state].label}</span></h3>
      <div>{bagWarnings(photo).map((w) => <span key={w} className="badge warn">{w}</span>)}</div>
      <p className="meta">{photo.shopName}</p>
      <p>
        Company: {photo.company}<br />
        {photo.batchNo ? `Batch: ${photo.batchNo}` : 'No batch number, says the shop'}<br />
        Printed price {formatPaise(photo.printedPricePaise)}
        {photo.shopPricePaise ? ` · Shop price ${formatPaise(photo.shopPricePaise)}` : ''}
      </p>
      <p className="meta">Taken {photo.takenAt.replace('T', ' ').slice(0, 16)} UTC</p>
      {photo.labelUrl ? <p><a href={photo.labelUrl} target="_blank" rel="noreferrer">Close photo of the batch and price</a></p> : null}
      {photo.hideReason ? <p className="hint">Hidden because: {hideReasonLabel(photo.hideReason)}</p> : null}
      {asking && (photo.state === 'live' || photo.state === 'held') ? (
        <div>
          <label>
            Why? The shop will read this.
            <select value={reason} onChange={(e) => setReason(e.target.value as HideReason | '')}>
              <option value="">Choose a reason</option>
              {HIDE_REASONS.map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}
            </select>
          </label>
          {reason === 'other' ? (
            <label>Reason<input value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} /></label>
          ) : null}
          {problem ? <p className="hint" role="alert">{problem}</p> : null}
          <div className="row">
            <button type="button" className="primary" disabled={busy} onClick={send}>Hide from farmers</button>
            <button type="button" className="secondary" disabled={busy} onClick={() => setAsking(false)}>Keep it</button>
          </div>
        </div>
      ) : (
        <div className="row">
          {photo.state === 'held' || photo.state === 'hidden' ? (
            <button type="button" className="secondary" disabled={busy} onClick={onShow}
              aria-label={`Show to farmers: ${what}`}>Show to farmers</button>
          ) : null}
          {photo.state === 'live' || photo.state === 'held' ? (
            <button type="button" className="secondary" disabled={busy} onClick={() => setAsking(true)}
              aria-label={`Hide from farmers: ${what}`}>Hide from farmers</button>
          ) : null}
        </div>
      )}
    </article>
  );
}

export function BagPhotos({ live }: { live: boolean }) {
  const [check, setCheck] = useState(false);
  const [photos, setPhotos] = useState<AdminBagPhoto[] | null>(null);
  const [more, setMore] = useState(false);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback((offset: number) => {
    setBusy(true); setMessage('');
    void fetchBagPhotos(check, offset).then((res) => {
      setBusy(false);
      if (!res.ok || !res.data) { setMessage(res.error ?? `Could not load bag photos (HTTP ${res.status})`); return; }
      const page = res.data;
      setMore(page.length === BAG_PAGE);
      setPhotos((prev) => {
        if (offset === 0 || !prev) return page;
        const seen = new Set(prev.map((b) => b.id));
        return [...prev, ...page.filter((b) => !seen.has(b.id))];
      });
    });
  }, [check]);
  useEffect(() => { if (live) load(0); }, [live, load]);

  const change = (id: string, call: Promise<AdminResult<AdminBagPhoto>>, done: string) => {
    setBusy(true); setMessage('');
    void call.then((res) => {
      setBusy(false);
      if (res.ok && res.data) {
        const next = res.data;
        setPhotos((prev) => (prev ?? []).map((b) => (b.id === id ? next : b)));
        setMessage(done);
      } else setMessage(res.error ?? `Not saved (HTTP ${res.status})`);
    });
  };

  return (
    <section aria-labelledby="bags-heading">
      <h2 id="bags-heading">Bag photos</h2>
      {!live ? <p className="empty">Log in with the admin phone and password to see bag photos.</p> : (
        <>
          <p className="hint">
            Taken by the shops. Company, batch and price are what the shop typed: compare them with the photo.
            A photo can&apos;t prove what is inside a bag.
          </p>
          <div className="row" style={{ marginBottom: 12 }}>
            <button type="button" className="secondary" onClick={() => load(0)} disabled={busy}>{busy ? 'Loading…' : 'Refresh'}</button>
            <label className="check"><input type="checkbox" checked={check} onChange={(e) => setCheck(e.target.checked)} /> Only photos to look at</label>
          </div>
          <p role="status" aria-live="polite">{message}</p>
          {photos && photos.length === 0 ? (
            <p className="empty">{check ? 'Nothing to look at right now.' : 'No shop has added a bag photo yet.'}</p>
          ) : null}
          <div className="grid">
            {(photos ?? []).map((photo) => (
              <BagPhotoCard key={`${photo.id}-${photo.state}`} photo={photo} busy={busy}
                onHide={(reason, note) => change(photo.id, hideBagPhoto(photo.id, reason, note),
                  `Farmers can't see the photo of ${photo.productName} at ${photo.shopName} any more.`)}
                onShow={() => change(photo.id, showBagPhoto(photo.id),
                  `Farmers can see the photo of ${photo.productName} at ${photo.shopName}.`)} />
            ))}
          </div>
          {more ? <button type="button" className="secondary" disabled={busy} onClick={() => load(photos?.length ?? 0)}>Load older photos</button> : null}
        </>
      )}
    </section>
  );
}
