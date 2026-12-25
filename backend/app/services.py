import asyncio, logging, math, os
from datetime import datetime, timedelta, timezone, date
import httpx
from sqlalchemy import event, select, update
from sqlalchemy.orm import Session
from . import farmer_alerts, trade_alerts
from .config import settings
from .models import AuditLog, Driver, Notification, Order, ShopStock, User, Village
from .security import norm_phone

log = logging.getLogger("rythulink")

def aware(dt):
    if dt is None: return None
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)

def haversine_km(lat1, lng1, lat2, lng2):
    # Fallback distance; with PostgreSQL+PostGIS in production ST_Distance can
    # replace this, but haversine keeps SQLite/demo behaviour identical.
    if not all([lat1, lng1, lat2, lng2]): return 0.0
    R = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = math.radians(lat2-lat1), math.radians(lng2-lng1)
    a = math.sin(dp/2)**2 + math.cos(p1)*math.cos(p2)*math.sin(dl/2)**2
    return round(2*R*math.asin(math.sqrt(a)), 2)

# Capacity caps enforced server-side on driver register/patch. The
# two-wheeler cap (#53) keeps bikes to small seed/pesticide orders so a
# bike cannot declare trolley capacity and take bag orders it cannot
# carry safely. The other caps (#775) are generous product sanity
# bounds — NOT legal load limits — that stop a typo (extra zero)
# declaring capacity trip matching would trust; they sit well above
# what these vehicles carry in practice. Mirrored in the delivery app
# (VEHICLE_CAPACITY_CAPS_KG in apps/delivery/src/lib.ts).
VEHICLE_CAPACITY_CAPS_KG = {
    "Tractor trolley": 10000.0,
    "Mini truck": 5000.0,
    "Auto rickshaw": 1000.0,
    "Pickup van": 2500.0,
    "Two-wheeler": 40.0,
}

# Canonical vehicle types, mirroring VEHICLE_TYPES in the delivery app.
# vehicle_type used to be free text, so "two-wheeler"/"Bike"/"" bypassed
# the cap above while trip matching trusted the declared capacity (#193).
VEHICLE_TYPES = ("Tractor trolley", "Mini truck", "Auto rickshaw",
                 "Pickup van", "Two-wheeler")

def normalize_vehicle_type(vehicle_type):
    """Canonical spelling for a known type (case/space/hyphen-insensitive),
    else None."""
    key = " ".join((vehicle_type or "").replace("-", " ").split()).lower()
    for known in VEHICLE_TYPES:
        if " ".join(known.replace("-", " ").split()).lower() == key:
            return known
    return None

def driver_licence_expired(drv, today=None):
    """True when a stored licence expiry has passed. Expiry was only checked
    at register/approve, so an approved driver could take trips forever on
    an expired licence (#237); offers/accept/fan-out re-check it. A missing
    expiry (legacy/demo rows approved before #224 required licence details)
    is not treated as expired here."""
    expiry = getattr(drv, "licence_expiry", None)
    return expiry is not None and expiry < (today or ist_today())

def vehicle_capacity_error(vehicle_type, capacity_kg):
    canonical = normalize_vehicle_type(vehicle_type)
    cap = VEHICLE_CAPACITY_CAPS_KG.get(canonical) if canonical else None
    if cap is not None and capacity_kg is not None and capacity_kg > cap:
        return f"{canonical} capacity cannot exceed {cap:g}kg"
    return None

def delivery_fee_paise(distance_km, rule=None, weight_kg=None):
    base = rule.base_paise if rule else 10000
    per_km = rule.per_km_paise if rule else 2000
    rnd = rule.round_to_paise if rule else 1000
    if not rnd or rnd <= 0: rnd = 1000  # legacy/bad fee rule must not 500
    # Light-order rule (#53): only when admin has set a light base fee.
    # Unset (None) = standard fee for every order; no invented discount.
    light_base = getattr(rule, "light_base_paise", None) if rule else None
    light_max = getattr(rule, "light_max_kg", None) if rule else None
    if (light_base is not None and weight_kg is not None and light_max
            and 0 < weight_kg <= light_max):
        base = light_base
    raw = base + per_km * max(0.0, distance_km)
    return int(round(raw / rnd) * rnd)

def ist_today(now=None):
    """Today's calendar date in India. Licence/authorisation expiry dates
    are India-local; date.today() on the (UTC) production container lags
    IST by a day between 00:00 and 05:29 IST, leaving expired shops
    orderable past midnight (#191)."""
    from zoneinfo import ZoneInfo
    return (aware(now) or datetime.now(timezone.utc)).astimezone(ZoneInfo("Asia/Kolkata")).date()

def shop_visible(shop, today=None):
    today = today or ist_today()
    return shop.status == "approved" and shop.authorisation_expiry is not None and shop.authorisation_expiry >= today

def shop_orderable(shop, today=None):
    """Visible is not enough to take money: an unclaimed listing has no owner
    to accept/pay, and a closed shop must not receive orders."""
    return shop_visible(shop, today) and shop.owner_id is not None and bool(shop.is_open)

def shop_deadline(created, open_hour=8, close_hour=20):
    """30 min of opening hours: if request arrives outside hours, clock starts
    at next opening; overflow past closing rolls to next opening."""
    # open_hour/close_hour are shop-local (IST) hours; created is UTC.
    # Computing in UTC shifted the accept window by 5.5 hours.
    from zoneinfo import ZoneInfo
    ist = ZoneInfo("Asia/Kolkata")
    if not (0 <= open_hour <= 23) or not (1 <= close_hour <= 24) or close_hour <= open_hour:
        open_hour, close_hour = 8, 20
    created = aware(created).astimezone(ist)
    remaining = timedelta(minutes=30)
    cur = created
    for _ in range(7):
        open_t = cur.replace(hour=open_hour, minute=0, second=0, microsecond=0)
        # close_hour=24 is midnight at the end of the same day; schemas
        # allow it (le=24) but datetime.replace(hour=24) raises ValueError,
        # which 500'd every order against a midnight-closing shop (#187).
        close_t = (cur.replace(hour=0, minute=0, second=0, microsecond=0)
                   + timedelta(days=1) if close_hour == 24 else
                   cur.replace(hour=close_hour, minute=0, second=0, microsecond=0))
        if cur < open_t:
            cur = open_t
        if cur >= close_t:
            cur = open_t + timedelta(days=1); continue
        avail = close_t - cur
        if remaining <= avail:
            return (cur + remaining).astimezone(timezone.utc)
        remaining -= avail
        cur = open_t + timedelta(days=1)
    return (cur + remaining).astimezone(timezone.utc)

async def audit(session, actor, action, entity="", entity_id="", detail=""):
    session.add(AuditLog(actor_id=getattr(actor, "id", None), actor_role=getattr(actor, "role", None),
                         action=action, entity=entity, entity_id=str(entity_id), detail=detail))

EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send"
EXPO_BATCH = 100  # Expo accepts up to 100 messages per request

# Android 8+ takes sound/importance from the channel, and Expo does NOT show
# a push whose channelId the app never created. So a channel is only sent
# for apps known to create it: the shop app creates "orders" at startup
# (apps/shop/src/alerts.ts). Other roles get Expo's default channel unless
# the caller names one their app creates (driver new-trip alerts pass
# "trips", created in apps/delivery/src/alerts.ts). The farmer app creates
# "order_updates" at startup (apps/farmer/src/alerts.ts) and is the only one
# that sends its language, so a language marks an app that has it. priority "high" lets FCM
# wake a dozing phone for an alert instead of batching it.
ROLE_DEFAULT_CHANNEL = {"shop": "orders"}
FARMER_CHANNEL = "order_updates"

def expo_push_message(token, title, body="", order_id=None, *, sound=False, channel_id=None, kind=None):
    msg = {"to": token, "title": title, "body": body,
           "data": {"order_id": order_id, **({"kind": kind} if kind else {})}}
    if sound:
        msg["sound"] = "default"; msg["priority"] = "high"
    if channel_id:
        msg["channelId"] = channel_id
    return msg

async def notify(session, user_id, title, body="", order_id=None, sound=None, channel_id=None, kind=None,
                 msg=None, params=None):
    """Record a notification and queue its push. Order state-change
    notifications go through the outbox consumer (#80) and new-trip
    alerts through the driver-offers consumer (#82); a few direct
    call sites remain (driver reports, trip released, arriving) and
    still call this directly. sound/channel_id default per
    role (shop alerts ring on "orders"). Pushes are sent only after the
    session commits (see _after_commit), in batches and off the request
    path: a slow Expo call can't hold the caller's transaction open, and a
    rolled-back change never sends a phantom alert. msg/params name an
    alert (farmer_alerts.TEXT, trade_alerts.TEXT), shown in the language chosen in the app."""
    if not user_id: return
    user = await session.get(User, user_id)
    for words in (farmer_alerts, trade_alerts):
        if msg in words.TEXT: title, body = words.render(msg, user.lang if user else None, params)
    channel = "mock"
    if user and user.push_token:
        channel = "expo"
        role_channel = ROLE_DEFAULT_CHANNEL.get(user.role)
        if user.role == "farmer" and user.lang: role_channel = FARMER_CHANNEL
        if channel_id is None: channel_id = role_channel
        if sound is None: sound = role_channel is not None
        session.info.setdefault(PENDING_PUSH_KEY, []).append(
            expo_push_message(user.push_token, title, body, order_id,
                              sound=sound, channel_id=channel_id, kind=kind))
    else:
        log.info("PUSH MOCK user=%s %s %s", user_id, title, body)
    session.add(Notification(user_id=user_id, title=title, body=body, order_id=order_id, channel=channel))

PENDING_PUSH_KEY = "rythulink_pending_push"
_push_tasks: set = set()  # keep references so tasks aren't garbage-collected

async def send_push_batch(messages):
    """POST queued messages to Expo, EXPO_BATCH per request. Never raises."""
    for i in range(0, len(messages), EXPO_BATCH):
        chunk = messages[i:i + EXPO_BATCH]
        try:
            async with httpx.AsyncClient(timeout=5) as client:
                await client.post(EXPO_PUSH_URL, json=chunk,
                                  headers={"Accept": "application/json", "Content-Type": "application/json"})
        except Exception as e:
            log.warning("Expo push failed for %d message(s): %s", len(chunk), e)

def _after_commit(sync_session):
    messages = sync_session.info.pop(PENDING_PUSH_KEY, None)
    if not messages: return
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        log.warning("No event loop to send %d push(es)", len(messages)); return
    task = loop.create_task(send_push_batch(messages))
    _push_tasks.add(task); task.add_done_callback(_push_tasks.discard)

def _after_rollback(sync_session):
    sync_session.info.pop(PENDING_PUSH_KEY, None)

event.listen(Session, "after_commit", _after_commit)
event.listen(Session, "after_rollback", _after_rollback)

async def drain_pushes():
    """Wait for pushes already handed to the event loop (tests, shutdown)."""
    while _push_tasks:
        await asyncio.gather(*list(_push_tasks), return_exceptions=True)

async def reserve_stock(session, order):
    """Conditional atomic UPDATE per item: qty>=needed. No double-sell.
    Returns False (and caller rolls back) if any item insufficient."""
    needed = {}
    for item in order.items:
        needed[item.product_id] = needed.get(item.product_id, 0) + item.qty
    for product_id, qty in needed.items():
        res = await session.execute(
            update(ShopStock)
            .where(ShopStock.shop_id == order.shop_id, ShopStock.product_id == product_id,
                   ShopStock.qty >= qty, ShopStock.out_of_stock == False)  # noqa: E712
            .values(qty=ShopStock.qty - qty)
            .execution_options(synchronize_session=False))
        if res.rowcount != 1:
            return False
    order.stock_reserved = True
    return True

async def release_stock(session, order):
    if not order.stock_reserved:
        return
    needed = {}
    for item in order.items:
        needed[item.product_id] = needed.get(item.product_id, 0) + item.qty
    for product_id, qty in needed.items():
        await session.execute(
            update(ShopStock)
            .where(ShopStock.shop_id == order.shop_id, ShopStock.product_id == product_id)
            .values(qty=ShopStock.qty + qty)
            .execution_options(synchronize_session=False))
    order.stock_reserved = False


# ---- driver offer eligibility (shared by routes + trip.offered consumer) --
# Trips a driver is carrying or about to carry: their load counts against
# the vehicle's capacity, not one trip at a time.
ACTIVE_TRIP_STATES = ("awaiting_payment", "paid", "ready", "out_for_delivery", "returning")

def order_weight(o):
    return sum((i.weight_kg or 0) * i.qty for i in o.items)

async def driver_load_kg(session, drv, exclude_id=None):
    stmt = select(Order).where(Order.driver_id == drv.id, Order.state.in_(ACTIVE_TRIP_STATES))
    rows = (await session.execute(stmt)).scalars().all()
    return sum(order_weight(o) for o in rows if o.id != exclude_id)

def same_person(a, b):
    """Farmer and driver are separate user rows; the same phone or Google
    email on both means one person, who must not deliver their own order
    (they already know its delivery OTP)."""
    if not a or not b: return False
    if a.phone and b.phone and norm_phone(a.phone) == norm_phone(b.phone): return True
    return bool(a.email and b.email and a.email.lower() == b.email.lower())

async def is_own_order(session, o, driver_user):
    return same_person(await session.get(User, o.farmer_id), driver_user)

async def driver_home(session, drv):
    """Driver's home village pin, or None when unknown (no radius filter)."""
    if not drv.village_id: return None
    v = await session.get(Village, drv.village_id)
    return (v.lat, v.lng) if v and v.lat and v.lng else None

def within_radius(home, shop):
    if not home or not shop or not (shop.lat and shop.lng): return True
    return haversine_km(home[0], home[1], shop.lat, shop.lng) <= settings.driver_offer_radius_km

async def eligible_drivers(session, o, shop, exclude_driver_id=None):
    """Approved, online drivers near the shop whose vehicle has room for
    the load, excluding the farmer themselves and (on a hand-back) the
    driver who just released the trip. Evaluated at offer-consume time
    (#82), so a driver who came online after shop-accept still gets the
    alert and one who went offline does not."""
    drivers = (await session.execute(select(Driver).where(
        Driver.status == "approved", Driver.is_online == True))).scalars().all()  # noqa: E712
    weight = order_weight(o)
    out = []
    for drv in drivers:
        if not drv.user_id or drv.id == exclude_driver_id: continue
        if driver_licence_expired(drv): continue
        if await is_own_order(session, o, await session.get(User, drv.user_id)): continue
        if not within_radius(await driver_home(session, drv), shop): continue
        if drv.capacity_kg < weight + await driver_load_kg(session, drv): continue
        out.append(drv)
    return out

async def alert_drivers(session, o, shop, exclude_driver_id=None):
    """Queue the loud new-trip alert for every eligible driver. Pushes
    fire after the caller's transaction commits, batched by notify()."""
    bags = sum(i.qty for i in o.items)
    drivers = await eligible_drivers(session, o, shop, exclude_driver_id)
    for drv in drivers:
        await notify(session, drv.user_id, "New trip",
                     f"{bags} bags from {shop.name if shop else 'a shop'}", o.id,
                     sound=True, channel_id="trips", kind="trip_offer")
    return len(drivers)
