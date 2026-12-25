"""Event-driven phase 1/2 (#80/#82): transactional outbox + in-process relay.

Swiggy-style split inside one monolith: the request path stays synchronous
for anything money/stock-correct (auth, stock reservation, order state
transitions, driver accept, payment), and everything that is a *reaction*
(push notifications today) goes through domain events.

How it works:
- emit() writes an outbox row in the SAME DB transaction as the state
  change. Commit => event exists; rollback => no event. Never dual-write.
- relay_once() polls due events oldest-first (global autoincrement id, so
  per-order ordering holds), lease-claims one at a time
  (FOR UPDATE SKIP LOCKED on Postgres), dispatches to consumers, retries
  with exponential backoff, dead-letters after OUTBOX_MAX_ATTEMPTS.
- Consumers are idempotent: a processed_events row (consumer+event) is
  written in the same transaction as the consumer's own writes, so
  at-least-once delivery dedupes. One honest edge: if the process dies
  after Expo accepts a push but before that transaction commits, the
  retry can send that one push twice. No push is ever lost, though.
- Container sleep/cold start loses nothing: events sit in Postgres and
  the relay catches up on wake; an expired lease is reclaimed.

No Kafka/RabbitMQ/Redis: one instance, one DB. Broker adoption triggers
are documented in docs/ARCHITECTURE.md.
"""
import asyncio, json, logging, os, re
from datetime import datetime, timedelta, timezone
from sqlalchemy import select, exists, and_, or_, delete
from .farmer_alerts import PAY_ALERTS
from .models import Order, OutboxEvent, ProcessedEvent, Shop
from .services import alert_drivers, notify, order_weight, aware
from .auto_assign import offer_live, offer_next

log = logging.getLogger("rythulink.events")

MAX_ATTEMPTS = int(os.getenv("OUTBOX_MAX_ATTEMPTS", "5"))
LEASE_SECONDS = int(os.getenv("OUTBOX_LEASE_SECONDS", "120"))
POLL_SECONDS = float(os.getenv("OUTBOX_POLL_SECONDS", "5"))
# Done events (and their dedupe rows) are pruned after this many days (#81).
# Dead/pending events are never pruned: they still need action or delivery.
RETENTION_DAYS = int(os.getenv("OUTBOX_RETENTION_DAYS", "30"))

# A consumer exception can embed payload PII (phone, email, tokenised URL).
# last_error is stored, logged and shown in the admin DLQ view, so keep only
# the exception type + a short single-line message with those shapes removed
# (#153, split from #148).
_ERROR_REDACTIONS = (
    (re.compile(r"https?://\S+"), "[url]"),
    (re.compile(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+"), "[email]"),
    # Phone/licence-like runs: 7+ digits, allowing spaces/dashes/+ between.
    (re.compile(r"\+?\d[\d -]{5,}\d"), "[number]"),
)

def safe_error_text(text):
    """Redacted, single-line, capped error text safe to store and display."""
    if not text:
        return None
    out = str(text).splitlines()[0].strip()
    for pattern, replacement in _ERROR_REDACTIONS:
        out = pattern.sub(replacement, out)
    return out[:200]

# Versioned event catalogue. Add fields to payloads freely; never rename
# or repurpose a field inside a version — bump to .v2 instead.
ORDER_EVENTS = {
    "requested": "order.placed.v1",
    "accepted": "order.accepted.v1",
    "rejected": "order.rejected.v1",
    "awaiting_driver": "order.awaiting_driver.v1",
    "awaiting_payment": "order.awaiting_payment.v1",
    "paid": "order.payment_confirmed.v1",
    "ready": "order.ready.v1",
    "collected": "order.collected.v1",
    "out_for_delivery": "order.out_for_delivery.v1",
    "delivered": "order.delivered.v1",
    "cancelled": "order.cancelled.v1",
    "expired": "order.expired.v1",
    "disputed": "order.disputed.v1",
    "returning": "order.returning.v1",
    "returned": "order.returned.v1",
}
# Also emitted without a state change (#710): order.payment_refused.v1,
# order.refund_given.v1, order.refund_received.v1, order.refund_not_received.v1.


def note(user_id, title, body="", order_id=None, **kw):
    """One notification instruction carried in an event payload. Recipients
    are decided at emit time (in the state-change transaction); the push
    token is looked up fresh at consume time."""
    return {"user_id": user_id, "title": title, "body": body,
            "order_id": order_id, **kw}


async def emit(session, event_type, aggregate_type, aggregate_id,
               payload=None, notifications=None, correlation_id=None):
    """Write a domain event to the outbox. MUST be called inside the same
    transaction as the state change it describes; caller commits."""
    body = dict(payload or {})
    if notifications:
        body["notifications"] = [n for n in notifications if n and n.get("user_id")]
    ev = OutboxEvent(
        event_type=event_type, aggregate_type=aggregate_type,
        aggregate_id=str(aggregate_id),
        correlation_id=correlation_id or str(aggregate_id),
        payload=json.dumps(body))
    session.add(ev)
    return ev


async def emit_order(session, order, event_type, notifications=None, **payload):
    return await emit(
        session, event_type, "order", order.id,
        payload={"order_id": order.id, "state": order.state,
                 "fulfilment": order.fulfilment, "shop_id": order.shop_id,
                 "farmer_id": order.farmer_id, "driver_id": order.driver_id,
                 **payload},
        notifications=notifications)


async def emit_trip_offered(session, order, exclude_driver_id=None):
    """trip.offered.v1 (#82): emitted in the same transaction that puts
    the order into awaiting_driver (shop accept, driver/admin release).
    Payload is ids + load only — no farmer PII; eligibility (online,
    radius, capacity, own-order) is decided by the consumer at consume
    time, not frozen at emit time."""
    return await emit(
        session, "trip.offered.v1", "order", order.id,
        payload={"order_id": order.id, "shop_id": order.shop_id,
                 "bags": sum(i.qty for i in order.items),
                 "weight_kg": order_weight(order),
                 "exclude_driver_id": exclude_driver_id})


# ---- consumers -----------------------------------------------------------

async def notifications_consumer(session, event, payload):
    """Phase-1 consumer: Expo push + Notification row per instruction.
    Runs in the relay, never in a request or a state-change transaction."""
    for n in payload.get("notifications", []):
        if n.get("msg") in PAY_ALERTS:
            # The relay catches up after a sleep: "pay by 5:40" must not
            # arrive once the farmer has paid or the order moved on (#711).
            order = await session.get(Order, n.get("order_id"))
            if order is None or order.state != "awaiting_payment" or order.payment_declared: continue
        await notify(session, n["user_id"], n["title"], n.get("body", ""),
                     n.get("order_id"), sound=n.get("sound"),
                     channel_id=n.get("channel_id"), kind=n.get("kind"),
                     msg=n.get("msg"), params=n.get("params"))


async def driver_offers_consumer(session, event, payload):
    """Phase-2 consumer (#82): fan a trip.offered.v1 out to eligible
    drivers (approved, online, within radius, capacity incl. current
    load, not the farmer, not the driver who just released) as one
    batched loud push. A stale offer — order taken, cancelled, switched
    to pickup, or past its driver deadline by consume time — is skipped
    silently: alerting drivers to a trip that no longer exists is worse
    than no alert. Idempotent via processed_events like notifications."""
    order = await session.get(Order, payload.get("order_id"))
    if order is None or order.state != "awaiting_driver" or order.driver_id:
        return
    if order.driver_deadline and aware(order.driver_deadline) <= datetime.now(timezone.utc):
        return
    shop = await session.get(Shop, order.shop_id)
    if offer_live(order):
        return  # already held for one driver (#49); the worker moves it on
    # Auto-assign (#49) offers it to one driver first; when off (default)
    # this alerts every eligible driver at once, exactly as before.
    await offer_next(session, order, shop,
                     exclude_driver_id=payload.get("exclude_driver_id"))


CONSUMERS = {"notifications": notifications_consumer,
             "driver_offers": driver_offers_consumer}
# Consumers that only handle specific event types; absent = all events.
CONSUMER_EVENT_TYPES = {"driver_offers": {"trip.offered.v1"}}


# ---- relay ---------------------------------------------------------------

def _due(now):
    return or_(
        and_(OutboxEvent.status == "pending", OutboxEvent.next_attempt_at <= now),
        # Crash/sleep mid-dispatch: lease expired => reclaim.
        and_(OutboxEvent.status == "processing", OutboxEvent.lease_until <= now))


async def _claim_next(maker, now, exclude_ids):
    """Lease-claim the oldest due event whose aggregate has no earlier
    unfinished event (per-order ordering; dead-lettered events do not
    block their aggregate). Returns the event snapshot or None."""
    async with maker() as session:
        stmt = (select(OutboxEvent).where(_due(now))
                .order_by(OutboxEvent.id).limit(50))
        if exclude_ids:
            stmt = stmt.where(OutboxEvent.id.notin_(exclude_ids))
        if session.bind.dialect.name == "postgresql":
            stmt = stmt.with_for_update(skip_locked=True)
        candidates = (await session.execute(stmt)).scalars().all()
        for ev in candidates:
            earlier = (await session.execute(select(exists().where(
                OutboxEvent.aggregate_type == ev.aggregate_type,
                OutboxEvent.aggregate_id == ev.aggregate_id,
                OutboxEvent.id < ev.id,
                OutboxEvent.status.in_(("pending", "processing")))))).scalar()
            if earlier:
                continue
            ev.status = "processing"
            ev.lease_until = now + timedelta(seconds=LEASE_SECONDS)
            await session.commit()
            return {"id": ev.id, "event_id": ev.event_id,
                    "event_type": ev.event_type, "payload": ev.payload,
                    "attempts": ev.attempts}
        return None


async def _run_consumers(maker, snap, consumers):
    payload = json.loads(snap["payload"] or "{}")
    for name, consumer in consumers.items():
        types = CONSUMER_EVENT_TYPES.get(name)
        if types is not None and snap["event_type"] not in types:
            continue  # not this consumer's event: no processed row
        async with maker() as session:
            seen = (await session.execute(select(ProcessedEvent).where(
                ProcessedEvent.consumer_name == name,
                ProcessedEvent.event_id == snap["event_id"]))).scalars().first()
            if seen:
                continue  # duplicate delivery: already applied
            await consumer(session, snap, payload)
            session.add(ProcessedEvent(consumer_name=name,
                                       event_id=snap["event_id"]))
            await session.commit()


async def _finish(maker, snap, now, error=None):
    async with maker() as session:
        ev = await session.get(OutboxEvent, snap["id"])
        if ev is None or ev.status == "done":
            return "done"
        if error is None:
            ev.status = "done"; ev.processed_at = now
            ev.lease_until = None; ev.last_error = None
            await session.commit()
            return "done"
        ev.attempts += 1
        ev.last_error = safe_error_text(f"{type(error).__name__}: {error}")
        ev.lease_until = None
        if ev.attempts >= MAX_ATTEMPTS:
            ev.status = "dead"
            await session.commit()
            log.error("outbox event %s (%s) dead-lettered after %s attempts: %s",
                      ev.event_id, ev.event_type, ev.attempts, ev.last_error)
            return "dead"
        ev.status = "pending"
        ev.next_attempt_at = now + timedelta(
            seconds=min(300, 5 * 2 ** ev.attempts))
        await session.commit()
        return "retried"


async def relay_once(maker, limit=50, now=None, consumers=None):
    """Dispatch up to `limit` due events. Testable; commits per event.
    Returns counts {done, retried, dead}."""
    now = aware(now) or datetime.now(timezone.utc)
    consumers = consumers if consumers is not None else CONSUMERS
    counts = {"done": 0, "retried": 0, "dead": 0}
    attempted = set()
    for _ in range(limit):
        snap = await _claim_next(maker, now, attempted)
        if snap is None:
            break
        attempted.add(snap["id"])
        try:
            await _run_consumers(maker, snap, consumers)
        except Exception as e:  # consumer failure: retry/DLQ, never lose
            counts[await _finish(maker, snap, now, error=e)] += 1
        else:
            counts[await _finish(maker, snap, now)] += 1
    return counts


async def prune_done_events(maker, now=None, retention_days=None, limit=1000):
    """Retention (#81): delete `done` events older than the retention window
    plus their processed_events dedupe rows, in one bounded batch. Dead and
    pending/processing events are never touched. Returns rows deleted."""
    now = aware(now) or datetime.now(timezone.utc)
    days = RETENTION_DAYS if retention_days is None else retention_days
    cutoff = now - timedelta(days=days)
    async with maker() as session:
        rows = (await session.execute(
            select(OutboxEvent.id, OutboxEvent.event_id).where(
                OutboxEvent.status == "done",
                OutboxEvent.processed_at <= cutoff)
            .order_by(OutboxEvent.id).limit(limit))).all()
        if not rows:
            return 0
        await session.execute(delete(ProcessedEvent).where(
            ProcessedEvent.event_id.in_([r.event_id for r in rows])))
        await session.execute(delete(OutboxEvent).where(
            OutboxEvent.id.in_([r.id for r in rows])))
        await session.commit()
        return len(rows)


async def relay_loop(maker):
    """Background relay for the API process / worker. Catch-up on wake is
    automatic: first poll drains everything that queued during sleep."""
    last_prune = None
    while True:
        try:
            counts = await relay_once(maker)
            if any(counts.values()):
                log.info("outbox relay: %s", counts)
            at = datetime.now(timezone.utc)
            if last_prune is None or at - last_prune >= timedelta(hours=1):
                last_prune = at
                pruned = await prune_done_events(maker, now=at)
                if pruned:
                    log.info("outbox retention: pruned %s done events", pruned)
        except asyncio.CancelledError:
            raise
        except Exception:
            log.exception("outbox relay failed; retrying")
        await asyncio.sleep(POLL_SECONDS)
