# RythuLink delivery report

Built 2026-12-16; UI redesigned to v2, then polished to v3, the same day (see below). Nothing was bought, no external accounts created, no real
people messaged, nothing published. Demo logins: farmer `9000000020`, shop
`9000000000`, driver `9000000011`, admin `9000000099`, OTP `123456` (mock,
development/demo only).

## What works (ran it)

- **Backend** (FastAPI + async SQLAlchemy 2 + Alembic): OTP auth + JWT, role
  checks on every endpoint, full order state machine with driver-accepts-
  before-payment enforced, atomic stock reservation (no double-sell),
  timeouts releasing stock, MRP block, expired-authorisation shops hidden,
  subsidised pickup-only, urea availability-only, vehicle capacity check,
  pickup/driver codes + farmer delivery OTP, disputes, admin approvals/
  products/villages/fee rules/orders/audit log, rate limits, private upload
  storage, account deletion, forced-update version endpoint, payment adapter
  present and OFF. Seed: 12 products, 6 shops, 5 villages, 3 drivers,
  10 farmers. Live check: seed → uvicorn → `/health`, OTP request/verify,
  `/products`, OpenAPI (55 paths) all responded; `packages/api` client
  regenerated from OpenAPI. Alembic `upgrade head` ran on SQLite.
- **Farmer / Shop / Delivery apps** (Expo SDK 58, RN 0.88, Expo Router, TS
  strict): all screens in `docs/UX_FLOW.md`, English + Telugu with no
  hard-coded UI strings, one bottom primary action, ≥48dp targets, demo/
  offline seed mode, offline action queue, permissions only at point of need.
  Each app exported for web successfully and rendered.
- **Admin panel** (React + Vite): demo login, approvals, products/MRP,
  villages, fee rules, orders, disputes, audit log; production build passes.
- **Screenshots**: 86 PNGs in `screenshots/` — farmer 18, shop 13, delivery
  11 screens × English + Telugu at 360px, plus admin login + panel, and 3
  contact sheets in `screenshots/contact-sheets/`. Regenerated after the v2
  redesign with entrance animations settled (1.8s wait) and visually
  inspected; fixed button-text overflow, order/trip card name squeeze, and
  stat-card amount wrapping found in that pass. No cut-off/overlap in the
  final set.
- **Clean-copy start**: fresh copy without `node_modules`/`.venv`/`dist`,
  following README only: `pnpm install --frozen-lockfile` OK, backend venv +
  pip install + seed + pytest OK, admin `vite build` OK, farmer typecheck OK.

## UI v2 redesign (2026-12-16, after screenshot review)

Consumer-app polish with RythuLink's own agri identity (no third-party
branding copied). Palette "warm harvest": canvas `#FFFBF3`, warm `#FFF6E9`,
ink `#1A2E1F`, muted `#4F6152`, border `#F0E4D3`; farmer leaf-green gradient
`#0B5D2E → #0E7A38 → #17A34A`, shop teal `#065F56 → #087F6F → #0A9B84`,
delivery burnt-orange `#B93A0A → #C94F0C → #F06414`, admin
`#1E4634 → #256B4A → #2E8B5E`; turmeric amber `#FFB020`, coral `#FF6B35`,
six pastel tints for tiles/badges. Contrast is locked by tests
(`packages/ui/src/tokens.test.ts`): white on accents and both button stops
≥4.5:1, hero deep/mid ≥4.5:1 (bright stop ≥3:1, large display text only),
ink on canvas ~14:1, pastel/semantic pairs ≥4.5:1.

Shared components (`packages/ui`): gradient hero header with harvest circles,
overlapping pill search, category tiles, product cards with pastel visual +
MRP strike + ADD button morphing to a −qty+ stepper, shop cards, price tags,
floating bottom action bar with total, segmented control with sliding
indicator, spring toggle, animated progress stepper (fill line, pulsing
current step), dashed code ticket, stat cards, pulse dot, OTP boxes, language
cards, shimmer skeletons, slide-in notices/banners, staggered FadeInDown
entrances, spring press scale 0.97 + haptics. Reanimated transform/opacity
only, springs, `useReducedMotion` respected, no blur/big images. Icons are
MaterialCommunityIcons, always with labels. Added `expo-linear-gradient`
(SDK 58-aligned) and `@expo/vector-icons`; no other version drift.

Screens elevated: farmer home (gradient village header, search pill,
category tiles, promo banner, reorder card, nearby-shop rail, 2-column
product grid with ADD steppers, floating cart bar), product page (pastel
hero, urea/subsidised banners, shop comparison cards), cart/checkout
(segmented pickup/delivery, bill card with dashed separators, delivery-fee-
to-driver line), order tracking (animated stepper, driver-before-pay
reassurance banner, dashed pickup/delivery code ticket), login/language
(hero, language cards, OTP boxes), shop dashboard (stat cards, pulsing
new-order cards, stock cards with big steppers), delivery (earnings hero,
online toggle, trip offers with prominent earn amount), admin (same palette,
gradient topbar, pill tabs, card transitions, reduced-motion support).

Fixes from screenshot review: duplicate "Enter your mobile number" label
removed; shop home sound-alert is now a single button (confirmation notice
after tap); demo cart seeded in demo mode only (Neem Cake ×2 + Vermicompost
×1, ₹2,380) so cart/checkout show real items and totals — real mode still
starts empty; Telugu leftovers localised (product descriptions, today/
yesterday/AM/PM times, opening hours) via new EN+TE strings, no hard-coded
UI text. Business rules and backend untouched.

## UI v3 polish (2026-12-16, "push the UI polish even further")

Typography: Plus Jakarta Sans (Latin) + Noto Sans Telugu via expo-font /
@expo-google-fonts, weights 400/600/700/800 only, splash held until loaded
(3s safety timeout, graceful fallback). Every text element goes through
packages/ui `AppText`, which selects the Latin or Telugu family from the
active language + weight — Telugu renders in Noto Sans Telugu in the EN/TE
screenshots, no tofu. Admin uses Fontsource (variable Jakarta + Noto Telugu).

Illustrations (react-native-svg, `packages/ui/src/illustrations.tsx`):
bespoke product art per category (fertiliser bag, organic sack, seed packet,
spray bottle, sprayer) replacing all emoji visuals, SVG empty states,
harvest field-row motif in heroes, animated shop->village route with moving
driver dot on order tracking, animated 7-day bar charts (shop sales,
delivery earnings, admin orders + overview stat cards), order-placed success
overlay (spring check + confetti-lite, reduced-motion safe). App icons and
splash screens redesigned per app (bag+leaf / storefront / truck on the app
gradient, amber sun, field rows; `scripts/generate-icons.py`), app.json
splash/adaptive/notification colours updated to the v3 palette.

Navigation & motion: animated bottom tab bars (sliding active pill, labels,
bouncing badges) — farmer Home/Orders/Cart/Profile (cart badge), shop
Home/Orders/Stock/Profile (new-order badge), delivery Home/Trips/Earnings/
Profile (offer badge, new `/trips` route). Tabs show only on main routes and
stack below screen bottom actions; redundant bottom Home buttons removed.
Motion tokens in `tokens.motion`; Expo Router slide transitions; farmer-home
parallax/shrink hero; swipeable promo carousel with animated dots
(auto-advance pauses on interaction/reduced motion); pull-to-refresh;
add-to-cart toast + badge bounce; skeleton product grid.

Density & truncation: farmer home reordered (hero/search/categories/carousel
-> product grid -> reorder/nearby shops in the list footer) so products are
visible above the fold; stat values wrap instead of shrink-ellipsis (fixes
"Sales today ₹6,…" -> "₹6,200"); product-offer shop names no longer squeezed
by badges; segmented-control Telugu labels fit; savings-vs-MRP badges,
stock-level bars (amber/red when low), rating pills on shop cards.
Constraints kept: >=48dp targets, AA contrast (token tests green, extended
for font/motion tokens), EN+TE fit at 360px, icons+labels, no hard-coded
strings (new copy in i18n EN+TE), demo/offline mode, reduced motion.

Verification (v3): `turbo run typecheck lint test --force` **21/21 tasks**,
JS tests **33 passed** (ui 7 incl. contrast + font/motion tokens, api 5,
i18n 2, admin 13, farmer/shop/delivery 2 each); `expo export --platform web`
x3 exported; admin `vite build` OK; all **86 screenshots regenerated**
EN+TE at 360px + 3 contact sheets rebuilt and visually inspected (farmer
home/product/checkout/tracking EN+TE, shop home/stock, delivery
home/earnings, admin panel), with one density/truncation iteration applied
and re-shot. Backend untouched (v1's 18 pytest stand).

## Verification commands and results

| Command | Result |
|---|---|
| `cd backend && .venv/bin/pytest -q` | **18 passed** (states pickup+delivery, driver-before-pay, timeouts release stock, concurrent reservation/no-double-sell, MRP, role 403s, OTP, subsidised/urea, expired shop hidden, capacity, codes) |
| `turbo run typecheck lint test` (after v2, re-run after v3) | **21 successful, 21 total** |
| JS tests within the above | api 5, ui 7 (incl. palette contrast + font/motion tokens), i18n 2, admin 13, shop 2, delivery 2, farmer 2 = **33 passed** |
| `expo export --platform web` × 3 apps | all exported (re-run after v2 and v3); rendered in headless Chromium for screenshots |
| `vite build` (admin) | built OK |
| `alembic upgrade head` (SQLite) | OK |
| seed + uvicorn + curl health/OTP/products/OpenAPI | OK, 55 OpenAPI paths |
| clean-copy README start | OK (see above) |

## What is mocked

- SMS OTP (mock `123456` in development/demo; MSG91/Twilio keys in
  `.env.example`), push notifications (Expo push when tokens exist, mock
  logger otherwise), maps (Google Maps link-out; no Maps API key needed for
  v1), file storage (local private dir + signed-token download; S3 env
  documented), crash reporting (env documented, no SDK wired), payment
  adapter Razorpay Route / Cashfree Easy Split present but **OFF** (v1: UPI
  direct to shop, cash pickup, delivery fee direct to driver).
- Apps default to demo/offline seed data (`EXPO_PUBLIC_DEMO_MODE=1`); set
  `=0` + `EXPO_PUBLIC_API_URL` to use the real backend. Live order updates
  are 5s polling, not websockets.
- Icons/splash are generated brand marks (v3), still replaceable with final artwork. Privacy/terms/support text is
  draft. Telugu translations need native-speaker review. Shop/delivery
  register forms prefill demo values. Sound alert, camera picker, and
  forced-update paths are implemented but only exercised in demo mode.
- Redis worker: in-process fallback when `REDIS_URL` unset (tested path);
  Redis path authored, not run (no Redis/Docker here).

## Not tested on a real device / not run

- **No Android/iOS device or emulator** in this environment: apps were not
  run on a phone, EAS builds were not produced, Maestro flows in `maestro/`
  are written but **not run**. Screenshots are web exports at 360px, not
  native renders; native-only behaviour (notifications, location, image
  picker, haptics, FlashList/Reanimated performance on low-cost phones, slow
  3G) is unverified on hardware. In particular, v2/v3 animation smoothness/60fps
  is designed for (transform/opacity, springs) but **not measured on a real
  device**; screenshots show settled states, not motion.
- **Docker Compose not run** (no Docker on build machine): `docker-compose.yml`
  + Dockerfiles authored carefully; verify on a Docker host, including
  PostgreSQL+PostGIS and Redis paths (SQLite + haversine fallback is the
  tested path).
- No real SMS, push delivery, UPI payment, or store submission was attempted.

## Driver app logistics fixes (2026-12-19)

The 12 must-fix items from the driver app logistics review:

1. **Navigate to the farmer:** every delivery order stores a drop point
   (farmer's pin if the app sends `drop_lat/drop_lng`, else the village
   centre). The driver app opens Google Maps directions to the shop before
   pickup and to the drop point after, from server coordinates (no demo data).
2. **Real distance:** offers and trips carry `distance_km` (shop to drop).
3. **New-trip alert:** when a shop accepts a delivery order, approved,
   online drivers within `DRIVER_OFFER_RADIUS_KM` whose vehicle has room get a
   loud push (`sound`, Android channel `trips`). Offline drivers get no offers
   and can't accept; the radius applies to offers and accepts. The app also
   rings when a poll finds new offers while it is open.
   **Auto-assign (#49, off by default, `AUTO_ASSIGN_ENABLED=1`):** instead of
   alerting everyone at once, the trip is offered to one driver at a time,
   nearest home village to the shop first, then higher rating, then more free
   space. Only that driver sees and can accept it for
   `AUTO_ASSIGN_WINDOW_SECONDS` (default 60); they can pass
   (`POST /orders/{id}/driver-pass`). When they pass or the window ends it goes to the next
   driver at the next timeout tick (every 60 s in the web app's built-in loop,
   or `WORKER_INTERVAL_SECONDS` with the standalone worker), so one driver's
   turn can last up to the window plus one tick (about 2 minutes with the
   defaults). A window never runs past the trip's driver deadline. It then goes
   to the next driver, and after `AUTO_ASSIGN_MAX_DRIVERS` (default 3) offers, or when
   nobody fits, every eligible driver is alerted as before. A driver who hands
   a trip back is skipped for that round. The driver deadline and
   driver-accepts-before-pay are unchanged.
4. **Hand back / reassign:** `POST /orders/{id}/driver-release` (driver, with a
   reason) and `POST /admin/orders/{id}/release-driver` (admin button on the
   Orders tab). Allowed before pickup; a paid trip goes straight back to
   paid/ready when the next driver accepts, and is never auto-expired.
5. **Failed delivery and return:** "farmer not available" (optional spot
   photo) at the drop point, then after `RETURN_WAIT_MINUTES`
   `POST /orders/{id}/return-start` (state `returning`), then the shop taps
   "Confirm bags are back" (`POST /orders/{id}/confirm-return`, state
   `returned`, stock back on the shelf). Reports are now returned to the shop,
   farmer and admin and pushed to the shop owner and farmer. Who pays the fee
   for a failed trip is still a business decision (not changed).
6. **Bag check at pickup:** itemised tick list, the shop's bill photo, an
   optional loading photo, "bags don't match" report, and
   `POST /orders/{id}/loaded` (server checks the count). The app no longer
   marks a trip out for delivery by itself; it waits for the shop's code entry.
7. **Safe offline handover:** a handover saved offline shows "waiting to sync"
   and is never shown as delivered. Refused queued actions (wrong OTP, trip
   taken) now raise a warning instead of vanishing; the queue retries every
   20s and when the network returns, not only at launch.
8. **Delivery fee record:** `POST /orders/{id}/fee-received` with cash/UPI,
   any time after pickup; `/deliver` also takes `fee_method`.
9. **Capacity:** offers say whether the trip fits the vehicle's free capacity
   (total of active trips counted); the app greys out trips that don't fit.
10. **Clear errors:** trip taken, vehicle too small, not approved, go online,
    outside area, wrong code, too many tries, no network.
11. **Driver verification:** licence photo is really uploaded (`/uploads`),
    plus vehicle number, licence number + expiry and home village, all
    required by the server; admin can't approve an expired licence.
12. **Transport safety:** card with bill copy, rain cover (urea/DAP), vehicle
    load limit and the pesticide rule. Wording needs an agriculture advisor's
    check before launch.

New order states `returning` and `returned` are handled in all four apps.
Migration `0008_driver_logistics` adds the new columns (runs on deploy).

### Services and setup for these features

- **Push alerts (free):** Expo push service, no key. Needs a device build
  (`eas build -p android --profile preview` in `apps/delivery`) with the
  existing EAS project id, and FCM credentials uploaded once in EAS
  (expo.dev -> project -> Credentials -> Android -> FCM V1 service account
  key from a free Firebase project). Expo Go/web only get the in-app ring.
- **Maps (free):** Google Maps directions links; no API key.
- **Photo storage (needed before launch):** licence, bill, loading and
  spot photos use the R2/S3 storage added in PR #30. Until its `S3_*`
  variables are set in production, uploads sit on the container's disk and
  are lost when it restarts (see `cloudflare/README-cloudflare.md`).
- **Optional env:** `DRIVER_OFFER_RADIUS_KM` (default 25),
  `AUTO_ASSIGN_ENABLED` (default off), `AUTO_ASSIGN_WINDOW_SECONDS` (default 60),
  `AUTO_ASSIGN_MAX_DRIVERS` (default 3),
  `RETURN_WAIT_MINUTES` (default 10), and for the admin "Live trips" board
  `STUCK_PICKUP_MINUTES` (default 60) and `STUCK_DELIVERY_MINUTES` (default
  120). All are forwarded by the Cloudflare worker; set them under
  Worker -> Settings -> Variables to change them.

## Before launch checklist

Replace EAS project IDs, final icons/splash artwork if desired, support/grievance contacts, privacy/
terms; add real SMS/push/storage keys server-side; set `APP_ENV=production`,
strong `JWT_SECRET`, `EXPO_PUBLIC_DEMO_MODE=0`; verify compose stack +
backups/restore; native-speaker Telugu review; Play Store closed test
(12 testers × 14 days for new personal accounts — see README) or organisation
account; device QA on a low-cost Android phone.
