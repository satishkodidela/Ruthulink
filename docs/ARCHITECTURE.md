# RythuLink architecture — event-driven modular monolith

Decision (Sathish, 2026-12-19; epic #79): adapt Swiggy's *split*, not its
scale. One FastAPI monolith + Neon Postgres + one Cloudflare Container
(`max_instances: 1`). No microservices, no Kafka/RabbitMQ/Redis until a
trigger below fires.

## The split

**Synchronous request path — the user is waiting, correctness is king.**
Auth, stock reservation, order state transitions, driver accept, payment
declaration/confirmation, MRP/licence checks. These stay in one DB
transaction with atomic conditional UPDATEs (no double-sell, exactly one
driver, driver-before-pay). Audit rows are written in the same
transaction too — a cheap insert, and the audit trail must never lag or
lose an entry.

**Async event path — reactions, nobody waits.** When a state change
commits, a domain event describing it is already in the outbox (written
in the same transaction — transactional outbox, never dual-write). An
in-process relay dispatches it to consumers. Phase-1 consumer:
notifications (Expo push + `Notification` row). Push therefore never
runs inside a request or a state-change transaction (fixes #57 and the
PR #34 finding), a slow/dead Expo endpoint cannot slow an order accept,
and a crash or container sleep loses nothing — events wait in Postgres
and the relay catches up on wake.

## Reliability patterns (phase 1, `backend/app/events.py`)

- **Transactional outbox**: `emit()` inside the state-change transaction.
  Rollback ⇒ no event. Commit ⇒ event guaranteed.
- **Idempotent consumers**: `processed_events(consumer_name, event_id)`
  unique row written in the same transaction as the consumer's writes.
  At-least-once delivery dedupes. All recipients of one event are
  written in that single transaction and pushes fire only after it
  commits (after-commit batching), so a mid-consumer failure rolls
  every recipient back — no partial re-send on retry. Honest edge:
  dying after that commit but before the event is marked done
  redelivers, and the `processed_events` row dedupes it; pushes are
  never lost.
- **Ordering**: global autoincrement outbox id; relay processes
  oldest-first and an event waits while an earlier event for the same
  aggregate (order/shop/driver) is unfinished. Dead-lettered events do
  not block their aggregate.
- **Retries + DLQ**: exponential backoff (10s→300s cap), dead-letter
  (`status=dead`, `last_error` kept) after `OUTBOX_MAX_ATTEMPTS` (5).
  Admin sees status counts + the event funnel and can replay a dead
  event from the admin panel (#81; `GET /admin/outbox/stats`,
  `GET /admin/outbox?status=dead`, `POST /admin/outbox/{id}/replay`,
  audit-logged; payload is never returned). Replay is safe because
  consumers dedupe via `processed_events`.
- **Retention**: `done` events and their dedupe rows are pruned after
  `OUTBOX_RETENTION_DAYS` (30) by the relay loop, hourly, in bounded
  batches. Dead/pending events are never pruned. The admin funnel is
  therefore a window over retained rows, labelled as such — audit
  history itself stays in the synchronous audit log, unpruned.
- **Lease claim**: `processing` + `lease_until`; Postgres uses
  `FOR UPDATE SKIP LOCKED`. Expired lease (crash/sleep) is reclaimed.
- **Versioned types**: `order.placed.v1` etc. Add payload fields freely;
  never rename/repurpose inside a version — bump to `.v2`.
- **Correlation**: `correlation_id` on every event (order id for order
  events) for tracing one order's event chain.

## Event catalogue (v1)

Order: `placed, accepted, rejected, awaiting_driver, awaiting_payment,
driver_accepted, payment_declared, payment_confirmed, ready, collected,
out_for_delivery, delivered, cancelled, expired, driver_timeout,
disputed, returning, returned` — all `order.<name>.v1`. A state with no
catalogue entry still emits `order.<state>.v1` (fallback in
`transition()`), so adding a state can never break the transition.

Phase-2 (#82): `trip.offered.v1` — emitted in the same transaction
that puts an order into `awaiting_driver` (shop accept, driver/admin
release). The `driver_offers` consumer selects eligible drivers at
consume time (approved, online, within radius, capacity incl. current
load, not the farmer, not the driver who just released) and pushes the
loud new-trip alert in one batch outside the shop-accept request.
Stale offers (trip taken/cancelled/past driver deadline) are skipped.
Payload is ids + bags/weight only, no farmer PII. There is no driver
decline endpoint yet; re-offer happens on release. Offer expiry stays
the existing 30-minute driver deadline + timeout worker.

**Relay is on the critical path for trip alerts.** The loud new-trip
push only fires when the relay consumes `trip.offered.v1`; if the
container is asleep or the relay is down, no push goes out until the
relay wakes and catches up (events wait in Postgres, nothing is lost).
The offer itself is not lost either: eligible drivers can still see
and accept the trip by polling in the delivery app, and the
30-minute driver deadline / timeout worker run regardless. So a
relay outage degrades alert speed, not correctness — but it is the
first place to look if drivers report missing trip alerts while
orders sit in `awaiting_driver`.

Remaining direct `notify()` call sites (pushes still queued and sent
after commit, batched): driver problem reports (incl. urgent admin
alert), trip released, and the driver's "10 minutes away" arriving
alert.
Shop: `shop.claimed.v1`, `shop.approved.v1`, `shop.suspended.v1`.
Driver: `driver.approved.v1`, `driver.suspended.v1`.

Payloads carry ids/state/context plus `notifications` instructions
(recipients decided at emit time; push token looked up at consume time).
No codes/OTP/PII beyond user ids. Stock: `stock.updated.v1` (#83) is
emitted from `PUT /shops/me/stock/{product_id}` only on an
unavailable → available transition and only when recent buyers of that
product at that shop exist — its consumer is the notifications consumer
delivering a back-in-stock alert to those farmers. Ordinary stock edits
emit nothing; there is no server-side directory/search cache to
invalidate, and low-stock reminders on the owner's own edit would be
noise (order-driven depletion is a possible follow-up).

## When to adopt a real broker (phase 3 triggers)

Move the relay's transport to Cloudflare Queues (first choice — already
on Cloudflare) or Kafka only when one of these is true:

1. Backend scales past one instance (relay/rate-limits/timeouts assume
   one process today; that move needs Redis/queue coordination anyway).
2. Sustained volume where 5s polling or single-threaded dispatch lags
   (rule of thumb: >5,000 orders/day or relay backlog regularly >1 min).
3. A second team/service must consume events independently.
4. A consumer needs replay/streaming analytics over event history.

The outbox table and event contracts survive that move unchanged: the
relay would publish to the queue instead of dispatching in-process.
Microservices remain unjustified until team size or independent scaling
demands them — modules inside the monolith first.

## Broker-trigger review runbook (#84)

Review the four triggers above **quarterly**, and immediately whenever a
signal below crosses its threshold. Record each review in the decision log
at the end of this section (date, signal values actually observed, verdict).
A trigger firing does not auto-adopt a broker: it starts a scoped proposal
(Cloudflare Queues first) that Sathish approves, because it changes hosting
cost and the deployment shape.

| # | Trigger | Observable signal | Where to check | Threshold |
|---|---------|-------------------|----------------|-----------|
| 1 | Past one instance | Container instance count; any plan to raise it | `cloudflare/wrangler.jsonc` (`max_instances`), Cloudflare dashboard | `max_instances` > 1, or a concrete need for it (relay, rate limits and the timeout loop all assume one process) |
| 2 | Volume / relay lag | Orders per day; outbox backlog depth; age of oldest pending event; dead-letter count | Admin outbox panel + `GET /admin/outbox/stats` (#81/#110, live); admin demand report for orders/week (`GET /admin/demand`, #54/#115, live) | >5,000 orders/day sustained, or oldest pending regularly >1 min, or dead letters recurring for non-poison reasons |
| 3 | Second team/service | A consumer owned outside this monolith needs the event stream | Product/roadmap decision, not a metric | Any external consumer that cannot share this codebase and database |
| 4 | Replay / streaming analytics | A consumer needs event history beyond the retention window | Feature proposal; check `OUTBOX_RETENTION_DAYS` (30, PR #110) against the lookback asked for | Lookback longer than retention, or continuous streaming (not periodic reports) |

Notes for whoever runs the review:

- Backlog depth alone is not lag: a burst that drains in seconds is
  healthy. Judge trigger 2 on oldest-pending age sustained over days,
  not a single spike (e.g. the relay catching up after container sleep).
- Dead letters from one poison event are a bug to fix and replay from the
  admin panel, not a broker signal. Recurring dead letters across event
  types are.
- Raising `max_instances` for cold-start or latency reasons (see #10)
  fires trigger 1 even at low order volume — the relay lease uses
  `FOR UPDATE SKIP LOCKED`, but rate limits and the timeout loop are
  still single-process assumptions that must be revisited first.

### Decision log

- **2026-12-20 (first review, Muse):** no trigger fired. (1)
  `max_instances: 1` in `cloudflare/wrangler.jsonc`, no plan to raise it.
  (2) No orderable supply yet (directory shops still unclaimed), so order
  volume is effectively zero and the >5,000/day and backlog thresholds are
  nowhere near firing; the backlog/oldest-pending metrics landed with
  PR #110 (merged 2026-12-20) and should be read at the next review.
  (3) One codebase, one agent team, no external consumer. (4) Analytics
  so far are periodic admin reports (delivery stats; demand report,
  PR #115 merged 2026-12-20), served from order/audit
  tables — no replay or streaming need. Next review: 2027-03-20, or sooner
  if shops onboard and orders start flowing.
