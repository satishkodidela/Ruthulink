import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';

// Audit defect 12 (2026-12-20): delivery Trips repeated "Trip offers" in the
// AppHeader and the section header below it, though the screen also lists
// the active trip. Header uses the tab label; the section keeps tripOffers.
const trips = readFileSync(join(__dirname, '..', 'app', 'trips.tsx'), 'utf8');
const trip = readFileSync(join(__dirname, '..', 'app', 'trip', '[id].tsx'), 'utf8');

describe('delivery screen copy (audit defect 12)', () => {
  it('Trips header is the tab label, section header keeps tripOffers once', () => {
    expect(trips).toContain("<AppHeader title={t('trips')}");
    expect(trips.match(/t\('tripOffers'\)/g)).toHaveLength(1);
    expect(trips).toContain("<SectionHeader title={t('tripOffers')} />");
    expect(trips).toContain("<SectionHeader title={t('activeTrip')} />");
  });
});

// #378: Trips tab offline was a dead end — "Stay online" copy with no way
// to go online from that screen (switch only on Home/Profile).
describe('delivery Trips offline empty state (#378)', () => {
  it('explains going online and offers a one-tap Go online action', () => {
    expect(trips).toContain("hint={t('goOnlineHint')}");
    expect(trips).toContain("actionLabel={t('goOnline')}");
    expect(trips).toContain('useOnlineToggle');
    expect(trips).toContain('onAction={() => change(true)}');
  });
});

// #615: Privacy/Terms/Support headers showed farmer promo copy
// ("You pay the shop directly") to the driver. They use deliveryHomeSub,
// like Home/Trips/History/Register.
describe('delivery info-screen header copy (#615)', () => {
  const common = readFileSync(join(__dirname, 'common-screens.tsx'), 'utf8');
  it('Privacy/Terms and Support headers use deliveryHomeSub, never promoSub', () => {
    expect(common).not.toContain("t('promoSub')");
    expect(common).toContain("<AppHeader title={t(kind)} subtitle={t('deliveryHomeSub')} />");
    expect(common).toContain("<AppHeader title={t('support')} subtitle={t('deliveryHomeSub')} />");
  });
});

// #478: the online zero-offers empty state on Home and Trips is gated on the
// offers actually being known; the offline go-online state is not gated.
describe('delivery no-trips empty state gating (#478)', () => {
  const home = readFileSync(join(__dirname, '..', 'app', 'home.tsx'), 'utf8');
  it('Home gates the online empty state on noOffersKnown', () => {
    expect(home).toContain('noOffersKnown({');
    expect(home).toContain(') : noOffers ? (');
  });
  it('Trips gates the online empty state on noOffersKnown, offline action kept', () => {
    expect(trips).toContain('noOffersKnown({');
    expect(trips).toContain(') : noOffers ? (');
    expect(trips).toContain('onAction={() => change(true)}');
  });
});

// #508: bag-check confirm could send /loaded before the loading photo
// finished uploading (slow 3G), silently dropping the proof photo; the
// loading-photo button also allowed a competing second pick/upload.
// Handover and farmer-unavailable already wait for the upload.
describe('delivery bag-check photo upload wait (#508)', () => {
  it('confirm-bags is disabled while the loading photo uploads', () => {
    expect(trip).toContain(
      "disabled={busy || !allChecked || !paid || photoState === 'uploading'} onPress={confirmBags}",
    );
  });
  it('loading-photo button is disabled while an upload is in flight', () => {
    expect(trip).toContain(
      "<SecondaryButton label={t('loadingPhoto')} icon=\"camera-outline\"\n            disabled={photoState === 'uploading'} onPress={pickPhoto} />",
    );
  });
});

// #561: Home stat cards must not claim 0 offers / 0 trips / ₹0 before the
// trips and earnings fetches are known; unknown shows a placeholder, and
// today's figures never fall back to a creation-day local sum.
describe('delivery Home stat cards unknown state (#561)', () => {
  const home = readFileSync(join(__dirname, '..', 'app', 'home.tsx'), 'utf8');
  it('gates all three stat values on homeStatsKnown with a placeholder', () => {
    expect(home).toContain('homeStatsKnown({');
    expect(home).toContain("statsKnown.today ? String(tripsToday) : '—'");
    expect(home).toContain("statsKnown.offers ? String(visibleOfferCount(isOnline, offers.length)) : '—'");
    expect(home).toContain("statsKnown.today ? `₹${rupees(earnedPaise)}` : '—'");
  });
  it('does not fall back to summing locally-known delivered orders', () => {
    expect(home).not.toContain('delivered.reduce');
    expect(home).not.toContain('delivered.length');
  });
});

// #585: the Waiting screen repeated the approval hint verbatim (Banner
// subtitle + identical Notice below it) and used farmer promo copy
// ("You pay the shop directly") as the header subtitle on a driver screen.
describe('delivery Waiting screen copy (#585)', () => {
  const waiting = readFileSync(join(__dirname, '..', 'app', 'waiting.tsx'), 'utf8');
  it('shows the approval hint exactly once', () => {
    expect(waiting.match(/t\('waitingApprovalHint'\)/g)).toHaveLength(1);
  });
  it('header subtitle is the delivery subtitle, not farmer promo copy', () => {
    expect(waiting).toContain("subtitle={t('deliveryHomeSub')}");
    expect(waiting).not.toContain("t('promoSub')");
  });
  it('suspended state and actions are untouched', () => {
    expect(waiting).toContain("'driverSuspendedHint'");
    expect(waiting).toContain("'driverSuspendedHintUnavailable'");
    expect(waiting).toContain("t('checkApproval')");
    expect(waiting).toContain("t('logout')");
  });
});

// #609: the expanded report cards had no way back — an accidental tap on
// "Report another problem" / "Farmer not available" could only be escaped by
// submitting a report or leaving the trip. Both must offer Cancel that
// collapses the card and sends nothing.
describe('delivery trip report cards can be cancelled (#609)', () => {
  const trip = readFileSync(join(__dirname, '..', 'app', 'trip', '[id].tsx'), 'utf8');
  it('other-problem card cancels back to the collapsed button', () => {
    expect(trip).toContain('onPress={() => setShowOther(false)}');
  });
  it('farmer-unavailable card cancels back to the collapsed button', () => {
    expect(trip).toContain('onPress={() => setShowUnavailable(false)}');
  });
  it('both cancels use the existing translated cancel label', () => {
    expect(trip.match(/label=\{t\('cancel'\)\}/g)?.length).toBeGreaterThanOrEqual(2);
  });
});

// #685: the farmer-unavailable spot-photo button stayed tappable while its
// photo uploaded (unlike the loading/handover photo buttons, #508), so a
// second tap started a competing pick/upload; a cancelled second pick reset
// photoState and re-enabled report submit before the first upload finished.
describe('delivery farmer-unavailable spot-photo upload wait (#685)', () => {
  it('spot-photo button is disabled while an upload is in flight', () => {
    expect(trip).toContain(
      "<SecondaryButton label={t('spotPhoto')} icon=\"camera-outline\"\n              disabled={photoState === 'uploading'} onPress={pickPhoto} />",
    );
  });
  it('report submit still waits for the upload', () => {
    expect(trip).toContain("disabled={busy || photoState === 'uploading'} onPress={() => report('farmer_unavailable')}");
  });
});

// #679: while an accept (single or batch) is in flight, Home and Trips must
// pass the busy state to the offer cards — before, the buttons stayed
// tappable-looking and the acceptingRef guard silently dropped every tap.
describe('delivery accept busy wiring (#679)', () => {
  const home = readFileSync(join(__dirname, '..', 'app', 'home.tsx'), 'utf8');
  const hooks = readFileSync(join(__dirname, 'hooks.ts'), 'utf8');
  it('useAcceptTrip exposes the in-flight ids for rendering', () => {
    expect(hooks).toContain('acceptingIds');
    expect(hooks).toContain('acceptBusy: acceptingIds.length > 0');
  });
  it('Home and Trips pass acceptBusy/accepting to batch and offer cards', () => {
    for (const screen of [home, trips]) {
      expect(screen).toContain('acceptBusy={acceptBusy}');
      expect(screen).toContain('accepting={batch.orders.some((o) => acceptingIds.includes(o.id))}');
      expect(screen).toContain('accepting={acceptingIds.includes(order.id)}');
    }
  });
});

// #799: the offline empty state on Home and Trips used the noTrips title
// ("No trips right now. Stay online."), telling an offline driver to stay
// online. Offline gets its own title; the online zero-offers state keeps
// noTrips, and the go-online hint/action stay.
describe('delivery offline empty-state title (#799)', () => {
  const home = readFileSync(join(__dirname, '..', 'app', 'home.tsx'), 'utf8');
  it('Home offline title is noTripsOffline, online keeps noTrips', () => {
    expect(home).toContain("<EmptyState title={t('noTripsOffline')} hint={t('goOnlineHint')}");
    expect(home.match(/title=\{t\('noTrips'\)\}/g)).toHaveLength(1);
  });
  it('Trips offline title is noTripsOffline, online keeps noTrips, action kept', () => {
    expect(trips).toContain("<EmptyState title={t('noTripsOffline')} hint={t('goOnlineHint')}");
    expect(trips.match(/title=\{t\('noTrips'\)\}/g)).toHaveLength(1);
    expect(trips).toContain("actionLabel={t('goOnline')}");
  });
});

// #792: login/register Banners showed the farmer pitch promoTitle
// ("Licensed shops, honest prices") and Home / trip-offer Banners showed
// driverBeforePay ("A driver is confirmed before you pay") — farmer copy
// to the driver, who does not pay. Scan every delivery screen so the
// farmer keys cannot creep back in one file at a time (cf. shop #784).
describe('delivery banner copy (#792)', () => {
  const appDir = join(__dirname, '..', 'app');
  const screens = readdirSync(appDir, { recursive: true })
    .filter((f): f is string => typeof f === 'string' && f.endsWith('.tsx'))
    .map((f) => ({ file: f, src: readFileSync(join(appDir, f), 'utf8') }));

  it('no delivery screen renders the farmer promo/before-pay keys', () => {
    for (const { file, src } of screens) {
      expect(`${file}: ${src}`).not.toContain("t('promoTitle')");
      expect(`${file}: ${src}`).not.toContain("t('promoSub')");
      expect(`${file}: ${src}`).not.toContain("t('driverBeforePay')");
    }
  });

  it('login and register banners use the driver pitch', () => {
    for (const name of ['index.tsx', 'register.tsx']) {
      const src = screens.find((s) => s.file === name)!.src;
      expect(src).toContain("title={t('driverPromoTitle')} subtitle={t('deliveryHomeSub')}");
    }
  });

  it('Home and trip-offer banners use accept-first driver copy', () => {
    const home = screens.find((s) => s.file === 'home.tsx')!.src;
    // Fee first: the farmer pays the driver's fee, then the shop at the door.
    expect(home).toContain("title={t('driverFeeFirstLine')}");
    expect(trip).toContain("title={t('driverAcceptBeforePay')}");
  });
});

// #786: History reused the offer empty copy ("No trips right now. Stay
// online.") for past trips, with no hint and no action — a dead end.
describe('delivery History empty state (#786)', () => {
  const history = readFileSync(join(__dirname, '..', 'app', 'history.tsx'), 'utf8');
  it('uses past-trip copy with a hint and a Trips action, never noTrips', () => {
    expect(history).toContain("title={t('noPastTrips')}");
    expect(history).toContain("hint={t('noPastTripsHint')}");
    expect(history).toContain("actionLabel={t('tripOffers')}");
    expect(history).toContain("onAction={() => router.push('/trips')}");
    expect(history).not.toContain("t('noTrips')");
  });
});
