"""Auto-assign trips (#49). Off by default (AUTO_ASSIGN_ENABLED).

When on, a trip waiting for a driver is offered to one eligible driver at a
time instead of alerting every eligible driver at once:

1. Rank the drivers who could take it (same eligibility as the broadcast:
   approved, online, licence valid, within radius, room in the vehicle, not
   the farmer, not one who already had it, and for a fee-first trip only
   drivers with a UPI ID): nearest home village to the shop
   first, then rating, then free space.
2. Offer it to the first one for AUTO_ASSIGN_WINDOW_SECONDS. Only that
   driver sees it in their offers and only they can accept it meanwhile.
3. When they pass or the window ends (next timeout tick), offer it to the
   next. A window never runs past the trip's driver deadline.
4. After AUTO_ASSIGN_MAX_DRIVERS offers, or when nobody fits, fall back to
   the broadcast: every eligible driver is alerted and anyone can accept.

The order states, the driver deadline and the driver-accepts-before-the-
farmer-pays rule are unchanged; this only decides who hears about a trip
first. Every change to the offer is a conditional UPDATE on the order row,
so a relay and a worker racing can't both move the same offer.
"""
import json, math
from datetime import datetime, timedelta, timezone
from sqlalchemy import update
from .config import settings
from .door_payment import fee_first
from .models import Order
from .services import (alert_drivers, aware, driver_home, driver_load_kg,
                       eligible_drivers, haversine_km, notify)

# Ordering only, never shown: a driver with no farmer ratings yet ranks like
# a 3-star driver, so new drivers neither jump nor trail rated ones.
UNRATED_RANK = 3.0


def _offer_state(o):
    """offer_tried JSON: {"tried": [driver ids offered], "released": id of
    the driver who handed the trip back, or null}."""
    try:
        data = json.loads(o.offer_tried or "{}")
    except (TypeError, ValueError):
        data = {}
    if not isinstance(data, dict):
        data = {}
    tried = data.get("tried")
    return ([str(i) for i in tried] if isinstance(tried, list) else [],
            data.get("released") if isinstance(data.get("released"), str) else None)


def offer_tried(o):
    return _offer_state(o)[0]


def released_state(driver_id):
    """offer_tried value for a trip just handed back by driver_id."""
    return json.dumps({"tried": [], "released": driver_id})


def _now(now=None):
    return aware(now) or datetime.now(timezone.utc)


def offer_live(o, now=None):
    return bool(o.offer_driver_id and o.offer_expires_at
                and aware(o.offer_expires_at) > _now(now))


def offered_to_other(o, driver_id, now=None):
    """True while the trip is held for a different driver."""
    return offer_live(o, now) and o.offer_driver_id != driver_id


async def rank_drivers(session, shop, drivers):
    """Nearest home village first (whole km), then rating, then free space.
    A driver without a home pin (or a shop without one) ranks last on
    distance but still gets offers."""
    keyed = []
    for drv in drivers:
        home = await driver_home(session, drv)
        if home and shop is not None and shop.lat and shop.lng:
            dist = math.ceil(haversine_km(home[0], home[1], shop.lat, shop.lng))
        else:
            dist = math.inf
        rating = drv.rating if drv.rating is not None else UNRATED_RANK
        free = drv.capacity_kg - await driver_load_kg(session, drv)
        keyed.append(((dist, -rating, -free, drv.id), drv))
    keyed.sort(key=lambda kv: kv[0])
    return [drv for _, drv in keyed]


async def _move_offer(session, o, expect_driver_id, **values):
    """Conditional update: only if the trip still waits for a driver and the
    offer is still the one we looked at."""
    t = Order.__table__
    cond = [t.c.id == o.id, t.c.state == "awaiting_driver",
            t.c.driver_id == None]  # noqa: E711
    cond.append(t.c.offer_driver_id == expect_driver_id if expect_driver_id
                else t.c.offer_driver_id == None)  # noqa: E711
    res = await session.execute(update(t).where(*cond).values(**values)
                                .execution_options(synchronize_session=False))
    if res.rowcount != 1:
        return False
    await session.refresh(o)
    return True


async def offer_next(session, o, shop, exclude_driver_id=None, now=None):
    """Offer the trip to the next-best driver, or fall back to alerting every
    eligible driver. Returns "offered", "broadcast", "closed" (past the
    driver deadline: hold released, nobody alerted) or "skipped" (the trip
    moved on, or another worker moved the offer first)."""
    now = _now(now)
    current = o.offer_driver_id
    deadline = aware(o.driver_deadline)
    if deadline and deadline <= now:
        # Past the driver deadline the timeout owns the trip (pickup or
        # cancel for the farmer): release any hold and alert nobody.
        if current:
            await _move_offer(session, o, current, offer_driver_id=None,
                              offer_expires_at=None, updated_at=now)
        return "closed"
    tried, released = _offer_state(o)
    # The driver who handed the trip back is never offered it again in this
    # round, by name or in the broadcast.
    exclude_driver_id = exclude_driver_id or released
    count = o.offer_count or 0
    if settings.auto_assign_enabled and count < settings.auto_assign_max_drivers:
        # Fee first: the farmer pays the driver's fee by UPI before the trip,
        # so a driver with no UPI ID can't accept it. Don't spend a window
        # on them (they still see it in the broadcast and are asked to add one).
        drivers = [d for d in await eligible_drivers(session, o, shop, exclude_driver_id)
                   if d.id not in tried and (d.upi_id or not fee_first(o))]
        if drivers:
            best = (await rank_drivers(session, shop, drivers))[0]
            window = settings.auto_assign_window_seconds
            expires = now + timedelta(seconds=window)
            # Never hold a trip past the driver deadline: the timeout owns it
            # from then on, and others must not stay blocked by a window.
            if deadline and deadline < expires:
                expires = deadline
            window = max(1, int((expires - now).total_seconds()))
            if not await _move_offer(
                    session, o, current, offer_driver_id=best.id,
                    offer_expires_at=expires,
                    offer_tried=json.dumps({"tried": tried + [best.id], "released": released}),
                    offer_count=count + 1, updated_at=now):
                return "skipped"
            bags = sum(i.qty for i in o.items)
            await notify(session, best.user_id, "New trip",
                         f"{bags} bags from {shop.name if shop else 'a shop'}. "
                         f"Only you can take it for {window} seconds.", o.id,
                         sound=True, channel_id="trips", kind="trip_offer")
            return "offered"
    # Broadcast: everyone eligible hears about it and anyone may accept.
    if current and not await _move_offer(session, o, current, offer_driver_id=None,
                                         offer_expires_at=None, updated_at=now):
        return "skipped"
    await alert_drivers(session, o, shop, exclude_driver_id)
    return "broadcast"


def reset_values():
    """Columns to clear when a trip is taken or handed back."""
    return dict(offer_driver_id=None, offer_expires_at=None)
