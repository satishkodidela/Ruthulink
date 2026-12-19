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

Phase-1 exception — direct `notify()` call sites that are not order
state changes stay direct for now (their pushes are still queued and
sent after commit, batched): new-trip driver alert, driver problem
reports (incl. urgent admin alert), trip released, and the driver's
"10 minutes away" arriving alert. Moving them to events is a phase-2
cleanup once their consumers exist.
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
