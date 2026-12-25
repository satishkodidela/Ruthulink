"""Timer + outbox-relay worker: shop accept 30min (opening hours), driver 30min -> offer
pickup/cancel flag, UPI pay 60min. Expiry releases reserved stock.
Run: python -m app.worker  (Redis if REDIS_URL set, else in-process loop)."""
import asyncio, logging, os
from datetime import datetime, timedelta, timezone
from sqlalchemy import select, update
from .config import settings
from .db import SessionLocal, init_db
from .door_payment import fee_first
from .models import Dispute, Driver, Order, Shop
from .services import release_stock, audit, aware
from .events import emit_order, note, relay_once
from .auto_assign import offer_next
from .farmer_alerts import farmer_note
from .trade_alerts import trade_note

log = logging.getLogger("rythulink.worker")

async def _claim(session, o, *conditions, **values):
    """Atomic conditional UPDATE, same pattern as routes.claim_state (#241):
    the worker acts on a snapshot, so a concurrent accept / payment
    declaration / driver-accept / cancel that committed in between must win.
    Returns False when the row no longer matches; caller then skips stock
    release, audit, event and notification for that order."""
    table = Order.__table__
    res = await session.execute(
        update(table).where(table.c.id == o.id, *conditions)
        .values(**values).execution_options(synchronize_session=False))
    if res.rowcount != 1:
        return False
    for k, v in values.items():
        setattr(o, k, v)
    return True

# A UPI payment the shop has neither confirmed nor refused this long after the
# deadline goes to an admin (#710). Cash is paid at the counter, so it waits.
UNCHECKED_PAYMENT_HOURS = 24
# The last call to pay, this long before the time runs out (#711).
PAY_REMINDER_MINUTES = 15

async def run_timeouts(session, now=None):
    """Testable: apply all timeouts as of `now`. Commits. Returns counts."""
    now = aware(now) or datetime.now(timezone.utc)
    counts = {"shop_expired": 0, "driver_timeout": 0, "payment_expired": 0, "payment_unchecked": 0,
              "pay_reminded": 0, "offer_moved": 0}
    orders = (await session.execute(select(Order).where(
        Order.state.in_(["requested", "awaiting_driver", "awaiting_payment"])))).scalars().all()
    t = Order.__table__
    for o in orders:
        if o.state == "requested" and o.shop_deadline and aware(o.shop_deadline) <= now:
            if not await _claim(session, o, t.c.state == "requested",
                                state="expired", updated_at=now):
                continue  # shop accepted/rejected or farmer cancelled first
            await release_stock(session, o)
            await audit(session, None, "order.expired", "order", o.id, "shop accept timeout")
            await emit_order(session, o, "order.expired.v1", reason="shop_accept_timeout",
                             notifications=[farmer_note(o, "expired_shop")])
            counts["shop_expired"] += 1
        elif o.state == "awaiting_driver" and o.driver_deadline and aware(o.driver_deadline) <= now:
            if o.driver_timeout_offer and o.payment_declared:
                pass  # paid trip handed back: never expire paid goods; admin reassigns
            elif o.driver_timeout_offer and aware(o.driver_deadline) + timedelta(hours=24) <= now:
                # Farmer ignored pickup/cancel offer for a day: release stock.
                if not await _claim(session, o, t.c.state == "awaiting_driver",
                                    t.c.driver_timeout_offer == True,  # noqa: E712
                                    t.c.payment_declared == False,  # noqa: E712
                                    state="expired", updated_at=now):
                    continue
                await release_stock(session, o)
                await audit(session, None, "order.expired", "order", o.id, "driver timeout, no farmer choice")
                await emit_order(session, o, "order.expired.v1", reason="driver_timeout_no_choice",
                                 notifications=[farmer_note(o, "expired_driver_fee" if o.fee_back_at else "expired_driver")])
                counts["driver_timeout"] += 1
            elif not o.driver_timeout_offer:
                if not await _claim(session, o, t.c.state == "awaiting_driver",
                                    t.c.driver_timeout_offer == False,  # noqa: E712
                                    driver_timeout_offer=True, updated_at=now):
                    continue  # driver accepted / farmer switched or cancelled first
                await audit(session, None, "order.driver_timeout", "order", o.id, "offer pickup/cancel")
                await emit_order(session, o, "order.driver_timeout.v1",
                                 notifications=[farmer_note(o, "no_driver")])
                counts["driver_timeout"] += 1
        elif o.state == "awaiting_payment" and o.payment_deadline and aware(o.payment_deadline) <= now \
                and not o.payment_declared:
            # Never expire a declared payment: farmer may already have paid
            # UPI while the shop is slow to confirm. Cash-undeclared expires
            # too, else reserved stock is locked forever. The claim re-checks
            # payment_declared in the UPDATE itself, so a declaration that
            # committed after this snapshot still wins (#241).
            if not await _claim(session, o, t.c.state == "awaiting_payment",
                                t.c.payment_declared == False,  # noqa: E712
                                state="expired", updated_at=now):
                continue
            await release_stock(session, o)
            await audit(session, None, "order.expired", "order", o.id, "UPI payment timeout")
            await emit_order(session, o, "order.expired.v1", reason="payment_timeout",
                             notifications=[farmer_note(o, "expired_payment")])
            counts["payment_expired"] += 1
        elif o.state == "awaiting_payment" and o.payment_declared and o.payment_method == "upi" \
                and o.payment_deadline \
                and aware(o.payment_deadline) + timedelta(hours=UNCHECKED_PAYMENT_HOURS) <= now:
            # Nobody answered: an admin decides, the app never guesses about money.
            if not await _claim(session, o, t.c.state == "awaiting_payment",
                                t.c.payment_declared == True,  # noqa: E712
                                state="disputed", previous_state="awaiting_payment",
                                dispute_reason="payment_not_checked", updated_at=now):
                continue
            session.add(Dispute(order_id=o.id, reason="payment_not_checked"))
            await audit(session, None, "order.disputed", "order", o.id, "shop did not check the payment")
            shop = await session.get(Shop, o.shop_id)
            if fee_first(o):
                drv = await session.get(Driver, o.driver_id) if o.driver_id else None
                await emit_order(session, o, "order.disputed.v1", reason="payment_not_checked", notifications=[
                    farmer_note(o, "fee_unchecked"),
                    trade_note(drv.user_id if drv else None, "driver_fee_unchecked", o, shop)])
                counts["payment_unchecked"] += 1
                continue
            await emit_order(session, o, "order.disputed.v1", reason="payment_not_checked", notifications=[
                farmer_note(o, "payment_unchecked"),
                note(shop.owner_id if shop else None, "Payment not checked", "You have not answered about a farmer's payment. The RUTHU team will look at it.", o.id)])
            counts["payment_unchecked"] += 1
        elif o.state == "awaiting_payment" and not o.payment_declared and o.payment_deadline \
                and aware(o.payment_deadline) - timedelta(minutes=PAY_REMINDER_MINUTES) <= now \
                and (o.pay_reminded_at is None
                     or aware(o.pay_reminded_at) < aware(o.payment_deadline) - timedelta(minutes=PAY_REMINDER_MINUTES)):
            # Once per window: a fresh window has a later deadline, so an
            # older reminder does not count.
            # Not _claim: writing through the ORM row would move updated_at,
            # which the admin board reads as "time in this state".
            res = await session.execute(
                update(t).where(t.c.id == o.id, t.c.state == "awaiting_payment",
                                t.c.payment_declared == False)  # noqa: E712
                .values(pay_reminded_at=now, updated_at=t.c.updated_at)
                .execution_options(synchronize_session=False))
            if res.rowcount != 1: continue
            await emit_order(session, o, "order.pay_reminder.v1", notifications=[farmer_note(o, "pay_soon")])
            counts["pay_reminded"] += 1
    # Auto-assign (#49): a trip whose one-driver window ran out goes to the
    # next driver, or to everyone. Past the driver deadline the timeout
    # above owns the order, so it is left alone here.
    held = (await session.execute(select(Order).where(
        Order.state == "awaiting_driver", Order.driver_id == None,  # noqa: E711
        Order.offer_driver_id != None, Order.offer_expires_at <= now))).scalars().all()  # noqa: E711
    for o in held:
        if o.driver_deadline and aware(o.driver_deadline) <= now: continue
        if await offer_next(session, o, await session.get(Shop, o.shop_id), now=now) != "skipped":
            counts["offer_moved"] += 1
    await session.commit()
    return counts

async def main():
    logging.basicConfig(level=logging.INFO)
    await init_db()
    if settings.redis_url:
        try:
            import redis.asyncio as aioredis
            r = aioredis.from_url(settings.redis_url)
            await r.ping(); log.info("Worker connected to Redis")
        except Exception as e:
            log.warning("Redis unavailable (%s); in-process loop fallback", e)
    else:
        log.info("REDIS_URL unset; in-process timer loop")
    interval = int(os.getenv("WORKER_INTERVAL_SECONDS", "30"))
    while True:
        async with SessionLocal() as session:
            counts = await run_timeouts(session)
            if any(counts.values()): log.info("Timeouts: %s", counts)
        relayed = await relay_once(SessionLocal)
        if any(relayed.values()): log.info("Outbox relay: %s", relayed)
        await asyncio.sleep(interval)

if __name__ == "__main__":
    asyncio.run(main())
