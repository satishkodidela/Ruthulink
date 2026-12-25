import hmac, secrets
from datetime import datetime, timedelta, timezone, date
from fastapi import APIRouter, Body, Depends, HTTPException, Request, Query
from fastapi.responses import FileResponse, Response
from sqlalchemy import select, func, delete, update, and_, or_, case
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from .config import settings
from .db import get_session
from .models import *
from .schemas import *
from .security import require, current_user, optional_user, make_token, hash_code, hash_password, verify_password, valid_phone, norm_phone, verify_file_token
from .google_auth import verify_google_id_token, GoogleAuthError, configured_client_ids
from .serializers import *
from .services import notify, haversine_km, delivery_fee_paise, vehicle_capacity_error, normalize_vehicle_type, VEHICLE_TYPES, ist_today, driver_licence_expired, shop_visible, shop_orderable, shop_deadline, audit, reserve_stock, release_stock, aware, order_weight, driver_load_kg, same_person, is_own_order, driver_home, within_radius
from .events import emit, emit_order, emit_trip_offered, note, ORDER_EVENTS, safe_error_text
from .farmer_alerts import FEE_RETURNED, alert_for_change, farmer_note
from .door_payment import REFUSE_REASONS, clear_payment, code_visible, fee_first, paying_bags, refund_amount
from .trade_alerts import driver_alert, shop_alert, status_note, trade_note
from .sms import send_sms_otp, SmsError
from .storage import upload_urls, save_upload, storage_kind, is_s3_path, read_s3, StorageError, content_disposition
from .config import log
from .payments import adapter_status
from .bag_photos import clean_photo, UnreadablePhoto, PHOTO_TYPES

router = APIRouter(prefix="/api/v1")
ANY = require("farmer", "shop", "driver", "admin")
FARMER = require("farmer"); SHOP = require("shop"); DRIVER = require("driver"); ADMIN = require("admin")

def now(): return datetime.now(timezone.utc)

# Public catalogue reads (products/villages/mandals) are identical for
# everyone and carry no PII, so they may be cached briefly (#171) — the
# guest-first home screen hits them on every cold start over slow 3G.
# Everything else stays no-store via the security-headers middleware
# setdefault. A cached list can show an admin MRP edit, or a shop's best
# price/stock (#750), ~60s late; checkout re-validates price/MRP cap and
# stock server-side, and the saved offline catalogue strips best prices.
CATALOGUE_CACHE = "public, max-age=60, stale-while-revalidate=300"

ADDRESS_FLAGS = ("narrow_road", "hard_to_find", "no_vehicle_access", "other")
ADDRESS_FLAG_DAYS = 365

async def prior_address_flags(session, orders, viewer):
    """#48: for the assigned driver and admin, the latest hard-to-reach flag
    a driver left on an earlier order for the same farmer and village."""
    if viewer not in ("driver", "admin"): return {}
    farmer_ids = {o.farmer_id for o in orders}
    if not farmer_ids: return {}
    rows = (await session.execute(select(Order).where(
        Order.farmer_id.in_(farmer_ids), Order.address_flag != None,  # noqa: E711
        Order.address_flag_at >= now() - timedelta(days=ADDRESS_FLAG_DAYS))
        .order_by(Order.address_flag_at.desc()))).scalars().all()
    out = {}
    for o in orders:
        prev = next((r for r in rows if r.id != o.id and r.farmer_id == o.farmer_id
                     and r.village_id == o.village_id), None)
        if prev:
            out[o.id] = {"kind": prev.address_flag, "note": prev.address_flag_note or "",
                         "at": iso(prev.address_flag_at)}
    return out

def with_address_flags(d, o, prior, viewer):
    if viewer not in ("driver", "admin"): return d
    d["address_flag"] = d["addressFlag"] = o.address_flag
    d["address_flag_note"] = d["addressFlagNote"] = o.address_flag_note
    d["prior_address_flag"] = d["priorAddressFlag"] = prior.get(o.id)
    return d

async def order_bags(session, orders):
    """{bag_photo_id: (photo, unit)} for the items of these orders, whatever
    the photo's state now: it is what the farmer was shown (#810)."""
    ids = {i.bag_photo_id for o in orders for i in o.items if i.bag_photo_id}
    if not ids: return {}
    rows = (await session.execute(select(BagPhoto, Product.unit)
            .join(Product, Product.id == BagPhoto.product_id).where(BagPhoto.id.in_(ids)))).all()
    return {b.id: (b, unit) for b, unit in rows}

async def shop_stock_map(session, orders, viewer):
    """#773: {(shop_id, product_id): ShopStock} for the shop viewer only,
    so requested orders can show stock on hand vs ordered qty before
    Accept. One batched query; other viewers get {} (fields stay null)."""
    if viewer != "shop" or not orders: return {}
    shop_ids = {o.shop_id for o in orders}
    product_ids = {i.product_id for o in orders for i in o.items}
    if not product_ids: return {}
    rows = (await session.execute(select(ShopStock).where(
        ShopStock.shop_id.in_(shop_ids),
        ShopStock.product_id.in_(product_ids)))).scalars().all()
    return {(r.shop_id, r.product_id): r for r in rows}

def stock_for(stock_map, o):
    return {pid: row for (sid, pid), row in stock_map.items() if sid == o.shop_id}

async def enrich(session, o, viewer=None):
    farmer = await session.get(User, o.farmer_id); shop = await session.get(Shop, o.shop_id)
    village = await session.get(Village, o.village_id) if o.village_id else None
    driver = await session.get(Driver, o.driver_id) if o.driver_id else None
    prior = await prior_address_flags(session, [o], viewer)
    stock = stock_for(await shop_stock_map(session, [o], viewer), o)
    return with_address_flags(order_out(o, farmer, shop, village, driver, viewer=viewer,
                                        stock_by_product=stock,
                                        bags=await order_bags(session, [o])), o, prior, viewer)

async def enrich_many(session, orders, viewer=None):
    """Batched enrich: a fixed number of IN queries instead of 5 per order."""
    if not orders: return []
    async def by_id(model, ids):
        ids = {i for i in ids if i}
        if not ids: return {}
        rows = (await session.execute(select(model).where(model.id.in_(ids)))).scalars().all()
        return {r.id: r for r in rows}
    farmers = await by_id(User, [o.farmer_id for o in orders])
    shops = await by_id(Shop, [o.shop_id for o in orders])
    villages = await by_id(Village, [o.village_id for o in orders])
    drivers = await by_id(Driver, [o.driver_id for o in orders])
    prior = await prior_address_flags(session, orders, viewer)
    bags = await order_bags(session, orders)
    stock_map = await shop_stock_map(session, orders, viewer)
    return [with_address_flags(order_out(o, farmers.get(o.farmer_id), shops.get(o.shop_id),
                                         villages.get(o.village_id), drivers.get(o.driver_id), viewer=viewer,
                                         stock_by_product=stock_for(stock_map, o), bags=bags),
                               o, prior, viewer)
            for o in orders]

# --- small in-process limiters (single-instance deployment; Redis if scaled) ---
_buckets: dict[str, list] = {}
def rate_check(key, limit, window_seconds):
    cutoff = now() - timedelta(seconds=window_seconds)
    hits = [t for t in _buckets.get(key, []) if t > cutoff]
    if len(hits) >= limit:
        _buckets[key] = hits
        raise HTTPException(429, "Too many requests; try again later")
    hits.append(now()); _buckets[key] = hits
    if len(_buckets) > 20_000:
        for k in [k for k, v in _buckets.items() if not v or v[-1] <= cutoff]:
            del _buckets[k]

def client_key(request):
    # Mirror main.client_ip without a circular import.
    import os
    if not settings.is_dev or os.getenv("RENDER"):
        xff = request.headers.get("x-forwarded-for", "")
        if xff: return xff.split(",")[-1].strip()
    return request.client.host if request.client else "unknown"

# Pickup/delivery codes are 4 digits: cap guessing per order+action.
_code_failures: dict[str, list] = {}
def check_code(order_id, action, given, expected):
    key = f"{order_id}:{action}"
    cutoff = now() - timedelta(minutes=15)
    fails = [t for t in _code_failures.get(key, []) if t > cutoff]
    if len(fails) >= 5:
        raise HTTPException(429, "Too many wrong code attempts; wait 15 minutes")
    if not hmac.compare_digest(str(given or ""), str(expected or "")):
        fails.append(now()); _code_failures[key] = fails
        raise HTTPException(422, "Wrong code")
    _code_failures.pop(key, None)

async def require_village(session, village_id):
    if village_id and not await session.get(Village, village_id):
        raise HTTPException(422, "Unknown village_id")

async def listing_origin(session, village_id, lat, lng):
    """Resolve the (lat, lng) origin for public shop listings, or (None, None).

    A half-point must never be completed from the village centre (that mixes
    a GPS latitude with a village longitude), and an unknown village_id must
    not silently degrade to distance 0 for every shop presented as
    nearest-first. A complete pair wins over the village centre.
    """
    if (lat is None) != (lng is None):
        raise HTTPException(422, "lat and lng must be sent together")
    if lat == 0 and lng == 0:
        # (0,0) is the no-GPS-fix sentinel, not a farmer location; using it
        # as origin reports every shop thousands of km / 0 km dishonestly.
        raise HTTPException(422, "lat/lng (0,0) is not a real location")
    village = None
    if village_id:
        village = await session.get(Village, village_id)
        if not village:
            raise HTTPException(422, "Unknown village_id")
    if lat is not None:
        return lat, lng
    if village:
        return village.lat, village.lng
    return None, None

async def claim_state(session, o, from_states, to_state, *conditions):
    """Atomic state transition: concurrent accept/driver-accept/cancel races
    resolve to exactly one winner (conditional UPDATE, rowcount checked).
    Extra conditions are checked in the same UPDATE."""
    t = Order.__table__
    res = await session.execute(
        update(t).where(t.c.id == o.id, t.c.state.in_(from_states), *conditions)
        .values(state=to_state, updated_at=now()))
    if res.rowcount != 1:
        await session.rollback()  # expires o: do not touch its attributes after
        raise HTTPException(409, "Order state changed; please refresh")
    o.state = to_state

async def get_order(session, oid):
    o = await session.get(Order, oid)
    if not o: raise HTTPException(404, "Order not found")
    return o

async def my_shop(session, user):
    s = (await session.execute(select(Shop).where(Shop.owner_id == user.id))).scalars().first()
    if not s: raise HTTPException(404, "Shop profile not registered")
    return s

async def my_driver(session, user):
    d = (await session.execute(select(Driver).where(Driver.user_id == user.id))).scalars().first()
    if not d: raise HTTPException(404, "Driver profile not registered")
    return d

def payment_confirmed(o, state=None):
    """The shop has said the farmer's money came, and the bags are not handed over yet."""
    if fee_first(o): return o.bags_paid_at is not None
    s = state or o.state
    return s in ("paid", "ready", "out_for_delivery", "returning") or (
        s == "awaiting_driver" and o.previous_state in ("paid", "ready"))

def set_refund(o, status, method=None):
    """RUTHU holds no money: this only records what the shop owes or gave."""
    o.refund_status = status; o.refund_updated_at = now()
    if method: o.refund_method = method

async def transition(session, o, state, actor, detail="", event_type=None):
    """State change + audit + domain event, all in the caller's
    transaction. Push is NOT sent here: the outbox relay's notifications
    consumer delivers it after commit (#80)."""
    old = o.state; o.state = state; o.updated_at = now()
    if state not in LIVE_LOCATION_STATES:
        # The trip is over (or back to waiting for a driver): don't keep the
        # driver's last position in the order row (#39 follow-up).
        o.driver_lat = None; o.driver_lng = None; o.driver_location_at = None
    await audit(session, actor, f"order.{state}", "order", o.id, detail or f"{old}->{state}")
    shop = await session.get(Shop, o.shop_id)
    # Farmer alerts are plain words in the farmer's language (#711), and
    # never about something the farmer just did.
    alert = None if actor is not None and actor.id == o.farmer_id else alert_for_change(o, old, state, event_type)
    notes = [farmer_note(o, alert, shop)] if alert else []
    # The shop and the driver get plain words too, and not for their own taps.
    actor_id = actor.id if actor is not None else None
    if shop and shop.owner_id and shop.owner_id not in (o.farmer_id, actor_id):
        key = shop_alert(o, old, state, event_type, by_farmer=actor_id == o.farmer_id)
        if key: notes.append(trade_note(shop.owner_id, key, o, shop))
    if o.driver_id:
        drv = await session.get(Driver, o.driver_id)
        key = driver_alert(o, old, state)
        if key and drv and drv.user_id and drv.user_id != actor_id:
            notes.append(trade_note(drv.user_id, key, o, shop))
    await emit_order(session, o, event_type or ORDER_EVENTS.get(state, f"order.{state}.v1"),
                     notifications=notes, from_state=old, detail=detail)

# ---- Auth ----
@router.post("/auth/otp/request")
async def otp_request(body: OtpRequest, request: Request, session: AsyncSession = Depends(get_session)):
    phone = norm_phone(body.phone)
    if not valid_phone(phone): raise HTTPException(422, "Invalid Indian mobile number")
    rate_check(f"otp-ip:{client_key(request)}", 100, 3600)
    since = now() - timedelta(hours=1)
    count = (await session.execute(select(func.count()).select_from(OtpCode).where(
        OtpCode.phone == phone, OtpCode.created_at >= since))).scalar()
    if count >= 10: raise HTTPException(429, "Too many OTP requests; try later")
    code = "123456" if settings.is_dev else f"{secrets.randbelow(900000)+100000}"
    row = OtpCode(phone=phone, code_hash=hash_code(phone, code), expires_at=now()+timedelta(minutes=5))
    session.add(row)
    await session.commit()
    try:
        await send_sms_otp(phone, code)
    except SmsError as e:
        # Don't leave a live code the user never received (or count it
        # against their hourly quota when SMS is simply unconfigured).
        await session.delete(row); await session.commit()
        raise HTTPException(502, str(e))
    out = {"sent": True}
    if settings.is_dev: out["mock_otp"] = code
    return out

@router.post("/auth/otp/verify")
async def otp_verify(body: OtpVerify, session: AsyncSession = Depends(get_session)):
    phone = norm_phone(body.phone)
    if body.role not in ("farmer", "shop", "driver", "admin"): raise HTTPException(422, "Invalid role")
    if body.role == "admin" and phone not in [p.strip() for p in settings.admin_phones.split(",")]:
        raise HTTPException(403, "Phone is not an admin")
    otp = (await session.execute(select(OtpCode).where(OtpCode.phone == phone, OtpCode.consumed == False)  # noqa
           .order_by(OtpCode.created_at.desc()))).scalars().first()
    if not otp: raise HTTPException(401, "No OTP requested")
    if aware(otp.expires_at) < now(): raise HTTPException(401, "OTP expired")
    if otp.attempts >= 5: raise HTTPException(429, "Too many OTP attempts")
    if not hmac.compare_digest(otp.code_hash, hash_code(phone, body.code)):
        otp.attempts += 1; await session.commit(); raise HTTPException(401, "Wrong OTP")
    await require_village(session, body.village_id)
    otp.consumed = True
    user = (await session.execute(select(User).where(User.phone == phone, User.role == body.role))).scalars().first()
    if not user:
        user = User(phone=phone, role=body.role, name=body.name or "", village_id=body.village_id)
        session.add(user); await session.flush()
    else:
        if not user.is_active: raise HTTPException(401, "Account is inactive")
        if body.name: user.name = body.name
        if body.village_id: user.village_id = body.village_id
    await audit(session, user, "auth.login", "user", user.id)
    await session.commit(); await session.refresh(user)
    return {"access_token": make_token(user), "token_type": "bearer", "user": user_out(user)}

# ---- Phone + password / Google auth (SMS OTP above stays, parked on DLT) ----
_login_failures: dict[str, list] = {}

def _check_role(role, phone=None):
    if role not in ("farmer", "shop", "driver", "admin"): raise HTTPException(422, "Invalid role")
    if role == "admin" and phone not in [x.strip() for x in settings.admin_phones.split(",")]:
        raise HTTPException(403, "Phone is not an admin")

async def _auth_response(session, user, action):
    await audit(session, user, action, "user", user.id)
    await session.commit(); await session.refresh(user)
    return {"access_token": make_token(user), "token_type": "bearer", "user": user_out(user)}

@router.post("/auth/register", status_code=201)
async def register(body: RegisterIn, request: Request, session: AsyncSession = Depends(get_session)):
    phone = norm_phone(body.phone)
    if not valid_phone(phone): raise HTTPException(422, "Invalid Indian mobile number")
    rate_check(f"register-ip:{client_key(request)}", 50, 3600)
    _check_role(body.role, phone)
    await require_village(session, body.village_id)
    if len(body.password or "") < 6: raise HTTPException(422, "Password must be at least 6 characters")
    if not (body.name or "").strip(): raise HTTPException(422, "Name is required")
    existing = (await session.execute(select(User).where(
        User.phone == phone, User.role == body.role))).scalars().first()
    if existing: raise HTTPException(409, "This mobile number is already registered. Please log in.")
    user = User(phone=phone, role=body.role, name=body.name.strip(),
                village_id=body.village_id, password_hash=hash_password(body.password))
    session.add(user); await session.flush()
    return await _auth_response(session, user, "auth.register")

@router.post("/auth/login")
async def password_login(body: PasswordLoginIn, request: Request, session: AsyncSession = Depends(get_session)):
    phone = norm_phone(body.phone)
    _check_role(body.role, phone)
    key = f"{phone}:{body.role}"
    cutoff = now() - timedelta(minutes=15)
    failures = [t for t in _login_failures.get(key, []) if t > cutoff]
    _login_failures[key] = failures
    if len(failures) >= 10: raise HTTPException(429, "Too many login attempts; try again in 15 minutes")
    if len(_login_failures) > 20_000:
        for k in [k for k, v in _login_failures.items() if not v or v[-1] <= cutoff]:
            del _login_failures[k]
    user = (await session.execute(select(User).where(
        User.phone == phone, User.role == body.role))).scalars().first()
    if not user or not verify_password(body.password or "", user.password_hash):
        failures.append(now()); _login_failures[key] = failures
        raise HTTPException(401, "Wrong mobile number or password")
    if not user.is_active: raise HTTPException(401, "Account is inactive")
    _login_failures.pop(key, None)
    return await _auth_response(session, user, "auth.login")

# ---- Password reset, interim admin-assisted (#3) ----
# SMS OTP is parked (DLT), so a user who forgot their password asks support;
# an admin confirms who they are and issues a one-time code, which the user
# types into the app with a new password. Codes: 8 digits, 30 min, 5 tries,
# stored only as a keyed hash; issuing a new code voids older ones; a reset
# signs out every existing session (users.session_version).
RESET_CODE_TTL = timedelta(minutes=30)
RESET_MAX_ATTEMPTS = 5
RESET_GENERIC_ERROR = "Invalid or expired reset code"

def _reset_hash(user_id, code):
    return hmac.new(settings.jwt_secret.encode(), f"pwreset:{user_id}:{code}".encode(),
                    "sha256").hexdigest()

async def issue_reset_code(session, target, actor, action):
    """Void older unused codes, store a new one (hash only), audit without the
    code. Shared by the admin endpoint and app.admin_recovery (CLI, #19)."""
    await session.execute(update(PasswordReset)
                          .where(PasswordReset.user_id == target.id, PasswordReset.used_at.is_(None))
                          .values(used_at=now()))
    code = "".join(secrets.choice("0123456789") for _ in range(8))
    expires = now() + RESET_CODE_TTL
    session.add(PasswordReset(user_id=target.id, code_hash=_reset_hash(target.id, code),
                              expires_at=expires, created_by=getattr(actor, "id", None)))
    await audit(session, actor, action, "user", target.id, target.role)
    return code, expires

@router.post("/admin/users/password-reset", status_code=201)
async def admin_issue_password_reset(body: AdminPasswordResetIn, user: User = Depends(ADMIN),
                                     session: AsyncSession = Depends(get_session)):
    rate_check(f"pwreset-issue:{user.id}", 30, 3600)
    phone = norm_phone(body.phone)
    if body.role not in ("farmer", "shop", "driver", "admin"): raise HTTPException(422, "Invalid role")
    target = (await session.execute(select(User).where(
        User.phone == phone, User.role == body.role))).scalars().first()
    if not target: raise HTTPException(404, "No account with this mobile number and role")
    if not target.is_active: raise HTTPException(409, "This account is inactive or deleted")
    code, expires = await issue_reset_code(session, target, user, "admin.password_reset_issued")
    await session.commit()
    return {"code": code, "expires_at": iso(expires),
            "user": {"id": target.id, "name": target.name, "phone": target.phone, "role": target.role}}

@router.post("/auth/password/reset")
async def reset_password(body: PasswordResetIn, request: Request, session: AsyncSession = Depends(get_session)):
    rate_check(f"pwreset-ip:{client_key(request)}", 20, 3600)
    phone = norm_phone(body.phone)
    if body.role not in ("farmer", "shop", "driver", "admin"): raise HTTPException(422, "Invalid role")
    if len(body.new_password or "") < 6: raise HTTPException(422, "Password must be at least 6 characters")
    rate_check(f"pwreset:{phone}:{body.role}", 10, 900)
    code = (body.code or "").strip()
    target = (await session.execute(select(User).where(
        User.phone == phone, User.role == body.role))).scalars().first()
    reset = None
    if target and target.is_active:
        reset = (await session.execute(select(PasswordReset).where(
            PasswordReset.user_id == target.id, PasswordReset.used_at.is_(None))
            .order_by(PasswordReset.created_at.desc()))).scalars().first()
    if not reset or aware(reset.expires_at) <= now():
        raise HTTPException(400, RESET_GENERIC_ERROR)
    if not hmac.compare_digest(reset.code_hash, _reset_hash(target.id, code)):
        reset.attempts = (reset.attempts or 0) + 1
        if reset.attempts >= RESET_MAX_ATTEMPTS: reset.used_at = now()
        await session.commit()
        raise HTTPException(400, RESET_GENERIC_ERROR)
    reset.used_at = now()
    target.password_hash = hash_password(body.new_password)
    target.session_version = (target.session_version or 0) + 1
    _login_failures.pop(f"{phone}:{body.role}", None)
    return await _auth_response(session, target, "auth.password_reset")

def _admin_phone_ok(user):
    return bool(user.phone) and user.phone in [x.strip() for x in settings.admin_phones.split(",") if x.strip()]

async def _verified_google_claims(id_token):
    if not configured_client_ids():
        raise HTTPException(503, "Google sign-in is not configured yet")
    try:
        return await verify_google_id_token(id_token)
    except GoogleAuthError as e:
        raise HTTPException(401, str(e))

@router.post("/auth/google")
async def google_login(body: GoogleAuthIn, request: Request, session: AsyncSession = Depends(get_session)):
    if not configured_client_ids():
        raise HTTPException(503, "Google sign-in is not configured yet")
    if body.role not in ("farmer", "shop", "driver", "admin"): raise HTTPException(422, "Invalid role")
    rate_check(f"google-ip:{client_key(request)}", 50, 3600)
    claims = await _verified_google_claims(body.id_token)
    sub, email = claims["sub"], (claims.get("email") or "").lower() or None
    user = (await session.execute(select(User).where(
        User.google_sub == sub, User.role == body.role))).scalars().first()
    if body.role == "admin":
        # Google never makes anyone an admin and never links an admin by
        # email: only an admin who signed in with phone + password and
        # linked this Google account (POST /me/google) can use it, and only
        # while their phone is still in ADMIN_PHONES (#264).
        if not user or not user.is_active or not _admin_phone_ok(user):
            raise HTTPException(403, "This Google account is not linked to an admin. "
                                     "Sign in with your mobile and password, then link Google.")
        return await _auth_response(session, user, "auth.google_login")
    if not user and email:
        user = (await session.execute(select(User).where(
            User.email == email, User.role == body.role))).scalars().first()
    if not user:
        user = User(phone=None, role=body.role, name=(claims.get("name") or "")[:120],
                    email=email, google_sub=sub)
        session.add(user); await session.flush()
    else:
        if not user.is_active: raise HTTPException(401, "Account is inactive")
        if user.google_sub and user.google_sub != sub:
            raise HTTPException(409, "This email is linked to a different Google account")
        user.google_sub = sub
        if email: user.email = email
        if not user.name and claims.get("name"): user.name = claims["name"][:120]
    return await _auth_response(session, user, "auth.google_login")

@router.post("/me/google")
async def link_google(body: GoogleLinkIn, user: User = Depends(ANY), session: AsyncSession = Depends(get_session)):
    """Link a Google account to the signed-in account, so an existing phone +
    password user (or admin) can sign in with Google later instead of
    getting a second, empty account (#264)."""
    if not configured_client_ids():
        raise HTTPException(503, "Google sign-in is not configured yet")
    rate_check(f"google-link:{user.id}", 10, 3600)
    claims = await _verified_google_claims(body.id_token)
    sub, email = claims["sub"], (claims.get("email") or "").lower() or None
    if user.google_sub == sub:
        return {"linked": True, "user": user_out(user)}
    if user.google_sub:
        raise HTTPException(409, "This account is already linked to a different Google account. Unlink it first.")
    other = (await session.execute(select(User).where(
        User.google_sub == sub, User.role == user.role, User.id != user.id))).scalars().first()
    if other:
        raise HTTPException(409, "This Google account is already used by another account")
    user.google_sub = sub
    if email: user.email = email
    await audit(session, user, "auth.google_linked", "user", user.id)
    await session.commit(); await session.refresh(user)
    return {"linked": True, "user": user_out(user)}

@router.delete("/me/google")
async def unlink_google(user: User = Depends(ANY), session: AsyncSession = Depends(get_session)):
    if not user.google_sub:
        return {"linked": False, "user": user_out(user)}
    # Never leave an account with no way to sign in.
    if not user.password_hash:
        raise HTTPException(409, "Set a password before unlinking Google, or you could not sign in again")
    # The email came from Google; keeping it would let the email fallback in
    # /auth/google link the same Google account straight back.
    user.google_sub = None; user.email = None
    await audit(session, user, "auth.google_unlinked", "user", user.id)
    await session.commit(); await session.refresh(user)
    return {"linked": False, "user": user_out(user)}

@router.get("/me")
async def me(user: User = Depends(ANY)): return user_out(user)

# Non-terminal order states: someone is still owed an action on the order.
LIVE_ORDER_STATES = ("requested", "awaiting_driver", "awaiting_payment", "paid",
                     "ready", "out_for_delivery", "returning", "disputed")
# The shop still has to give money back (#710).
REFUND_OPEN = ("due", "not_received")

@router.delete("/me")
async def delete_me(user: User = Depends(ANY), session: AsyncSession = Depends(get_session)):
    # Deleting mid-order wipes the identity and suspends the shop/driver,
    # stranding the other party (e.g. a farmer who already paid the shop
    # directly). Refuse until every live order is finished or cancelled.
    shop = (await session.execute(select(Shop).where(Shop.owner_id == user.id))).scalars().first()
    drv = (await session.execute(select(Driver).where(Driver.user_id == user.id))).scalars().first()
    parties = [Order.farmer_id == user.id]
    if shop: parties.append(Order.shop_id == shop.id)
    if drv: parties.append(Order.driver_id == drv.id)
    live = (await session.execute(select(func.count()).select_from(Order).where(
        or_(*parties), Order.state.in_(LIVE_ORDER_STATES)))).scalar()
    if live:
        raise HTTPException(409, "Finish or cancel your live orders before deleting your account")
    # A shop can't leave while a farmer still waits for money (#710). The
    # farmer may leave: it is their own money.
    if shop and (await session.execute(select(func.count()).select_from(Order).where(
            Order.shop_id == shop.id, Order.refund_status.in_(REFUND_OPEN)))).scalar():
        raise HTTPException(409, "Give back the money you owe farmers before deleting your account")
    await audit(session, user, "account.delete", "user", user.id)
    # Clear every login identity, else Google/OTP login resurrects the account.
    user.is_active = False; user.name = ""; user.push_token = None
    user.phone = f"deleted-{user.id[:8]}"; user.email = None; user.contact_phone = None
    user.google_sub = None; user.password_hash = None
    if shop: shop.is_open = False; shop.status = "suspended"
    if drv: drv.is_online = False; drv.status = "suspended"
    await session.commit()
    return {"deleted": True}

@router.post("/me/push-token")
async def push_token(body: PushToken, user: User = Depends(ANY), session: AsyncSession = Depends(get_session)):
    if body.lang: user.lang = body.lang
    if body.off or body.token is None:
        if body.off: user.push_token = None
        await session.commit(); return {"ok": True}
    token = body.token.strip()
    if not token: raise HTTPException(422, "Push token is blank")
    # A token identifies one app installation: registering it here means the
    # phone changed account, so the previous account must stop receiving
    # its order pushes on this phone (#227).
    await session.execute(update(User).where(User.push_token == token, User.id != user.id)
                          .values(push_token=None))
    user.push_token = token; await session.commit(); return {"ok": True}

@router.get("/me/alerts")
async def my_alerts(user: User = Depends(ANY), session: AsyncSession = Depends(get_session),
                    limit: int = Query(20, ge=1, le=50)):
    """Newest alerts of this account (#711). The farmer app rings from this
    list while it is open, so alerts work before push is set up. `pushed`
    says that the phone was also sent a push."""
    rows = (await session.execute(select(Notification).where(Notification.user_id == user.id)
                                  .order_by(Notification.created_at.desc(), Notification.id).limit(limit))).scalars().all()
    return [{"id": n.id, "title": n.title, "body": n.body, "order_id": n.order_id,
             "pushed": n.channel == "expo", "created_at": iso(n.created_at)} for n in rows]

@router.get("/app/version")
async def app_version():
    return {"min_version": settings.min_version, "latest_version": settings.latest_version}

@router.get("/payments/adapter/status")
async def payment_status(user: User = Depends(ANY)): return adapter_status()

# ---- Catalogue ----
@router.get("/villages")
async def villages(response: Response, session: AsyncSession = Depends(get_session),
                   limit: int = Query(500, ge=1, le=1000), offset: int = Query(0, ge=0, le=10_000_000)):
    rows = (await session.execute(select(Village)
            .order_by(Village.mandal, Village.name, Village.id)
            .limit(limit).offset(offset))).scalars().all()
    response.headers["Cache-Control"] = CATALOGUE_CACHE
    return [village_out(v) for v in rows]

@router.get("/mandals")
async def mandals(response: Response, session: AsyncSession = Depends(get_session)):
    rows = (await session.execute(select(Village.mandal).distinct())).scalars().all()
    response.headers["Cache-Control"] = CATALOGUE_CACHE
    return sorted(m for m in rows if m)

@router.get("/products/{product_id}")
async def product_detail(product_id: str, response: Response,
                         session: AsyncSession = Depends(get_session)):
    product = await session.get(Product, product_id)
    if not product: raise HTTPException(404, "Product not found")
    response.headers["Cache-Control"] = CATALOGUE_CACHE
    return product_out(product)

@router.get("/products")
async def products(response: Response, session: AsyncSession = Depends(get_session),
                   limit: int = Query(100, ge=1, le=500), offset: int = Query(0, ge=0, le=10_000_000),
                   q: str = Query("", max_length=100)):
    stmt = select(Product)
    if q:
        esc = q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        like = f"%{esc}%"
        stmt = stmt.where(Product.name.ilike(like, escape="\\")
                          | Product.brand.ilike(like, escape="\\")
                          | Product.manufacturer.ilike(like, escape="\\")
                          | Product.grade.ilike(like, escape="\\"))
    # Branded shelf products first (farmers ask by brand), then category/name.
    # Ordering must be in SQL, before limit/offset: sorting the fetched page
    # in Python silently drops branded rows once the catalogue outgrows the
    # page size (#175).
    stmt = stmt.order_by(case((Product.brand != "", 0), else_=1),
                         Product.category, Product.name, Product.id)
    rows = (await session.execute(stmt.limit(limit).offset(offset))).scalars().all()
    response.headers["Cache-Control"] = CATALOGUE_CACHE
    # #750: one aggregate query so live product cards can show the honest
    # best price instead of MRP/'Price at shop' (bestOffer was demo-only).
    # Only orderable shops count (approved + licence-valid + claimed/owner
    # + open, mirroring shop_orderable), in stock and priced; urea
    # (availability-only) and any price above MRP never surface. Unknown
    # stays null. Checkout still re-validates price/stock server-side.
    best: dict[str, dict] = {}
    if rows:
        offers = (await session.execute(
            select(ShopStock, Shop).join(Shop, Shop.id == ShopStock.shop_id)
            .where(ShopStock.product_id.in_([p.id for p in rows]),
                   ShopStock.qty > 0, ShopStock.out_of_stock == False,  # noqa: E712
                   ShopStock.price_paise > 0,
                   Shop.status == "approved",
                   Shop.authorisation_expiry != None,  # noqa: E711
                   Shop.authorisation_expiry >= ist_today(),
                   Shop.owner_id != None, Shop.is_open == True)  # noqa: E711,E712
        )).all()
        by_id = {p.id: p for p in rows}
        bags = await live_bag_photos(session, BagPhoto.product_id.in_(by_id)) if settings.require_bag_company else {}
        for st, shop in offers:
            p = by_id[st.product_id]
            if p.availability_only or company_unknown(p, bags.get((shop.id, p.id))): continue
            if p.mrp_paise is not None and st.price_paise > p.mrp_paise: continue
            cand = {"price_paise": st.price_paise, "shop_id": shop.id,
                    "shop_name": shop.name, "stock_qty": st.qty}
            cur = best.get(p.id)
            if cur is None or (cand["price_paise"], cand["shop_name"], cand["shop_id"]) < \
                    (cur["price_paise"], cur["shop_name"], cur["shop_id"]):
                best[p.id] = cand
    return [product_out(p, best.get(p.id)) for p in rows]

async def live_bag_photos(session, *where):
    """{(shop_id, product_id): photo} in one query, however long the list."""
    rows = (await session.execute(select(BagPhoto).where(BagPhoto.state == "live", *where))).scalars().all()
    return {(b.shop_id, b.product_id): b for b in rows}

@router.get("/products/{product_id}/shops")
async def product_shops(product_id: str, session: AsyncSession = Depends(get_session),
                        village_id: str = None,
                        lat: float = Query(None, ge=-90, le=90), lng: float = Query(None, ge=-180, le=180)):
    product = await session.get(Product, product_id)
    if not product: raise HTTPException(404, "Product not found")
    olat, olng = await listing_origin(session, village_id, lat, lng)
    rows = (await session.execute(select(ShopStock, Shop).join(Shop, Shop.id == ShopStock.shop_id)
            .where(ShopStock.product_id == product_id))).all()
    bags = await live_bag_photos(session, BagPhoto.product_id == product_id)
    out = []
    for st, shop in rows:
        if not shop_visible(shop): continue
        dist = haversine_km(olat, olng, shop.lat, shop.lng) if olat is not None else 0.0
        out.append({"shop": shop_out_public(shop, dist), "stock": stock_out(st, bags.get((shop.id, product_id)), product), "distance_km": dist, "distanceKm": dist,
                    "price_paise": st.price_paise, "qty": st.qty, "stock_updated_at": iso(st.updated_at)})
    _rank = {"exact": 0, "village": 1, "mandal": 2}
    out.sort(key=lambda x: (round(x["distance_km"] * 2) / 2,
                            _rank.get(x["shop"].get("location_precision"), 2),
                            x["distance_km"], x["price_paise"]))
    return out

@router.get("/shops/nearby")
async def shops_nearby(session: AsyncSession = Depends(get_session),
                       lat: float = Query(None, ge=-90, le=90), lng: float = Query(None, ge=-180, le=180),
                       village_id: str = None, limit: int = Query(300, ge=1, le=500)):
    olat, olng = await listing_origin(session, village_id, lat, lng)
    shops = (await session.execute(select(Shop))).scalars().all()
    out = [shop_out_public(s, haversine_km(olat, olng, s.lat, s.lng) if olat is not None else 0.0) for s in shops if shop_visible(s)]
    _rank = {"exact": 0, "village": 1, "mandal": 2}
    out.sort(key=lambda x: (round(x["distance_km"] * 2) / 2,
                            _rank.get(x.get("location_precision"), 2),
                            x["distance_km"], x["name"]))
    return out[:limit]


@router.get("/shops/directory")
async def shops_directory(session: AsyncSession = Depends(get_session),
                          lat: float = Query(None, ge=-90, le=90), lng: float = Query(None, ge=-180, le=180),
                          limit: int = Query(300, ge=1, le=500), offset: int = Query(0, ge=0, le=10_000_000)):
    """All listings incl. unclaimed/pending (browsable, not orderable until
    claimed + licence-verified + approved). Suspended shops are hidden."""
    olat, olng = await listing_origin(session, None, lat, lng)
    shops = (await session.execute(select(Shop).where(Shop.status != "suspended"))).scalars().all()
    out = [shop_out_public(s, haversine_km(olat, olng, s.lat, s.lng) if olat is not None else 0.0) for s in shops]
    out.sort(key=lambda x: x["distance_km"])
    return out[offset:offset + limit]


@router.post("/delivery-fee/quote")
async def fee_quote(body: FeeQuote, user: User = Depends(optional_user),
                    session: AsyncSession = Depends(get_session)):
    shop = await session.get(Shop, body.shop_id)
    if not shop: raise HTTPException(404, "Shop not found")
    # #207: a half point would mix the farmer's axis with the village/shop
    # axis, and (0, 0) is the no-GPS sentinel (haversine reads it as
    # distance 0) — both quote a fee for the wrong place. Reject instead.
    if (body.lat is None) != (body.lng is None):
        raise HTTPException(422, "lat and lng must be sent together")
    if body.lat == 0 and body.lng == 0:
        raise HTTPException(422, "lat/lng (0, 0) is not a real location")
    # Mirror create_order's village resolution exactly (#151): explicit
    # village, else the farmer's profile village. Falling back to the
    # shop's own coordinates for a logged-in farmer understated the fee
    # shown at checkout versus the fee charged on the order.
    await require_village(session, body.village_id)
    village_id = body.village_id or (user.village_id if user else None)
    village = await session.get(Village, village_id) if village_id else None
    olat = body.lat if body.lat is not None else (village.lat if village else shop.lat)
    olng = body.lng if body.lng is not None else (village.lng if village else shop.lng)
    dist = haversine_km(shop.lat, shop.lng, olat, olng)
    rule = (await session.execute(select(FeeRule).where(FeeRule.active == True))).scalars().first()  # noqa
    fee = delivery_fee_paise(dist, rule, weight_kg=body.weight_kg or None)
    return {"fee_paise": fee, "feePaise": fee, "distance_km": dist}

# ---- Orders ----
async def order_for_client_key(session, farmer_id: str, body: OrderCreate):
    """The order this farmer already placed with this checkout key, or None (#709)."""
    if not body.client_key: return None
    o = (await session.execute(select(Order).where(
        Order.farmer_id == farmer_id, Order.client_key == body.client_key))).scalars().first()
    if o is None: return None
    asked: dict[str, int] = {}
    for it in body.items: asked[it.product_id] = asked.get(it.product_id, 0) + it.qty
    # The farmer may since have switched to pickup, so only shop and items
    # decide whether it is the same order.
    if o.shop_id != body.shop_id or asked != {i.product_id: i.qty for i in o.items}:
        raise HTTPException(409, "This order key was already used for a different order")
    return o

@router.post("/orders", status_code=201)
async def create_order(body: OrderCreate, response: Response, user: User = Depends(FARMER), session: AsyncSession = Depends(get_session)):
    # A repeat comes first: the shop may have closed or sold out since, but
    # this order is already in (#709).
    farmer_id = user.id
    existing = await order_for_client_key(session, farmer_id, body)
    if existing:
        response.status_code = 200
        return await enrich(session, existing, viewer="farmer")
    if body.fulfilment not in ("pickup", "delivery"): raise HTTPException(422, "fulfilment must be pickup or delivery")
    if body.delivery_slot is not None and body.delivery_slot not in ("asap", "morning", "evening"):
        raise HTTPException(422, "delivery_slot must be asap, morning or evening")
    if body.delivery_slot is not None and body.fulfilment != "delivery":
        raise HTTPException(422, "delivery_slot is for delivery orders only")
    if body.pay_plan and body.fulfilment != "delivery":
        raise HTTPException(422, "Paying at the door is for delivery orders only")
    if not body.items: raise HTTPException(422, "Order needs at least one item")
    rate_check(f"order-create:{user.id}", 60, 3600)
    shop = await session.get(Shop, body.shop_id)
    if not shop or not shop_orderable(shop):
        raise HTTPException(404, "Shop not available (unclaimed, closed, unapproved or authorisation expired)")
    await require_village(session, body.village_id)
    village_id = body.village_id or user.village_id
    if body.fulfilment == "delivery" and not village_id and not (body.address or "").strip():
        raise HTTPException(422, "Delivery needs a village or address")
    if body.fulfilment == "pickup":
        village_id = village_id or shop.village_id
    # A driver must be able to call the farmer at the door (#269). Google-only
    # farmers have no login phone, so delivery needs a contact mobile; it is
    # saved on the account and reused next time. Pickup needs none.
    contact_phone = None
    if body.fulfilment == "delivery" and not user.phone:
        if body.contact_phone:
            if not valid_phone(body.contact_phone):
                raise HTTPException(422, "Invalid contact mobile number")
            contact_phone = norm_phone(body.contact_phone)
        elif not user.contact_phone:
            raise HTTPException(422, "Delivery needs a contact mobile number for the driver")
    # Merge duplicate product lines so stock checks/reservation see totals.
    merged: dict[str, int] = {}
    for it in body.items:
        merged[it.product_id] = merged.get(it.product_id, 0) + it.qty
    if any(q > 1000 for q in merged.values()):
        raise HTTPException(422, "Quantity per product is too large")
    items, total = [], 0
    bags = await live_bag_photos(session, BagPhoto.shop_id == shop.id, BagPhoto.product_id.in_(merged))
    for product_id, qty in merged.items():
        it = type("It", (), {"product_id": product_id, "qty": qty})()
        product = await session.get(Product, it.product_id)
        if not product: raise HTTPException(404, f"Product {it.product_id} not found")
        if product.availability_only:
            raise HTTPException(422, "Urea is availability-only; use Telangana Fertilizer Booking App or MeeSeva")
        if product.subsidised and body.fulfilment == "delivery":
            raise HTTPException(422, "Subsidised products are pickup-only; verify at shop")
        stock = (await session.execute(select(ShopStock).where(
            ShopStock.shop_id == shop.id, ShopStock.product_id == product.id))).scalars().first()
        if not stock: raise HTTPException(422, f"{product.name} not stocked by this shop")
        if stock.out_of_stock or stock.qty < it.qty:
            raise HTTPException(422, f"{product.name} is out of stock at this shop")
        if stock.price_paise <= 0: raise HTTPException(422, f"{product.name} has no price set at this shop")
        if product.mrp_paise is not None and stock.price_paise > product.mrp_paise: raise HTTPException(422, "Price above MRP")
        bag = bags.get((shop.id, product.id))
        if company_unknown(product, bag):
            raise HTTPException(422, f"The shop has not said which company {product.name} is from. Call the shop")
        # Saving already refuses this; a photo and a price saved at the same moment could slip past.
        if bag and stock.price_paise > bag.printed_price_paise:
            raise HTTPException(422, f"Price above the price printed on the bag ({bag.printed_price_paise} paise)")
        total += stock.price_paise * it.qty
        items.append(OrderItem(product_id=product.id, product_name=product.name, qty=it.qty,
                               price_paise=stock.price_paise, weight_kg=product.weight_kg,
                               bag_photo_id=bag.id if bag else None))
    fee = 0
    if body.fulfilment == "delivery":
        village = await session.get(Village, village_id) if village_id else None
        dist = haversine_km(shop.lat, shop.lng, village.lat, village.lng) if village else 0
        rule = (await session.execute(select(FeeRule).where(FeeRule.active == True))).scalars().first()  # noqa
        fee = delivery_fee_paise(dist, rule, weight_kg=sum(i.weight_kg * i.qty for i in items) or None)
    drop_lat = drop_lng = None
    if body.fulfilment == "delivery":
        if (body.drop_lat is None) != (body.drop_lng is None):
            raise HTTPException(422, "drop_lat and drop_lng must be sent together")
        if body.drop_lat is not None and (body.drop_lat or body.drop_lng):
            drop_lat, drop_lng = body.drop_lat, body.drop_lng
        else:
            v = await session.get(Village, village_id) if village_id else None
            if v and v.lat and v.lng: drop_lat, drop_lng = v.lat, v.lng
    created = now()
    order = Order(farmer_id=user.id, shop_id=shop.id, village_id=village_id, fulfilment=body.fulfilment,
                  delivery_slot=body.delivery_slot,
                  drop_lat=drop_lat, drop_lng=drop_lng,
                  state="requested", address=body.address, item_total_paise=total, delivery_fee_paise=fee,
                  pickup_code=f"{secrets.randbelow(9000)+1000}",
                  delivery_otp=f"{secrets.randbelow(9000)+1000}",
                  shop_deadline=shop_deadline(created, shop.open_hour, shop.close_hour), created_at=created,
                  client_key=body.client_key, pay_plan=body.pay_plan)
    if order.delivery_otp == order.pickup_code:
        order.delivery_otp = f"{(int(order.delivery_otp) + 1) % 9000 + 1000}"
    order.items = items
    if contact_phone: user.contact_phone = contact_phone
    session.add(order)
    try: await session.flush()
    except IntegrityError:
        # Two copies arrived together and the other one won.
        await session.rollback()
        existing = await order_for_client_key(session, farmer_id, body)
        if existing is None: raise
        response.status_code = 200
        return await enrich(session, existing, viewer="farmer")
    await audit(session, user, "order.requested", "order", order.id)
    await emit_order(session, order, ORDER_EVENTS["requested"],
                     notifications=[trade_note(shop.owner_id, f"shop_new_{order.fulfilment}", order, shop)]
                     if shop.owner_id else [])
    await session.commit(); await session.refresh(order)
    return await enrich(session, order, viewer="farmer")

@router.get("/orders")
async def list_orders(user: User = Depends(ANY), session: AsyncSession = Depends(get_session),
                      limit: int = Query(100, ge=1, le=200), offset: int = Query(0, ge=0, le=10_000_000)):
    stmt = select(Order).order_by(Order.created_at.desc()).limit(limit).offset(offset)
    if user.role == "farmer": stmt = stmt.where(Order.farmer_id == user.id)
    elif user.role == "shop":
        shop = await my_shop(session, user); stmt = stmt.where(Order.shop_id == shop.id)
    elif user.role == "driver":
        drv = await my_driver(session, user); stmt = stmt.where(Order.driver_id == drv.id)
    rows = (await session.execute(stmt)).scalars().all()
    return await enrich_many(session, rows, viewer=user.role)

@router.get("/driver/offers")
async def driver_offers(user: User = Depends(DRIVER), session: AsyncSession = Depends(get_session)):
    drv = await my_driver(session, user)
    if drv.status != "approved": raise HTTPException(403, "Driver not approved")
    if driver_licence_expired(drv):
        raise HTTPException(403, "Driving licence has expired; renew it to receive trips")
    # Offline drivers get no offers: the online switch means "send me trips".
    if not drv.is_online: return []
    rows = (await session.execute(select(Order).where(Order.state == "awaiting_driver",
            Order.driver_id == None).order_by(Order.created_at).limit(100))).scalars().all()  # noqa
    home = await driver_home(session, drv)
    shops = {}
    for o in rows:
        if o.shop_id not in shops: shops[o.shop_id] = await session.get(Shop, o.shop_id)
    farmer_ids = {o.farmer_id for o in rows}
    own = {fid for fid in farmer_ids if same_person(await session.get(User, fid), user)}
    rows = [o for o in rows if within_radius(home, shops.get(o.shop_id)) and o.farmer_id not in own]
    out = await enrich_many(session, rows, viewer="driver_offer")
    remaining = max(0.0, drv.capacity_kg - await driver_load_kg(session, drv))
    for o, d in zip(rows, out):
        weight = order_weight(o)
        d["weight_kg"] = weight; d["bags"] = sum(i.qty for i in o.items)
        d["capacity_fits"] = remaining >= weight
        d["remaining_capacity_kg"] = remaining
    return out

@router.get("/orders/{order_id}")
async def order_detail(order_id: str, user: User = Depends(ANY), session: AsyncSession = Depends(get_session)):
    o = await get_order(session, order_id)
    if user.role == "farmer" and o.farmer_id != user.id: raise HTTPException(403, "Not your order")
    if user.role == "shop":
        shop = await my_shop(session, user)
        if o.shop_id != shop.id: raise HTTPException(403, "Not your shop's order")
    if user.role == "driver":
        drv = await my_driver(session, user)
        if o.driver_id == drv.id:
            return await enrich(session, o, viewer="driver")
        if o.state == "awaiting_driver" and not o.driver_id:
            return await enrich(session, o, viewer="driver_offer")
        raise HTTPException(403, "Not your trip")
    return await enrich(session, o, viewer=user.role)

@router.post("/orders/{order_id}/accept")
async def accept_order(order_id: str, user: User = Depends(SHOP), session: AsyncSession = Depends(get_session)):
    shop = await my_shop(session, user); o = await get_order(session, order_id)
    if o.shop_id != shop.id: raise HTTPException(403, "Not your shop's order")
    if o.state != "requested": raise HTTPException(409, f"Cannot accept order in state {o.state}")
    if o.shop_deadline and aware(o.shop_deadline) <= now():
        raise HTTPException(409, "Accept window expired")
    if not shop_visible(shop):
        raise HTTPException(409, "Shop authorisation expired or shop suspended")
    # Claim first (atomic), then reserve; rollback undoes both on failure,
    # so a double-tap/concurrent accept can never double-reserve stock.
    await claim_state(session, o, ("requested",), "accepted")
    if not await reserve_stock(session, o):
        await session.rollback(); raise HTTPException(409, "Insufficient stock to reserve")
    await transition(session, o, "accepted", user)
    if o.fulfilment == "delivery":
        o.driver_deadline = now() + timedelta(minutes=30)
        await transition(session, o, "awaiting_driver", user)
        # Driver fan-out is an event (#82): the relay's driver-offers
        # consumer picks eligible drivers after commit, so shop-accept
        # never waits on (or fails with) the alert path.
        await emit_trip_offered(session, o)
    else:
        o.payment_deadline = now() + timedelta(minutes=60)
        await transition(session, o, "awaiting_payment", user)
    await session.commit(); await session.refresh(o)
    return await enrich(session, o, viewer="shop")

@router.post("/orders/{order_id}/reject")
async def reject_order(order_id: str, body: RejectIn = Body(default_factory=RejectIn),
                       user: User = Depends(SHOP), session: AsyncSession = Depends(get_session)):
    shop = await my_shop(session, user); o = await get_order(session, order_id)
    if o.shop_id != shop.id: raise HTTPException(403, "Not your shop's order")
    if o.state != "requested": raise HTTPException(409, f"Cannot reject order in state {o.state}")
    o.reject_reason = body.reason
    await claim_state(session, o, ("requested",), "rejected")
    await release_stock(session, o)
    await transition(session, o, "rejected", user, body.reason)
    await session.commit(); return await enrich(session, o, viewer="shop")

@router.post("/orders/{order_id}/cancel")
async def cancel_order(order_id: str, body: CancelIn = Body(default_factory=CancelIn),
                       user: User = Depends(FARMER), session: AsyncSession = Depends(get_session)):
    """Farmer cancels before paying. After "I have paid", only with not_paid:
    the farmer says no money was sent, so there is nothing to give back."""
    o = await get_order(session, order_id)
    if o.farmer_id != user.id: raise HTTPException(403, "Not your order")
    if o.state not in ("requested", "accepted", "awaiting_driver", "awaiting_payment"):
        raise HTTPException(409, f"Cannot cancel order in state {o.state}")
    if payment_confirmed(o):
        raise HTTPException(409, "The shop confirmed your payment; ask the shop to cancel and give your money back")
    declared = o.payment_declared
    if declared and not body.not_paid:
        raise HTTPException(409, "Payment already declared; raise a dispute instead of cancelling")
    # The state read above and the payment flag must both still hold: a
    # payment or a confirmation that lands meanwhile wins.
    await claim_state(session, o, (o.state,), "cancelled", Order.__table__.c.payment_declared == declared)
    if declared:
        o.payment_declared = False; o.payment_refused_at = None
        await audit(session, user, "order.payment_withdrawn", "order", o.id, "farmer says no money was sent")
    o.cancelled_by = "farmer"; o.previous_state = None
    await release_stock(session, o)
    await transition(session, o, "cancelled", user)
    await session.commit(); return await enrich(session, o, viewer="farmer")

SHOP_CANCELLABLE = ("accepted", "awaiting_driver", "awaiting_payment", "paid", "ready")
# The bags are not there to sell, so cancelling must not put them back on sale.
NOT_RESTOCKED_REASONS = ("out_of_stock", "damaged")

@router.post("/orders/{order_id}/shop-cancel")
async def shop_cancel_order(order_id: str, body: ShopCancelIn, user: User = Depends(SHOP),
                            session: AsyncSession = Depends(get_session)):
    """Shop calls off an accepted order while the bags are still in the shop
    (#710). If the farmer's money came, the shop owes it back."""
    shop = await my_shop(session, user); o = await get_order(session, order_id)
    if o.shop_id != shop.id: raise HTTPException(403, "Not your shop's order")
    if o.state not in SHOP_CANCELLABLE: raise HTTPException(409, f"Cannot cancel order in state {o.state}")
    confirmed, declared = payment_confirmed(o), o.payment_declared
    if fee_first(o):
        # Only the fee can have been paid before the bags leave. The driver
        # keeps it, so the shop that calls the order off makes it good.
        o.fee_refund = owed = bool(o.fee_received or declared)
        await claim_state(session, o, (o.state,), "cancelled", Order.__table__.c.payment_declared == declared,
                          Order.__table__.c.fee_received == o.fee_received)
        return await finish_shop_cancel(session, o, user, body.reason, owed, declared and not o.fee_received)
    if confirmed and body.payment_received is False:
        raise HTTPException(409, "You confirmed this payment, so it must be given back")
    if declared and not confirmed and body.payment_received is None:
        raise HTTPException(422, "Say whether the farmer's payment has come")
    owed = confirmed or bool(body.payment_received)
    await claim_state(session, o, (o.state,), "cancelled", Order.__table__.c.payment_declared == declared)
    return await finish_shop_cancel(session, o, user, body.reason, owed, declared)

async def finish_shop_cancel(session, o, user, reason, owed, declared):
    o.cancel_reason = reason; o.cancelled_by = "shop"
    o.previous_state = None; o.driver_timeout_offer = False
    if owed: set_refund(o, "due")
    elif declared: o.payment_refused_at = now()
    if reason in NOT_RESTOCKED_REASONS: o.stock_reserved = False
    else: await release_stock(session, o)
    await transition(session, o, "cancelled", user, f"by shop: {reason}" + ("; refund due" if owed else ""))
    await session.commit(); return await enrich(session, o, viewer="shop")

@router.post("/orders/{order_id}/switch-to-pickup")
async def switch_pickup(order_id: str, user: User = Depends(FARMER), session: AsyncSession = Depends(get_session)):
    o = await get_order(session, order_id)
    if o.farmer_id != user.id: raise HTTPException(403, "Not your order")
    if o.state != "awaiting_driver": raise HTTPException(409, "Only awaiting_driver orders can switch to pickup")
    target = o.previous_state if o.previous_state in ("paid", "ready") else "awaiting_payment"
    await claim_state(session, o, ("awaiting_driver",), target)
    # Keep a record of the fee being dropped: after a hand-back the first
    # driver may already have been paid outside the app.
    waived = o.delivery_fee_paise
    o.fulfilment = "pickup"; o.delivery_fee_paise = 0; o.driver_timeout_offer = False
    o.delivery_slot = None  # pickup has no delivery window
    o.pay_plan = None  # no trip, no fee: the farmer pays the shop as for any pickup
    o.previous_state = None
    if target == "awaiting_payment": o.payment_deadline = now() + timedelta(minutes=60)
    await transition(session, o, target, user,
                     f"switched to pickup; delivery fee {waived} paise waived; fee_received={o.fee_received}")
    await session.commit(); return await enrich(session, o, viewer="farmer")

@router.post("/orders/{order_id}/driver-accept")
async def driver_accept(order_id: str, user: User = Depends(DRIVER), session: AsyncSession = Depends(get_session)):
    drv = await my_driver(session, user)
    if drv.status != "approved": raise HTTPException(403, "Driver not approved")
    if driver_licence_expired(drv):
        raise HTTPException(403, "Driving licence has expired; renew it to accept trips")
    o = await get_order(session, order_id)
    if o.state != "awaiting_driver" or o.driver_id: raise HTTPException(409, "Trip not available")
    weight = order_weight(o)
    if drv.capacity_kg < weight:
        raise HTTPException(422, f"Vehicle capacity {drv.capacity_kg}kg cannot carry {weight}kg")
    load = await driver_load_kg(session, drv)
    if drv.capacity_kg < weight + load:
        raise HTTPException(422, f"Vehicle capacity {drv.capacity_kg}kg cannot carry {weight}kg "
                                 f"on top of {load}kg already accepted")
    if not drv.is_online: raise HTTPException(409, "Go online to accept trips")
    if await is_own_order(session, o, user):
        raise HTTPException(403, "You cannot deliver your own order")
    if not within_radius(await driver_home(session, drv), await session.get(Shop, o.shop_id)):
        raise HTTPException(403, "Trip is outside your area")
    if fee_first(o) and not drv.upi_id:
        raise HTTPException(409, "Add your UPI ID first: the farmer pays your fee before you start")
    # A trip handed back after payment goes straight back to where it was.
    target = o.previous_state if o.previous_state in ("paid", "ready") else "awaiting_payment"
    values = dict(driver_id=drv.id, state=target, driver_timeout_offer=False, updated_at=now())
    if target == "awaiting_payment": values["payment_deadline"] = now() + timedelta(minutes=60)
    else: values["previous_state"] = None
    # Atomic claim: two drivers racing -> exactly one wins the trip.
    t = Order.__table__
    res = await session.execute(
        update(t).where(t.c.id == o.id, t.c.state == "awaiting_driver",
                        t.c.driver_id == None)  # noqa: E711
        .values(**values))
    if res.rowcount != 1:
        await session.rollback(); raise HTTPException(409, "Trip already taken")
    await session.refresh(o)
    await transition(session, o, target, user, "driver accepted"
                     + (" before payment" if target == "awaiting_payment" else " (reassigned)"),
                     event_type="order.driver_accepted.v1")
    await session.commit(); return await enrich(session, o, viewer="driver")

@router.post("/orders/{order_id}/pay")
async def pay_order(order_id: str, body: PayIn, user: User = Depends(FARMER), session: AsyncSession = Depends(get_session)):
    o = await get_order(session, order_id)
    if o.farmer_id != user.id: raise HTTPException(403, "Not your order")
    if paying_bags(o): return await pay_bags(session, o, user, body.method)
    if o.state != "awaiting_payment":
        raise HTTPException(409, "Payment is only allowed after shop accepts and (for delivery) a driver accepts")
    if o.payment_declared:
        raise HTTPException(409, "Payment already declared")
    if o.payment_deadline and aware(o.payment_deadline) <= now():
        raise HTTPException(409, "Payment window expired")
    if body.method not in ("upi", "cash"): raise HTTPException(422, "method must be upi or cash")
    if body.method == "cash" and o.fulfilment != "pickup": raise HTTPException(422, "Cash is pickup only")
    # Atomic: a cancel or expiry that lands meanwhile wins, so a closed order
    # never ends up marked as paid (#710).
    t = Order.__table__
    await claim_state(session, o, ("awaiting_payment",), "awaiting_payment", t.c.payment_declared == False)  # noqa: E712
    o.payment_method = body.method; o.payment_declared = True
    await audit(session, user, "order.payment_declared", "order", o.id, body.method)
    shop = await session.get(Shop, o.shop_id)
    if fee_first(o):
        drv = await session.get(Driver, o.driver_id) if o.driver_id else None
        told = trade_note(drv.user_id if drv else None, "driver_fee_sent", o, shop)
    else:
        told = trade_note(shop.owner_id if shop else None,
                          "shop_pays_cash" if body.method == "cash" else "shop_paid_upi", o, shop)
    await emit_order(session, o, "order.payment_declared.v1", method=body.method, notifications=[told])
    await session.commit(); return await enrich(session, o, viewer="farmer")

async def pay_bags(session, o, user, method):
    """At the door (fee first): the farmer has checked the bags and paid the shop."""
    if method != "upi": raise HTTPException(422, "Pay for the bags by UPI, so the shop can see it at once")
    if o.payment_declared: raise HTTPException(409, "Payment already declared")
    t = Order.__table__
    await claim_state(session, o, ("out_for_delivery",), "out_for_delivery", t.c.payment_declared == False)  # noqa: E712
    o.payment_method = method; o.payment_declared = True
    await audit(session, user, "order.payment_declared", "order", o.id, "bags, at the door")
    shop = await session.get(Shop, o.shop_id)
    await emit_order(session, o, "order.payment_declared.v1", method=method,
                     notifications=[trade_note(shop.owner_id if shop else None, "shop_paid_door", o, shop)])
    await session.commit(); return await enrich(session, o, viewer="farmer")

async def my_fee_trip(session, user, order_id):
    drv = await my_driver(session, user); o = await get_order(session, order_id)
    if o.driver_id != drv.id: raise HTTPException(403, "Not your trip")
    if not (fee_first(o) and o.state == "awaiting_payment"): raise HTTPException(409, "No fee is waiting on this trip")
    return o

@router.post("/orders/{order_id}/confirm-fee")
async def confirm_fee(order_id: str, user: User = Depends(DRIVER), session: AsyncSession = Depends(get_session)):
    """Fee first: the driver has the fee, so the shop packs and the trip starts."""
    o = await my_fee_trip(session, user, order_id)
    if not (o.payment_declared or o.payment_refused_at): raise HTTPException(409, "Farmer has not declared payment yet")
    await claim_state(session, o, ("awaiting_payment",), "paid")
    o.fee_received = True; o.fee_method = "upi"
    clear_payment(o)
    await transition(session, o, "paid", user, "delivery fee received", event_type="order.fee_confirmed.v1")
    await session.commit(); return await enrich(session, o, viewer="driver")

@router.post("/orders/{order_id}/fee-not-received")
async def fee_not_received(order_id: str, user: User = Depends(DRIVER), session: AsyncSession = Depends(get_session)):
    """The farmer tapped "I have paid" but the fee has not come: a fresh hour
    to pay, cancel or complain, as for a shop (#710)."""
    o = await my_fee_trip(session, user, order_id)
    if not o.payment_declared: raise HTTPException(409, "Farmer has not declared payment yet")
    await claim_state(session, o, ("awaiting_payment",), "awaiting_payment",
                      Order.__table__.c.payment_declared == True)  # noqa: E712
    o.payment_declared = False; o.payment_refused_at = now()
    o.payment_deadline = now() + timedelta(minutes=60)
    await audit(session, user, "order.payment_refused", "order", o.id, "delivery fee")
    await emit_order(session, o, "order.payment_refused.v1", notifications=[farmer_note(o, "fee_refused")])
    await session.commit(); return await enrich(session, o, viewer="driver")

async def trip_driver_note(session, o, key, shop):
    drv = await session.get(Driver, o.driver_id) if o.driver_id else None
    return trade_note(drv.user_id if drv else None, key, o, shop)

async def confirm_bags(session, o, user, shop):
    """Rule 3: only now does the farmer's app show the code for the driver."""
    if not paying_bags(o) or not (o.payment_declared or o.payment_refused_at):
        raise HTTPException(409, "Farmer has not declared payment yet")
    await claim_state(session, o, ("out_for_delivery",), "out_for_delivery", Order.__table__.c.bags_paid_at == None)  # noqa: E711
    o.payment_declared = True; o.payment_refused_at = None; o.bags_paid_at = now()
    await audit(session, user, "order.bags_paid", "order", o.id, "at the door")
    await emit_order(session, o, "order.payment_confirmed.v1", notifications=[
        farmer_note(o, "bags_paid", shop), await trip_driver_note(session, o, "driver_bags_paid", shop)])
    await session.commit(); return await enrich(session, o, viewer="shop")

@router.post("/orders/{order_id}/confirm-payment")
async def confirm_payment(order_id: str, user: User = Depends(SHOP), session: AsyncSession = Depends(get_session)):
    shop = await my_shop(session, user); o = await get_order(session, order_id)
    if o.shop_id != shop.id: raise HTTPException(403, "Not your shop's order")
    if fee_first(o): return await confirm_bags(session, o, user, shop)
    # After "the money has not come" the shop may still find it and confirm.
    if o.state != "awaiting_payment" or not (o.payment_declared or o.payment_refused_at):
        raise HTTPException(409, "Farmer has not declared payment yet")
    await claim_state(session, o, ("awaiting_payment",), "paid")
    o.payment_declared = True; o.payment_refused_at = None
    await transition(session, o, "paid", user)
    await session.commit(); return await enrich(session, o, viewer="shop")

@router.post("/orders/{order_id}/payment-not-received")
async def payment_not_received(order_id: str, user: User = Depends(SHOP), session: AsyncSession = Depends(get_session)):
    """The farmer tapped "I have paid" but the money has not come (#710). The
    farmer gets a fresh 60 minutes to pay, cancel or complain; if nothing
    happens the order expires and the stock comes back."""
    shop = await my_shop(session, user); o = await get_order(session, order_id)
    if o.shop_id != shop.id: raise HTTPException(403, "Not your shop's order")
    if fee_first(o):
        if not paying_bags(o) or not o.payment_declared:
            raise HTTPException(409, "Farmer has not declared payment yet")
        await claim_state(session, o, ("out_for_delivery",), "out_for_delivery",
                          Order.__table__.c.payment_declared == True, Order.__table__.c.bags_paid_at == None)  # noqa: E711,E712
        o.payment_declared = False; o.payment_refused_at = now()
        await audit(session, user, "order.payment_refused", "order", o.id, "bags, at the door")
        await emit_order(session, o, "order.payment_refused.v1", notifications=[
            farmer_note(o, "payment_refused", shop), await trip_driver_note(session, o, "driver_bags_not_paid", shop)])
        await session.commit(); return await enrich(session, o, viewer="shop")
    if o.state != "awaiting_payment" or not o.payment_declared:
        raise HTTPException(409, "Farmer has not declared payment yet")
    await claim_state(session, o, ("awaiting_payment",), "awaiting_payment",
                      Order.__table__.c.payment_declared == True)  # noqa: E712
    o.payment_declared = False; o.payment_refused_at = now()
    o.payment_deadline = now() + timedelta(minutes=60)
    await audit(session, user, "order.payment_refused", "order", o.id, o.payment_method or "")
    await emit_order(session, o, "order.payment_refused.v1", notifications=[farmer_note(o, "payment_refused", shop)])
    await session.commit(); return await enrich(session, o, viewer="shop")

async def claim_refund(session, o, from_statuses, status, method=None):
    """Atomic refund step, same pattern as claim_state."""
    t = Order.__table__
    res = await session.execute(update(t).where(t.c.id == o.id, t.c.refund_status.in_(from_statuses))
                                .values(refund_status=status, updated_at=now()))
    if res.rowcount != 1:
        await session.rollback(); raise HTTPException(409, "Refund state changed; please refresh")
    set_refund(o, status, method)

@router.post("/orders/{order_id}/refund-given")
async def refund_given(order_id: str, body: RefundGivenIn, user: User = Depends(SHOP),
                       session: AsyncSession = Depends(get_session)):
    """Shop records that it gave the farmer's money back, outside the app."""
    shop = await my_shop(session, user); o = await get_order(session, order_id)
    if o.shop_id != shop.id: raise HTTPException(403, "Not your shop's order")
    if o.refund_status not in REFUND_OPEN: raise HTTPException(409, "No refund is waiting on this order")
    await claim_refund(session, o, REFUND_OPEN, "given", body.method)
    await audit(session, user, "order.refund_given", "order", o.id, body.method)
    await emit_order(session, o, "order.refund_given.v1", method=body.method,
                     notifications=[farmer_note(o, "refund_given", shop)])
    await session.commit(); return await enrich(session, o, viewer="shop")

@router.post("/orders/{order_id}/refund-received")
async def refund_received(order_id: str, body: RefundReceivedIn, user: User = Depends(FARMER),
                          session: AsyncSession = Depends(get_session)):
    """Farmer confirms the money came back, or says it has not."""
    o = await get_order(session, order_id)
    if o.farmer_id != user.id: raise HTTPException(403, "Not your order")
    allowed = ("due", "given", "not_received") if body.received else ("given",)
    if o.refund_status not in allowed: raise HTTPException(409, "No refund is waiting on this order")
    status = "received" if body.received else "not_received"
    await claim_refund(session, o, allowed, status)
    await audit(session, user, f"order.refund_{status}", "order", o.id)
    shop = await session.get(Shop, o.shop_id)
    text = ("Refund confirmed", "The farmer got the money back.") if body.received else (
        "Refund not received", "The farmer says the money has not come back. Please check.")
    await emit_order(session, o, f"order.refund_{status}.v1",
                     notifications=[note(shop.owner_id, *text, o.id)] if shop and shop.owner_id else [])
    await session.commit(); return await enrich(session, o, viewer="farmer")

@router.post("/orders/{order_id}/ready")
async def ready_order(order_id: str, body: ReadyIn = Body(default_factory=ReadyIn),
                      user: User = Depends(SHOP), session: AsyncSession = Depends(get_session)):
    shop = await my_shop(session, user); o = await get_order(session, order_id)
    if o.shop_id != shop.id: raise HTTPException(403, "Not your shop's order")
    if o.state != "paid": raise HTTPException(409, f"Cannot mark ready from {o.state}")
    if body.bill_photo_url: o.bill_photo_url = body.bill_photo_url
    await claim_state(session, o, ("paid",), "ready")
    await transition(session, o, "ready", user)
    await session.commit(); return await enrich(session, o, viewer="shop")

@router.post("/orders/{order_id}/collect")
async def collect_order(order_id: str, body: CollectIn, user: User = Depends(SHOP), session: AsyncSession = Depends(get_session)):
    shop = await my_shop(session, user); o = await get_order(session, order_id)
    if o.shop_id != shop.id: raise HTTPException(403, "Not your shop's order")
    if o.state != "ready": raise HTTPException(409, f"Cannot collect from {o.state}")
    check_code(o.id, "collect", body.code, o.pickup_code)
    target = "collected" if o.fulfilment == "pickup" else "out_for_delivery"
    await claim_state(session, o, ("ready",), target)
    await transition(session, o, target, user)
    await session.commit(); return await enrich(session, o, viewer="shop")

SUPPORT_CODE_TTL = timedelta(minutes=30)

def _support_hash(order_id, code):
    return hmac.new(settings.jwt_secret.encode(), f"delivery-support:{order_id}:{code}".encode(),
                    "sha256").hexdigest()

def support_code_matches(o, given):
    """True when `given` is the unexpired one-time support code for this order (#42).
    Six digits, so it can't collide with the farmer's four-digit OTP."""
    g = str(given or "").strip()
    if not (o.support_code_hash and o.support_code_expires_at and len(g) == 6 and g.isdigit()): return False
    if aware(o.support_code_expires_at) <= now(): return False
    return hmac.compare_digest(_support_hash(o.id, g), o.support_code_hash)

@router.post("/orders/{order_id}/deliver")
async def deliver_order(order_id: str, body: DeliverIn, user: User = Depends(DRIVER), session: AsyncSession = Depends(get_session)):
    drv = await my_driver(session, user); o = await get_order(session, order_id)
    if o.driver_id != drv.id: raise HTTPException(403, "Not your trip")
    if o.state != "out_for_delivery": raise HTTPException(409, f"Cannot deliver from {o.state}")
    if body.fee_method not in (None, "cash", "upi"): raise HTTPException(422, "fee_method must be cash or upi")
    if not code_visible(o): raise HTTPException(409, "The shop has not got the bag money yet. Do not leave the bags")
    used_support = support_code_matches(o, body.otp)
    if not used_support: check_code(o.id, "deliver", body.otp, o.delivery_otp)
    if not fee_first(o):  # paid and confirmed before the trip
        o.fee_received = body.fee_received
        if body.fee_received: o.fee_method = body.fee_method
    await claim_state(session, o, ("out_for_delivery",), "delivered")
    o.delivered_at = now()
    if body.photo_url: o.handover_photo_url = body.photo_url
    proof = ""
    # A point needs both halves; (0,0) is the sea off Africa, not a village.
    if body.lat is not None and body.lng is not None and (body.lat, body.lng) != (0, 0):
        o.handover_lat = body.lat; o.handover_lng = body.lng
        if o.drop_lat is not None and o.drop_lng is not None:
            proof = f"; handover {haversine_km(body.lat, body.lng, o.drop_lat, o.drop_lng):.2f} km from drop point"
    if body.photo_url: proof += "; handover photo"
    if used_support:
        o.support_code_hash = None; o.support_code_expires_at = None  # single use
        await audit(session, user, "order.delivered_with_support_code", "order", o.id, "farmer OTP not used")
    await transition(session, o, "delivered", user,
                     f"fee_received={o.fee_received}" + (" via support code" if used_support else "") + proof)
    await session.commit(); return await enrich(session, o, viewer="driver")

@router.post("/orders/{order_id}/rate")
async def rate_order(order_id: str, body: RateIn, user: User = Depends(FARMER), session: AsyncSession = Depends(get_session)):
    o = await get_order(session, order_id)
    if o.farmer_id != user.id: raise HTTPException(403, "Not your order")
    if o.state not in ("collected", "delivered"): raise HTTPException(409, "Rate after collection/delivery")
    o.rating = body.stars; o.rating_comment = body.comment
    await session.flush()
    # Keep shop.rating a real average of rated orders (was static seed value).
    avg = (await session.execute(select(func.avg(Order.rating)).where(
        Order.shop_id == o.shop_id, Order.rating != None))).scalar()  # noqa: E711
    shop = await session.get(Shop, o.shop_id)
    if shop and avg is not None: shop.rating = round(float(avg), 2)
    await audit(session, user, "order.rated", "order", o.id, str(body.stars))
    await session.commit(); return await enrich(session, o, viewer="farmer")

@router.post("/orders/{order_id}/rate-driver")
async def rate_driver(order_id: str, body: RateDriverIn, user: User = Depends(FARMER),
                      session: AsyncSession = Depends(get_session)):
    """Farmer rates the driver after delivery (#48). Separate from the shop
    rating; the driver's average is recomputed from real ratings only."""
    o = await get_order(session, order_id)
    if o.farmer_id != user.id: raise HTTPException(403, "Not your order")
    if o.state != "delivered" or not o.driver_id: raise HTTPException(409, "Rate the driver after delivery")
    o.driver_rating = body.stars
    await session.flush()
    avg, count = (await session.execute(select(func.avg(Order.driver_rating), func.count(Order.driver_rating))
                                        .where(Order.driver_id == o.driver_id,
                                               Order.driver_rating != None))).one()  # noqa: E711
    drv = await session.get(Driver, o.driver_id)
    if drv:
        drv.rating = round(float(avg), 2) if avg is not None else None
        drv.rating_count = int(count or 0)
    await audit(session, user, "order.driver_rated", "order", o.id, str(body.stars))
    await session.commit(); return await enrich(session, o, viewer="farmer")

@router.post("/orders/{order_id}/address-flag")
async def flag_address(order_id: str, body: AddressFlagIn, user: User = Depends(DRIVER),
                       session: AsyncSession = Depends(get_session)):
    """Assigned driver notes that the drop point was hard to reach (#48).
    The next driver for this farmer and village sees it."""
    drv = await my_driver(session, user); o = await get_order(session, order_id)
    if o.driver_id != drv.id: raise HTTPException(403, "Not your trip")
    if body.kind not in ADDRESS_FLAGS: raise HTTPException(422, "Invalid address flag")
    if o.state not in ("out_for_delivery", "delivered", "returning", "returned"):
        raise HTTPException(409, "Flag the address once you have gone to the drop point")
    o.address_flag = body.kind
    o.address_flag_note = (body.note or "").strip() or None
    o.address_flag_at = now()
    await audit(session, user, "order.address_flagged", "order", o.id, body.kind)
    await session.commit(); return await enrich(session, o, viewer="driver")

@router.post("/orders/{order_id}/dispute")
async def dispute_order(order_id: str, body: DisputeIn, user: User = Depends(FARMER), session: AsyncSession = Depends(get_session)):
    o = await get_order(session, order_id)
    if o.farmer_id != user.id: raise HTTPException(403, "Not your order")
    if o.state == "awaiting_payment" and (o.payment_declared or o.payment_refused_at):
        pass  # paid but shop never confirmed: farmer must have a remedy
    elif o.fee_back_at and o.state in ("awaiting_driver", "awaiting_payment", "expired", "cancelled"):
        pass  # a driver said the fee was sent back, and it may not have come
    elif o.state == "expired" and o.payment_deadline:
        pass  # may have paid just as the time ran out (#710)
    elif o.state == "cancelled" and (o.payment_refused_at or o.refund_status in REFUND_OPEN + ("given",)):
        pass  # money is still in question after the order ended (#710)
    elif o.state not in ("paid", "ready", "collected", "out_for_delivery", "delivered", "returning", "returned"):
        raise HTTPException(409, f"Cannot dispute from {o.state}")
    prev = o.state
    await claim_state(session, o, (prev,), "disputed")
    o.previous_state = prev; o.dispute_reason = body.reason
    session.add(Dispute(order_id=o.id, reason=body.reason))
    await transition(session, o, "disputed", user, body.reason)
    await session.commit(); return await enrich(session, o, viewer="farmer")

@router.post("/orders/{order_id}/report")
async def report_order(order_id: str, body: ReportIn, user: User = Depends(DRIVER), session: AsyncSession = Depends(get_session)):
    drv = await my_driver(session, user); o = await get_order(session, order_id)
    if o.driver_id != drv.id: raise HTTPException(403, "Not your trip")
    if body.kind not in REPORT_KINDS: raise HTTPException(422, "Invalid report kind")
    allowed = ("awaiting_payment", "paid", "ready", "out_for_delivery")
    if body.kind in URGENT_REPORT_KINDS: allowed = allowed + ("returning",)
    if o.state not in allowed:
        raise HTTPException(409, f"Cannot report from {o.state}")
    if body.kind == "farmer_unavailable" and o.state != "out_for_delivery":
        raise HTTPException(409, "Report the farmer missing only at the drop point")
    if o.report_kind == "farmer_unavailable" and body.kind != "farmer_unavailable":
        # Keep the "farmer not available" report (its time starts the return
        # wait); add the newer problem to its note instead of replacing it.
        o.report_note = " · ".join(x for x in (REPORT_KINDS[body.kind], body.note, o.report_note) if x)[:500]
    else:
        o.report_kind = body.kind; o.report_note = body.note
        o.report_photo_url = body.photo_url; o.report_at = now()
    where = (f" at {o.driver_lat:.5f},{o.driver_lng:.5f}" if o.driver_lat is not None and o.driver_lng is not None
             and o.state in LIVE_LOCATION_STATES else "")
    await audit(session, user, "order.report", "order", o.id, body.kind + where)
    # Reports used to be saved and shown to nobody: tell whoever must act.
    label = REPORT_KINDS[body.kind]
    shop = await session.get(Shop, o.shop_id)
    if shop and shop.owner_id: await notify(session, shop.owner_id, "Driver report", label, o.id)
    alert = farmer_note(o, "driver_waiting" if body.kind == "farmer_unavailable" else "driver_report", shop)
    await notify(session, **alert)
    if body.kind in URGENT_REPORT_KINDS:
        admins = (await session.execute(select(User.id).where(
            User.role == "admin", User.is_active == True))).scalars().all()  # noqa: E712
        for admin_id in admins:
            await notify(session, admin_id, "Urgent: " + label,
                         f"{drv.name or 'Driver'} ({drv.phone or 'no phone'}), order {o.id}{where}", o.id)
    await session.commit(); return await enrich(session, o, viewer="driver")

REPORT_KINDS = {
    "damage": "Bags damaged",
    "farmer_unavailable": "Driver is at the drop point and cannot reach the farmer",
    "bag_mismatch": "Bags at the shop do not match the order",
    "breakdown": "Driver's vehicle broke down",
    "wrong_items": "Wrong items at the shop",
    "shop_closed": "Driver found the shop closed",
    "road_blocked": "Road to the farmer is blocked",
    "accident": "Accident during the trip",
    "fee_dispute": "Farmer disputes the delivery fee",
    "emergency": "Driver pressed the emergency button",
}
# Reports that also go straight to the admins (#45).
URGENT_REPORT_KINDS = ("accident", "emergency")

async def release_trip(session, o, actor, reason):
    """Hand a trip back before pickup: the order waits for a new driver."""
    if o.state not in ("awaiting_payment", "paid", "ready") or not o.driver_id:
        raise HTTPException(409, f"Cannot release a trip in state {o.state}")
    prev = o.state
    # Fee first: the fee was this driver's, so the next one is paid afresh.
    had_fee = fee_first(o) and (o.fee_received or o.payment_declared)
    fresh = dict(fee_received=False, fee_method=None, payment_declared=False, payment_method=None,
                 payment_refused_at=None, fee_back_at=now() if had_fee else o.fee_back_at) if fee_first(o) else {}
    t = Order.__table__
    res = await session.execute(
        update(t).where(t.c.id == o.id, t.c.state == prev, t.c.driver_id == o.driver_id)
        .values(driver_id=None, state="awaiting_driver", driver_timeout_offer=False,
                previous_state=prev if prev in ("paid", "ready") and not fee_first(o) else None, **fresh,
                driver_deadline=now() + timedelta(minutes=30), updated_at=now()))
    if res.rowcount != 1:
        await session.rollback(); raise HTTPException(409, "Order state changed; please refresh")
    old_driver = await session.get(Driver, o.driver_id)
    await session.refresh(o)
    await transition(session, o, "awaiting_driver", actor, f"driver released: {reason or 'no reason'}"
                     + ("; fee to be sent back by the driver" if had_fee else ""),
                     event_type=FEE_RETURNED if had_fee else None)
    if old_driver and old_driver.user_id:
        await notify(session, old_driver.user_id, "Trip released", reason or "", o.id)
    # Re-offer as an event (#82), excluding the driver who handed it back.
    await emit_trip_offered(session, o,
                            exclude_driver_id=old_driver.id if old_driver else None)

@router.post("/orders/{order_id}/driver-release")
async def driver_release(order_id: str, body: ReleaseIn = Body(default_factory=ReleaseIn),
                         user: User = Depends(DRIVER), session: AsyncSession = Depends(get_session)):
    drv = await my_driver(session, user); o = await get_order(session, order_id)
    if o.driver_id != drv.id: raise HTTPException(403, "Not your trip")
    if not body.reason.strip(): raise HTTPException(422, "Give a reason for handing back the trip")
    if fee_first(o) and (o.fee_received or o.payment_declared) and not body.fee_returned:
        raise HTTPException(409, "Send the farmer's delivery fee back first, then hand back the trip")
    await release_trip(session, o, user, body.reason.strip())
    await session.commit(); return await enrich(session, o, viewer="driver_offer")

@router.post("/orders/{order_id}/loaded")
async def order_loaded(order_id: str, body: LoadedIn, user: User = Depends(DRIVER),
                       session: AsyncSession = Depends(get_session)):
    """Driver's bag check at the shop, against the itemised order."""
    drv = await my_driver(session, user); o = await get_order(session, order_id)
    if o.driver_id != drv.id: raise HTTPException(403, "Not your trip")
    if o.state not in ("paid", "ready", "out_for_delivery"):
        raise HTTPException(409, f"Cannot check bags in state {o.state}")
    expected = sum(i.qty for i in o.items)
    if body.bags_counted != expected:
        raise HTTPException(422, f"Bag count {body.bags_counted} does not match the order ({expected})")
    o.loaded_at = now()
    if body.photo_url: o.loading_photo_url = body.photo_url  # re-check keeps proof
    await audit(session, user, "order.loaded", "order", o.id, f"bags={expected}")
    await session.commit(); return await enrich(session, o, viewer="driver")

@router.post("/orders/{order_id}/return-start")
async def return_start(order_id: str, user: User = Depends(DRIVER), session: AsyncSession = Depends(get_session)):
    """After "farmer not available" and the wait, take the bags back to the shop."""
    drv = await my_driver(session, user); o = await get_order(session, order_id)
    if o.driver_id != drv.id: raise HTTPException(403, "Not your trip")
    if o.state != "out_for_delivery": raise HTTPException(409, f"Cannot return from {o.state}")
    if paying_bags(o) and o.payment_declared:
        raise HTTPException(409, "The farmer says the bags are paid. Ask the shop to check first")
    if o.report_kind != "farmer_unavailable" or not o.report_at:
        raise HTTPException(409, "Report the farmer not available first")
    wait_until = return_after(o)
    if wait_until > now():
        mins = int((wait_until - now()).total_seconds() // 60) + 1
        raise HTTPException(409, f"Wait {mins} more minutes for the farmer before returning")
    await claim_state(session, o, ("out_for_delivery",), "returning")
    await transition(session, o, "returning", user, "farmer not available")
    await session.commit(); return await enrich(session, o, viewer="driver")

@router.post("/orders/{order_id}/refuse")
async def refuse_bags(order_id: str, body: RefuseIn, user: User = Depends(FARMER), session: AsyncSession = Depends(get_session)):
    """Fee first: the farmer checked the bags at the door and does not take
    them. The driver keeps the fee; for a bad bag the shop pays it back."""
    o = await get_order(session, order_id)
    if o.farmer_id != user.id: raise HTTPException(403, "Not your order")
    if not paying_bags(o): raise HTTPException(409, "You can send the bags back only at the door, before paying for them")
    if o.payment_declared: raise HTTPException(409, "You said the bags are paid. Report a problem instead")
    await claim_state(session, o, ("out_for_delivery",), "returning", Order.__table__.c.payment_declared == False)  # noqa: E712
    o.refuse_reason = body.reason; o.refuse_note = (body.note or "").strip() or None
    o.fee_refund = REFUSE_REASONS[body.reason]
    await transition(session, o, "returning", user, f"refused at the door: {body.reason}", event_type="order.refused.v1")
    await session.commit(); return await enrich(session, o, viewer="farmer")

@router.post("/orders/{order_id}/confirm-return")
async def confirm_return(order_id: str, user: User = Depends(SHOP), session: AsyncSession = Depends(get_session)):
    """Shop confirms the bags are back: stock goes back on the shelf."""
    shop = await my_shop(session, user); o = await get_order(session, order_id)
    if o.shop_id != shop.id: raise HTTPException(403, "Not your shop's order")
    if o.state != "returning": raise HTTPException(409, f"Cannot confirm return from {o.state}")
    await claim_state(session, o, ("returning",), "returned")
    await release_stock(session, o)
    # The shop now has both the bags and the money (#710). An admin decision
    # already on the order stands.
    # Fee first: often nothing is owed, as the bags were never paid for.
    if o.refund_status is None and refund_amount(o) > 0: set_refund(o, "due")
    await transition(session, o, "returned", user, "goods back at shop")
    await session.commit(); return await enrich(session, o, viewer="shop")

@router.post("/orders/{order_id}/driver-location")
async def driver_location_update(order_id: str, body: DriverLocationIn, user: User = Depends(DRIVER),
                                 session: AsyncSession = Depends(get_session)):
    """The assigned driver's latest position while the trip is active (#39).
    Only the newest point is kept (no history), and it is shown only to this
    order's farmer, shop, driver and admin, and only during the trip."""
    drv = await my_driver(session, user); o = await get_order(session, order_id)
    if o.driver_id != drv.id: raise HTTPException(403, "Not your trip")
    if o.state not in LIVE_LOCATION_STATES:
        raise HTTPException(409, f"Location is only shared during an active trip, not {o.state}")
    o.driver_lat = body.lat; o.driver_lng = body.lng; o.driver_location_at = now()
    await session.commit()
    return {"ok": True, "at": iso(o.driver_location_at)}

@router.post("/orders/{order_id}/arriving")
async def driver_arriving(order_id: str, user: User = Depends(DRIVER), session: AsyncSession = Depends(get_session)):
    """Driver taps "I'm about 10 minutes away" (#40): the farmer gets a push so
    they can be at the drop point. Once per trip; a second tap is a no-op."""
    drv = await my_driver(session, user); o = await get_order(session, order_id)
    if o.driver_id != drv.id: raise HTTPException(403, "Not your trip")
    if o.state != "out_for_delivery": raise HTTPException(409, f"Not on the way to the farmer ({o.state})")
    already = (await session.execute(select(func.count()).select_from(AuditLog).where(
        AuditLog.action == "order.arriving", AuditLog.entity_id == o.id))).scalar()
    if already: return {"sent": False, "already_sent": True}
    await audit(session, user, "order.arriving", "order", o.id, "about 10 minutes away")
    await notify(session, **farmer_note(o, "driver_close"))
    await session.commit()
    return {"sent": True, "already_sent": False}

@router.post("/orders/{order_id}/fee-received")
async def fee_received(order_id: str, body: FeeReceivedIn = Body(default_factory=FeeReceivedIn),
                       user: User = Depends(DRIVER), session: AsyncSession = Depends(get_session)):
    """Record the delivery fee whenever the driver ticks it, not only at handover."""
    drv = await my_driver(session, user); o = await get_order(session, order_id)
    if o.driver_id != drv.id: raise HTTPException(403, "Not your trip")
    if o.state not in ("out_for_delivery", "delivered", "returning", "returned"):
        raise HTTPException(409, f"Cannot record the fee in state {o.state}")
    if fee_first(o): raise HTTPException(409, "This fee was paid before the trip")
    if body.method not in (None, "cash", "upi"): raise HTTPException(422, "method must be cash or upi")
    o.fee_received = body.received; o.fee_method = body.method if body.received else None
    await audit(session, user, "order.fee_received", "order", o.id,
                f"received={body.received} method={body.method}")
    await session.commit(); return await enrich(session, o, viewer="driver")

# ---- Shop ----
@router.post("/shops/register", status_code=201)
async def shop_register(body: ShopRegister, user: User = Depends(SHOP), session: AsyncSession = Depends(get_session)):
    existing = (await session.execute(select(Shop).where(Shop.owner_id == user.id))).scalars().first()
    if existing: raise HTTPException(409, "Shop already registered")
    await require_village(session, body.village_id)
    if body.close_hour <= body.open_hour: raise HTTPException(422, "close_hour must be after open_hour")
    if (body.lat is None) != (body.lng is None):
        raise HTTPException(422, "lat and lng must be sent together")
    phone = norm_phone(body.phone) if body.phone else (user.phone or "")
    if phone and not valid_phone(phone): raise HTTPException(422, "Invalid shop phone number")
    # Same licence/UPI bar as claiming a directory listing (and as the shop
    # app's form): PATCH cannot fix authorisation fields and re-registering
    # 409s, so accepting a missing/expired licence here would strand the
    # owner in a permanently unapprovable pending shop.
    if len(body.authorisation_no.strip()) < 3:
        raise HTTPException(422, "Enter the authorisation number")
    try:
        expiry = date.fromisoformat(body.authorisation_expiry or "")
    except ValueError:
        raise HTTPException(422, "authorisation_expiry must be YYYY-MM-DD")
    if expiry < ist_today():
        raise HTTPException(422, "Authorisation has expired; renew it before registering")
    if "@" not in body.upi_id.strip():
        raise HTTPException(422, "Enter a valid UPI ID")
    # Location honesty (#183): a real GPS pin is 'exact' (claim parity);
    # no GPS falls back to the village centre labelled 'village' so the
    # shop still reaches the farmer directory; (0,0) is not a point.
    # A picked mandal centre arrives as lat/lng too (#446): the client
    # labels it 'mandal' so farmers never see it as an exact pin.
    lat, lng, precision = 0.0, 0.0, "mandal"
    if body.lat is not None and body.lng is not None and (body.lat or body.lng):
        lat, lng = body.lat, body.lng
        precision = body.location_precision or "exact"
    elif body.village_id:
        village = await session.get(Village, body.village_id)
        if village and (village.lat or village.lng):
            lat, lng, precision = village.lat, village.lng, "village"
    shop = Shop(owner_id=user.id, name=body.name.strip(), village_id=body.village_id,
                authorisation_no=body.authorisation_no.strip(),
                authorisation_expiry=expiry, upi_id=body.upi_id.strip(), phone=phone, claimed=True,
                opening_hours=body.opening_hours, open_hour=body.open_hour, close_hour=body.close_hour,
                document_url=body.document_url, lat=lat, lng=lng, location_precision=precision,
                mandal=body.mandal.strip(),
                status="pending",
                rating=0)  # no rating until a farmer gives one (#105)
    session.add(shop); await session.flush()
    await audit(session, user, "shop.register", "shop", shop.id)
    await session.commit(); await session.refresh(shop)
    return shop_out(shop)

@router.post("/shops/{shop_id}/claim")
async def shop_claim(shop_id: str, body: ShopClaim, user: User = Depends(SHOP),
                     session: AsyncSession = Depends(get_session)):
    """Claim an existing unclaimed directory listing (the 272 seeded shops).

    Atomic conditional UPDATE: exactly one claimant wins; a second claim
    (or a race) gets 409. The shop stays pending and unorderable until
    admin approval, which requires the licence collected here. One shop
    per owner, same rule as /shops/register (also enforced by a partial
    unique index on owner_id)."""
    existing = (await session.execute(select(Shop).where(Shop.owner_id == user.id))).scalars().first()
    if existing: raise HTTPException(409, "You already own a shop")
    if body.close_hour <= body.open_hour: raise HTTPException(422, "close_hour must be after open_hour")
    try:
        expiry = date.fromisoformat(body.authorisation_expiry)
    except ValueError:
        raise HTTPException(422, "authorisation_expiry must be YYYY-MM-DD")
    if expiry < ist_today():
        raise HTTPException(422, "Authorisation has expired; renew it before claiming")
    if "@" not in body.upi_id.strip():
        raise HTTPException(422, "Enter a valid UPI ID")
    phone = norm_phone(body.phone) if body.phone else (user.phone or "")
    if phone and not valid_phone(phone): raise HTTPException(422, "Invalid shop phone number")
    if (body.lat is None) != (body.lng is None):
        raise HTTPException(422, "lat and lng must be sent together")
    values = dict(
        owner_id=user.id, claimed=True, status="pending",
        authorisation_no=body.authorisation_no.strip(), authorisation_expiry=expiry,
        upi_id=body.upi_id.strip(), opening_hours=body.opening_hours,
        open_hour=body.open_hour, close_hour=body.close_hour,
        document_url=body.document_url,
    )
    if phone: values["phone"] = phone
    if body.lat is not None and body.lng is not None and (body.lat or body.lng):
        # Exact GPS pin captured at the shop replaces the approximate seed pin.
        values.update(lat=body.lat, lng=body.lng, location_precision="exact")
    t = Shop.__table__
    res = await session.execute(
        update(t).where(t.c.id == shop_id, t.c.claimed == False,  # noqa: E712
                        t.c.owner_id.is_(None), t.c.status == "pending")
        .values(**values))
    if res.rowcount != 1:
        await session.rollback()
        shop = await session.get(Shop, shop_id)
        if not shop: raise HTTPException(404, "Shop not found")
        raise HTTPException(409, "This shop has already been claimed")
    await audit(session, user, "shop.claim", "shop", shop_id)
    await emit(session, "shop.claimed.v1", "shop", shop_id,
               payload={"shop_id": shop_id, "owner_id": user.id})
    await session.commit()
    session.expire_all()
    return shop_out(await session.get(Shop, shop_id))

@router.get("/shops/me")
async def shop_me(user: User = Depends(SHOP), session: AsyncSession = Depends(get_session)):
    return shop_out(await my_shop(session, user))

@router.patch("/shops/me")
async def shop_patch(body: ShopPatch, user: User = Depends(SHOP), session: AsyncSession = Depends(get_session)):
    shop = await my_shop(session, user)
    data = body.model_dump(exclude_none=True)
    # Same required-field rules as claim/register (#195): a patch must not
    # blank the shop name/hours/phone or invalidate the UPI payment
    # destination of an already-approved shop.
    for field in ("name", "opening_hours"):
        if field in data:
            data[field] = data[field].strip()
            if not data[field]: raise HTTPException(422, f"{field} must not be empty")
    if "upi_id" in data:
        data["upi_id"] = data["upi_id"].strip()
        local, _, handle = data["upi_id"].partition("@")
        if not local or not handle or any(ch.isspace() for ch in data["upi_id"]):
            raise HTTPException(422, "Enter a valid UPI ID")
    if "phone" in data:
        data["phone"] = norm_phone(data["phone"])
        if not valid_phone(data["phone"]): raise HTTPException(422, "Invalid shop phone number")
    if (data.get("close_hour", shop.close_hour) or 0) <= (data.get("open_hour", shop.open_hour) or 0):
        raise HTTPException(422, "close_hour must be after open_hour")
    if ("lat" in data) != ("lng" in data):
        raise HTTPException(422, "lat and lng must be sent together")
    if "lat" in data:
        if not (data["lat"] or data["lng"]):
            # (0,0) is the no-fix sentinel, not a point: tell the client it
            # was rejected (422) instead of silently keeping the old pin.
            raise HTTPException(422, "lat and lng must be a real location")
        # A fresh owner GPS pin is exact, same as claim/register (#183).
        shop.location_precision = "exact"
    for k, v in data.items(): setattr(shop, k, v)
    await audit(session, user, "shop.patch", "shop", shop.id)
    await session.commit(); return shop_out(shop)

@router.get("/shops/me/stock")
async def shop_stock(user: User = Depends(SHOP), session: AsyncSession = Depends(get_session)):
    shop = await my_shop(session, user)
    rows = (await session.execute(select(ShopStock, Product).join(Product, Product.id == ShopStock.product_id)
                                  .where(ShopStock.shop_id == shop.id))).all()
    bags = await live_bag_photos(session, BagPhoto.shop_id == shop.id)
    return [stock_out(r, bags.get((shop.id, r.product_id)), p) for r, p in rows]

@router.put("/shops/me/stock/{product_id}")
async def shop_stock_put(product_id: str, body: StockPut, user: User = Depends(SHOP), session: AsyncSession = Depends(get_session)):
    shop = await my_shop(session, user)
    product = await session.get(Product, product_id)
    if not product: raise HTTPException(404, "Product not found")
    if product.availability_only:
        raise HTTPException(422, "Urea is availability-only; use Telangana Fertilizer Booking App or MeeSeva")
    if product.mrp_paise is not None and body.price_paise > product.mrp_paise:
        raise HTTPException(422, f"Price above MRP ({product.mrp_paise} paise)")
    # Most products have no MRP in the catalogue; the shop's own bag has one.
    bag = (await live_bag_photos(session, BagPhoto.shop_id == shop.id, BagPhoto.product_id == product_id)
           ).get((shop.id, product_id))
    if bag and body.price_paise > bag.printed_price_paise:
        raise HTTPException(422, f"Price above the price printed on the bag ({bag.printed_price_paise} paise)")
    st = (await session.execute(select(ShopStock).where(ShopStock.shop_id == shop.id,
          ShopStock.product_id == product_id))).scalars().first()
    if not st:
        st = ShopStock(shop_id=shop.id, product_id=product_id); session.add(st)
    st.qty = body.qty; st.price_paise = body.price_paise; st.out_of_stock = body.out_of_stock; st.updated_at = now()
    await audit(session, user, "shop.stock_update", "shop_stock", f"{shop.id}:{product_id}", f"qty={body.qty} price={body.price_paise}")
    await session.commit(); await session.refresh(st)
    return stock_out(st, bag, product)

# ---- Bag photos (#798) ----
# The camera screen uploads and saves in one go, so anything older is an old
# file, not the bag on the shelf today.
BAG_UPLOAD_MAX_AGE = timedelta(hours=1)

async def read_stored(path):
    """Bytes of a stored file, or None when it is gone (the server's own disk
    is wiped on restart until object storage is set up)."""
    if is_s3_path(path):
        try: return await read_s3(path)
        except StorageError as e:
            log.warning("stored file not readable: %s", e)
            raise HTTPException(503, "Could not load the file right now. Please try again.")
    try:
        with open(path, "rb") as f: return f.read()
    except OSError: return None

async def bag_upload(session, user, shop, upload_id):
    """The owner's own fresh photo, checked before it can become public."""
    up = await session.get(Upload, upload_id)
    if not up or up.owner_id != user.id: raise HTTPException(404, "Photo not found")
    if not up.stored_path: raise HTTPException(409, "The photo is not uploaded yet")
    if up.content_type not in PHOTO_TYPES:
        raise HTTPException(422, "Take the photo as a JPEG. HEIC and PDF can't be shown to farmers")
    # Licence and bill photos are private: they must never be published here,
    # by mistake or by a changed request.
    used = f"%/files/{up.id}?%"
    if f"/files/{up.id}?" in (shop.document_url or ""): raise HTTPException(422, "Take a new photo of the bag")
    if (await session.execute(select(Order.id).where(or_(
            Order.bill_photo_url.like(used), Order.loading_photo_url.like(used),
            Order.handover_photo_url.like(used), Order.report_photo_url.like(used))).limit(1))).first():
        raise HTTPException(422, "Take a new photo of the bag")
    if aware(up.created_at) < now() - BAG_UPLOAD_MAX_AGE: raise HTTPException(422, "Take a new photo of the bag")
    return up

def bag_photo_owner_out(b):
    """The shop's own view: its state, and links that also open a photo that
    is not public (held or hidden)."""
    return {**bag_photo_out(b, signed=b.state != "live"),
            "state": b.state, "hideReason": b.hide_reason, "unclear": b.unclear}

@router.post("/shops/me/stock/{product_id}/bag-photo", status_code=201)
async def bag_photo_create(product_id: str, body: BagPhotoIn, user: User = Depends(SHOP),
                           session: AsyncSession = Depends(get_session)):
    shop = await my_shop(session, user)
    product = await session.get(Product, product_id)
    if not product: raise HTTPException(404, "Product not found")
    if product.availability_only: raise HTTPException(422, "Urea is availability-only; it needs no bag photo")
    stock = (await session.execute(select(ShopStock).where(
        ShopStock.shop_id == shop.id, ShopStock.product_id == product.id))).scalars().first()
    if not stock: raise HTTPException(422, "Save this product in your stock first")
    if stock.price_paise > body.printed_price_paise:
        raise HTTPException(422, f"Price above the price printed on the bag ({body.printed_price_paise} paise)")
    # A branded listing already names its company; only plain names ask.
    company = product.manufacturer or body.company
    if len(company) < 2: raise HTTPException(422, "Choose the company printed on the bag")
    if bool(body.batch_no) == body.no_batch:
        raise HTTPException(422, "Enter the batch number, or say the bag has none")
    if body.label_upload_id == body.upload_id: raise HTTPException(422, "Use two different photos")
    # The same request again (weak signal, double tap) gets the first answer.
    done = (await session.execute(select(BagPhoto).where(BagPhoto.shop_id == shop.id,
            BagPhoto.front_upload_id == body.upload_id))).scalars().first()
    if done:
        if done.product_id != product.id: raise HTTPException(409, "This photo is already used for another product")
        return bag_photo_owner_out(done)
    rate_check(f"bag-photo:{user.id}", 120, 3600)
    front = await bag_upload(session, user, shop, body.upload_id)
    label = await bag_upload(session, user, shop, body.label_upload_id) if body.label_upload_id else None
    cleaned = []
    for up in (front, label):
        if not up: continue
        data = await read_stored(up.stored_path)
        if data is None: raise HTTPException(409, "The photo is no longer there. Take it again")
        try: cleaned.append(await clean_photo(data, with_thumb=up is front))
        except UnreadablePhoto: raise HTTPException(422, "This photo can't be opened. Take it again")
    sha = cleaned[0]["sha256"]
    # One file for two products is a mistake; one file from two shops is a
    # copied photo. The copy is kept but not shown until an admin has looked.
    same = (await session.execute(select(BagPhoto).where(BagPhoto.source_sha256 == sha))).scalars().all()
    if any(b.shop_id == shop.id and b.product_id != product.id for b in same):
        raise HTTPException(409, "This photo is already used for another product")
    if any(b.shop_id == shop.id and b.state == "hidden" for b in same):
        raise HTTPException(422, "This photo was hidden from farmers. Take a new photo of the bag")
    held = any(b.shop_id != shop.id for b in same)
    try:
        # Same id and filename = same place in storage, so the phone's file,
        # which may hold a location, is overwritten and not kept anywhere.
        for up, c in zip([u for u in (front, label) if u], cleaned):
            up.stored_path = await save_upload(up.id, up.filename, "image/jpeg", c["photo"])
            up.content_type = "image/jpeg"
        thumb_path = await save_upload(f"{front.id}-thumb", "bag.jpg", "image/jpeg", cleaned[0]["thumb"])
    except StorageError as e:
        log.warning("bag photo not stored: %s", e)
        raise HTTPException(503, "Could not save the photo right now. Please try again.")
    if not held:
        await session.execute(update(BagPhoto).where(BagPhoto.shop_id == shop.id,
            BagPhoto.product_id == product.id, BagPhoto.state == "live").values(state="replaced"))
    b = BagPhoto(shop_id=shop.id, product_id=product.id, created_by=user.id, front_upload_id=front.id,
                 label_upload_id=label.id if label else None, thumb_path=thumb_path, source_sha256=sha,
                 company=company, batch_no=None if body.no_batch else body.batch_no,
                 printed_price_paise=body.printed_price_paise, unclear=any(c["unclear"] for c in cleaned),
                 state="held" if held else "live")
    session.add(b)
    try:
        await session.flush()
        await audit(session, user, "shop.bag_photo", "bag_photo", b.id, f"{shop.id}:{product.id} {b.state}")
        await session.commit()
    except IntegrityError:  # two saves at once: the first one stands
        await session.rollback()
        first = (await session.execute(select(BagPhoto).where(
            BagPhoto.front_upload_id == body.upload_id))).scalars().first()
        if first and first.product_id == product_id: return bag_photo_owner_out(first)
        raise HTTPException(409, "Another photo was saved at the same time. Please check and try again")
    return bag_photo_owner_out(b)

@router.get("/shops/me/bag-photos")
async def my_bag_photos(user: User = Depends(SHOP), session: AsyncSession = Depends(get_session)):
    """The newest photo per product, whatever its state, so the shop can see
    why one is not shown."""
    shop = await my_shop(session, user)
    rows = (await session.execute(select(BagPhoto).where(BagPhoto.shop_id == shop.id)
            .order_by(BagPhoto.created_at.desc()))).scalars().all()
    newest = {}
    for b in rows: newest.setdefault(b.product_id, b)
    return [bag_photo_owner_out(b) for b in newest.values()]

@router.get("/bag-photos/{photo_id}/{size}")
async def bag_photo_file(photo_id: str, size: str, token: str = "", session: AsyncSession = Depends(get_session)):
    """Public, like the price beside it: only live photos of visible shops.
    With a signed link (an order's photo, or the shop's own) in any state.
    Reads nothing but bag photos, so no licence or bill can be reached here."""
    b = await session.get(BagPhoto, photo_id)
    if size not in ("thumb", "front", "label") or not b: raise HTTPException(404, "Photo not found")
    signed = verify_file_token(b.id, token, purpose="bag")
    if not signed:
        shop = await session.get(Shop, b.shop_id)
        if b.state != "live" or not shop_visible(shop): raise HTTPException(404, "Photo not found")
    path = b.thumb_path
    if size != "thumb":
        up = await session.get(Upload, b.front_upload_id if size == "front" else b.label_upload_id or "")
        path = up.stored_path if up else None
    data = await read_stored(path) if path else None
    if data is None: raise HTTPException(404, "Photo not found")
    # The bytes behind an id never change, so slow phones need not refetch.
    # Kept to an hour because an admin can hide a photo.
    return Response(content=data, media_type="image/jpeg", headers={
        "Cache-Control": "private, max-age=86400" if signed else "public, max-age=3600"})

@router.get("/shops/{shop_id}")
async def shop_detail(shop_id: str, user: User = Depends(optional_user), session: AsyncSession = Depends(get_session)):
    shop = await session.get(Shop, shop_id)
    if not shop: raise HTTPException(404, "Shop not found")
    # Directory listings (incl. unclaimed/pending) are browsable by guests;
    # ordering still requires approved + unexpired authorisation.
    if user and (user.role == "admin" or shop.owner_id == user.id):
        return shop_out(shop)
    # Suspended shops are hidden from the directory; direct-ID detail must
    # not defeat the suspension (or an owner account deletion) either.
    if shop.status == "suspended": raise HTTPException(404, "Shop not found")
    return shop_out_public(shop)

@router.get("/shops/{shop_id}/stock")
async def shop_public_stock(shop_id: str, session: AsyncSession = Depends(get_session),
                            limit: int = Query(200, ge=1, le=500),
                            offset: int = Query(0, ge=0, le=10_000_000)):
    """A shop's live stock for its farmer shop page (#416). Same visibility
    gate as product offers: only approved + licence-valid shops expose
    stock, so an unclaimed/pending/expired/suspended listing never looks
    orderable. Availability-only products (urea) are excluded — they are
    never orderable here. Public payload: product + stock only, no
    owner/UPI/PII fields."""
    shop = await session.get(Shop, shop_id)
    if not shop: raise HTTPException(404, "Shop not found")
    if not shop_visible(shop): return []
    rows = (await session.execute(
        select(ShopStock, Product).join(Product, Product.id == ShopStock.product_id)
        .where(ShopStock.shop_id == shop_id, Product.availability_only == False)  # noqa: E712
        # In-stock first, then branded shelf products, then name — the order
        # a farmer scans a shop's shelf in. SQL ordering before limit (#175).
        .order_by(case((ShopStock.out_of_stock == False, 0), else_=1),  # noqa: E712
                  case((ShopStock.qty > 0, 0), else_=1),
                  case((Product.brand != "", 0), else_=1),
                  Product.category, Product.name, Product.id)
        .limit(limit).offset(offset))).all()
    bags = await live_bag_photos(session, BagPhoto.shop_id == shop_id)
    return [{"product": product_out(p), "stock": stock_out(st, bags.get((shop_id, p.id)), p)} for st, p in rows]

# ---- Driver ----
@router.post("/drivers/register", status_code=201)
async def driver_register(body: DriverRegister, user: User = Depends(DRIVER), session: AsyncSession = Depends(get_session)):
    existing = (await session.execute(select(Driver).where(Driver.user_id == user.id))).scalars().first()
    if existing: raise HTTPException(409, "Driver already registered")
    await require_village(session, body.village_id)
    vehicle_number = "".join(body.vehicle_number.split()).upper()
    licence_number = "".join(body.licence_number.split()).upper()
    if not body.village_id: raise HTTPException(422, "Choose your home village")
    if len(vehicle_number) < 6: raise HTTPException(422, "Enter the vehicle registration number")
    if len(licence_number) < 6: raise HTTPException(422, "Enter the driving licence number")
    if not body.licence_photo_url: raise HTTPException(422, "Upload a photo of the driving licence")
    try:
        licence_expiry = date.fromisoformat(body.licence_expiry or "")
    except ValueError:
        raise HTTPException(422, "licence_expiry must be YYYY-MM-DD")
    if licence_expiry < ist_today(): raise HTTPException(422, "Driving licence has expired")
    vehicle_type = normalize_vehicle_type(body.vehicle_type)
    if not vehicle_type:
        raise HTTPException(422, "vehicle_type must be one of: " + ", ".join(VEHICLE_TYPES))
    cap_error = vehicle_capacity_error(vehicle_type, body.capacity_kg)
    # Contact number farmers call. A Google-only account has no phone, so it
    # must give one here (#264); it is a contact number, not a login.
    contact_phone = norm_phone(body.phone) if body.phone else (user.phone or "")
    if body.phone and not valid_phone(contact_phone): raise HTTPException(422, "Invalid Indian mobile number")
    if not contact_phone: raise HTTPException(422, "Enter a mobile number farmers can call")
    if cap_error: raise HTTPException(422, cap_error)
    drv = Driver(user_id=user.id, name=body.name or user.name, phone=contact_phone, vehicle_type=vehicle_type,
                 capacity_kg=body.capacity_kg, licence_photo_url=body.licence_photo_url,
                 village_id=body.village_id, status="pending", vehicle_number=vehicle_number,
                 licence_number=licence_number, licence_expiry=licence_expiry, upi_id=body.upi_id)
    session.add(drv); await session.flush()
    await audit(session, user, "driver.register", "driver", drv.id)
    await session.commit(); await session.refresh(drv)
    return driver_out(drv)

@router.get("/drivers/me")
async def driver_me(user: User = Depends(DRIVER), session: AsyncSession = Depends(get_session)):
    return driver_out(await my_driver(session, user))

@router.patch("/drivers/me")
async def driver_patch(body: DriverPatch, user: User = Depends(DRIVER), session: AsyncSession = Depends(get_session)):
    drv = await my_driver(session, user)
    data = body.model_dump(exclude_none=True)
    if "vehicle_type" in data:
        vehicle_type = normalize_vehicle_type(data["vehicle_type"])
        if not vehicle_type:
            raise HTTPException(422, "vehicle_type must be one of: " + ", ".join(VEHICLE_TYPES))
        data["vehicle_type"] = vehicle_type
    cap_error = vehicle_capacity_error(data.get("vehicle_type") or drv.vehicle_type,
                                       body.capacity_kg if body.capacity_kg is not None else drv.capacity_kg)
    if cap_error: raise HTTPException(422, cap_error)
    for k, v in data.items(): setattr(drv, k, v)
    await audit(session, user, "driver.patch", "driver", drv.id)
    await session.commit(); return driver_out(drv)

EARNINGS_TZ = "Asia/Kolkata"

@router.get("/drivers/me/earnings")
async def driver_earnings(days: int = Query(7, ge=1, le=31), user: User = Depends(DRIVER),
                          session: AsyncSession = Depends(get_session)):
    """Delivery fees per local (IST) day for the last `days` days, from the
    server's own records: a trip counts on the day it was delivered; fees the
    driver marked received are split by cash/UPI, the rest are pending.
    A returned trip counts, on the day the bags reached the shop, when its fee
    was paid first (#60: the driver keeps it). Other returned trips do not."""
    from zoneinfo import ZoneInfo
    drv = await my_driver(session, user)
    tz = ZoneInfo(EARNINGS_TZ)
    today = now().astimezone(tz).date()
    first = today - timedelta(days=days - 1)
    start = datetime(first.year, first.month, first.day, tzinfo=tz).astimezone(timezone.utc)
    rows = (await session.execute(
        select(Order, AuditLog.created_at)
        .join(AuditLog, (AuditLog.entity == "order") & (AuditLog.entity_id == Order.id)
              & AuditLog.action.in_(("order.delivered", "order.returned")))
        .where(Order.driver_id == drv.id, AuditLog.created_at >= start, or_(
            Order.state == "delivered",
            and_(Order.state == "returned", Order.pay_plan == "fee_first", Order.fee_received == True)))  # noqa: E712
    )).all()
    delivered = {}
    for o, at in rows:
        if o.id not in delivered or aware(at) > delivered[o.id][1]: delivered[o.id] = (o, aware(at))
    def empty(day=None):
        d = {"trips": 0, "earned_paise": 0, "received_paise": 0, "pending_paise": 0,
             "cash_paise": 0, "upi_paise": 0}
        if day is not None: d["date"] = day.isoformat()
        return d
    by_day = {first + timedelta(days=i): empty(first + timedelta(days=i)) for i in range(days)}
    totals = empty()
    for o, at in delivered.values():
        day = at.astimezone(tz).date()
        if day not in by_day: continue
        fee = o.delivery_fee_paise or 0
        for bucket in (by_day[day], totals):
            bucket["trips"] += 1; bucket["earned_paise"] += fee
            if o.fee_received:
                bucket["received_paise"] += fee
                if o.fee_method == "cash": bucket["cash_paise"] += fee
                elif o.fee_method == "upi": bucket["upi_paise"] += fee
            else:
                bucket["pending_paise"] += fee
    return {"timezone": EARNINGS_TZ, "from": first.isoformat(), "to": today.isoformat(),
            "days": [by_day[d] for d in sorted(by_day)], "totals": totals}

@router.get("/shops/me/sales")
async def shop_sales(days: int = Query(7, ge=1, le=31), user: User = Depends(SHOP),
                     session: AsyncSession = Depends(get_session)):
    """Item sales per local (IST) day for the last `days` days, from the
    server's own records (#351): an order counts on the day it completed
    (collected or delivered, including support-code delivery). Item total
    only — the delivery fee is the driver's and the platform holds no
    money. Mirrors driver earnings (#44); the app must not sum the loaded
    order page and call it a total."""
    from zoneinfo import ZoneInfo
    shop = await my_shop(session, user)
    tz = ZoneInfo(EARNINGS_TZ)
    today = now().astimezone(tz).date()
    first = today - timedelta(days=days - 1)
    start = datetime(first.year, first.month, first.day, tzinfo=tz).astimezone(timezone.utc)
    rows = (await session.execute(
        select(Order, AuditLog.created_at)
        .join(AuditLog, (AuditLog.entity == "order") & (AuditLog.entity_id == Order.id)
              & AuditLog.action.in_(("order.collected", "order.delivered",
                                     "order.delivered_with_support_code")))
        .where(Order.shop_id == shop.id,
               Order.state.in_(("collected", "delivered")),
               AuditLog.created_at >= start)
    )).all()
    completed = {}
    for o, at in rows:
        if o.id not in completed or aware(at) > completed[o.id][1]:
            completed[o.id] = (o, aware(at))
    def empty(day=None):
        d = {"orders": 0, "sales_paise": 0}
        if day is not None: d["date"] = day.isoformat()
        return d
    by_day = {first + timedelta(days=i): empty(first + timedelta(days=i)) for i in range(days)}
    totals = empty()
    for o, at in completed.values():
        day = at.astimezone(tz).date()
        if day not in by_day: continue
        for bucket in (by_day[day], totals):
            bucket["orders"] += 1; bucket["sales_paise"] += o.item_total_paise or 0
    return {"timezone": EARNINGS_TZ, "from": first.isoformat(), "to": today.isoformat(),
            "days": [by_day[d] for d in sorted(by_day)], "totals": totals}

# ---- Admin ----
@router.get("/admin/overview")
async def admin_overview(user: User = Depends(ADMIN), session: AsyncSession = Depends(get_session)):
    """Stat-card counts for the admin panel (#359), counted server-side.

    The panel's list loads are capped (orders/disputes 100, shops/drivers
    500), so counting the loaded arrays silently undercounted past the
    cap while labelled live. Counts only, no row data."""
    async def count(model, *where):
        return (await session.execute(
            select(func.count()).select_from(model).where(*where))).scalar_one()
    return {
        "shops_pending": await count(Shop, Shop.status == "pending"),
        "shops_approved": await count(Shop, Shop.status == "approved"),
        "drivers_approved": await count(Driver, Driver.status == "approved"),
        "orders": await count(Order),
        "disputes_open": await count(Dispute, Dispute.status == "open"),
    }

@router.get("/admin/shops")
async def admin_shops(user: User = Depends(ADMIN), session: AsyncSession = Depends(get_session),
                      status: str = None, limit: int = Query(500, ge=1, le=1000), offset: int = Query(0, ge=0, le=10_000_000)):
    stmt = select(Shop).order_by(Shop.name, Shop.id).limit(limit).offset(offset)
    if status: stmt = stmt.where(Shop.status == status)
    return [shop_out(s) for s in (await session.execute(stmt)).scalars().all()]

async def _admin_shop_status(shop_id, status, user, session):
    shop = await session.get(Shop, shop_id)
    if not shop: raise HTTPException(404, "Shop not found")
    if status == "approved":
        # An unclaimed directory listing must never become orderable, and
        # approval requires a currently-valid authorisation.
        if not shop.owner_id:
            raise HTTPException(409, "Shop is unclaimed; owner must claim/register first")
        if not shop.authorisation_expiry or shop.authorisation_expiry < ist_today():
            raise HTTPException(409, "Shop authorisation missing or expired")
        # Rows created before register/claim validation (or edited directly)
        # must still not become orderable without a licence number and a
        # UPI id for the farmer to pay the shop.
        if not (shop.authorisation_no or "").strip() or "@" not in (shop.upi_id or ""):
            raise HTTPException(409, "Shop authorisation number or UPI ID missing")
    shop.status = status
    await audit(session, user, f"admin.shop_{status}", "shop", shop.id)
    await emit(session, f"shop.{status}.v1", "shop", shop.id,
               payload={"shop_id": shop.id, "status": status},
               notifications=[status_note(shop.owner_id, "shop", status)] if shop.owner_id else [])
    await session.commit(); return shop_out(shop)

@router.post("/admin/shops/{shop_id}/approve")
async def admin_shop_approve(shop_id: str, user: User = Depends(ADMIN), session: AsyncSession = Depends(get_session)):
    return await _admin_shop_status(shop_id, "approved", user, session)

@router.post("/admin/shops/{shop_id}/suspend")
async def admin_shop_suspend(shop_id: str, user: User = Depends(ADMIN), session: AsyncSession = Depends(get_session)):
    return await _admin_shop_status(shop_id, "suspended", user, session)

@router.get("/admin/drivers")
async def admin_drivers(user: User = Depends(ADMIN), session: AsyncSession = Depends(get_session),
                        status: str = None, limit: int = Query(500, ge=1, le=1000), offset: int = Query(0, ge=0, le=10_000_000)):
    stmt = select(Driver).order_by(Driver.name, Driver.id).limit(limit).offset(offset)
    if status: stmt = stmt.where(Driver.status == status)
    return [driver_out(d) for d in (await session.execute(stmt)).scalars().all()]

async def _admin_driver_status(driver_id, status, user, session):
    drv = await session.get(Driver, driver_id)
    if not drv: raise HTTPException(404, "Driver not found")
    if status == "approved" and (not drv.user_id or drv.capacity_kg <= 0):
        raise HTTPException(409, "Driver needs an account and vehicle capacity before approval")
    if status == "approved" and (not (drv.licence_number or "").strip()
                                  or not drv.licence_photo_url or not drv.licence_expiry):
        # Registration requires all three; a legacy/manual row missing any
        # must not be waved through to carry farmers' orders (#223).
        raise HTTPException(409, "Driver licence number, photo and expiry are required before approval")
    if status == "approved" and drv.licence_expiry and drv.licence_expiry < ist_today():
        raise HTTPException(409, "Driving licence has expired")
    drv.status = status
    await audit(session, user, f"admin.driver_{status}", "driver", drv.id)
    await emit(session, f"driver.{status}.v1", "driver", drv.id,
               payload={"driver_id": drv.id, "status": status},
               notifications=[status_note(drv.user_id, "driver", status)] if drv.user_id else [])
    await session.commit(); return driver_out(drv)

@router.post("/admin/drivers/{driver_id}/approve")
async def admin_driver_approve(driver_id: str, user: User = Depends(ADMIN), session: AsyncSession = Depends(get_session)):
    return await _admin_driver_status(driver_id, "approved", user, session)

@router.post("/admin/drivers/{driver_id}/suspend")
async def admin_driver_suspend(driver_id: str, user: User = Depends(ADMIN), session: AsyncSession = Depends(get_session)):
    return await _admin_driver_status(driver_id, "suspended", user, session)

@router.post("/admin/products", status_code=201)
async def admin_product_create(body: ProductIn, user: User = Depends(ADMIN), session: AsyncSession = Depends(get_session)):
    p = Product(**body.model_dump()); session.add(p); await session.flush()
    await audit(session, user, "admin.product_create", "product", p.id)
    await session.commit(); await session.refresh(p); return product_out(p)

@router.patch("/admin/products/{product_id}")
async def admin_product_patch(product_id: str, body: ProductPatch, user: User = Depends(ADMIN), session: AsyncSession = Depends(get_session)):
    p = await session.get(Product, product_id)
    if not p: raise HTTPException(404, "Product not found")
    for k, v in body.model_dump(exclude_unset=True).items():
        # mrp_paise may be explicitly cleared back to null (MRP TBC); every
        # other column is NOT NULL, so an explicit null there is ignored
        # (same guard as the village/fee-rule patches) instead of 500ing.
        if v is not None or k == "mrp_paise": setattr(p, k, v)
    await audit(session, user, "admin.product_update", "product", p.id)
    await session.commit(); return product_out(p)

@router.delete("/admin/products/{product_id}")
async def admin_product_delete(product_id: str, user: User = Depends(ADMIN), session: AsyncSession = Depends(get_session)):
    p = await session.get(Product, product_id)
    if not p: raise HTTPException(404, "Product not found")
    refs = (await session.execute(select(func.count()).select_from(ShopStock)
            .where(ShopStock.product_id == p.id))).scalar()
    refs += (await session.execute(select(func.count()).select_from(OrderItem)
             .where(OrderItem.product_id == p.id))).scalar()
    if refs: raise HTTPException(409, "Product is referenced by stock/orders; cannot delete")
    await audit(session, user, "admin.product_delete", "product", p.id)
    await session.delete(p); await session.commit(); return {"deleted": True}

@router.get("/admin/products")
async def admin_products(user: User = Depends(ADMIN), session: AsyncSession = Depends(get_session)):
    rows = (await session.execute(select(Product)
            .order_by(case((Product.brand != "", 0), else_=1),
                      Product.category, Product.name, Product.id))).scalars().all()
    return [product_out(p) for p in rows]

@router.post("/admin/villages", status_code=201)
async def admin_village_create(body: VillageIn, user: User = Depends(ADMIN), session: AsyncSession = Depends(get_session)):
    v = Village(**body.model_dump()); session.add(v); await session.flush()
    await audit(session, user, "admin.village_create", "village", v.id)
    await session.commit(); await session.refresh(v); return village_out(v)

@router.patch("/admin/villages/{village_id}")
async def admin_village_patch(village_id: str, body: VillagePatch, user: User = Depends(ADMIN), session: AsyncSession = Depends(get_session)):
    v = await session.get(Village, village_id)
    if not v: raise HTTPException(404, "Village not found")
    for k, val in body.model_dump(exclude_unset=True).items():
        if val is not None: setattr(v, k, val)
    await audit(session, user, "admin.village_update", "village", v.id)
    await session.commit(); return village_out(v)

@router.delete("/admin/villages/{village_id}")
async def admin_village_delete(village_id: str, user: User = Depends(ADMIN), session: AsyncSession = Depends(get_session)):
    v = await session.get(Village, village_id)
    if not v: raise HTTPException(404, "Village not found")
    refs = 0
    for model in (User, Shop, Driver, Order):
        refs += (await session.execute(select(func.count()).select_from(model)
                 .where(model.village_id == v.id))).scalar()
    if refs: raise HTTPException(409, "Village is referenced; cannot delete")
    await audit(session, user, "admin.village_delete", "village", v.id)
    await session.delete(v); await session.commit(); return {"deleted": True}

@router.get("/admin/villages")
async def admin_villages(user: User = Depends(ADMIN), session: AsyncSession = Depends(get_session)):
    rows = (await session.execute(select(Village)
            .order_by(Village.mandal, Village.name, Village.id))).scalars().all()
    return [village_out(v) for v in rows]

def fee_rule_out(r):
    return {"id": r.id, "base_paise": r.base_paise, "per_km_paise": r.per_km_paise,
            "round_to_paise": r.round_to_paise, "light_base_paise": r.light_base_paise,
            "light_max_kg": r.light_max_kg, "active": r.active}

@router.get("/admin/fee-rules")
async def admin_fee_rules(user: User = Depends(ADMIN), session: AsyncSession = Depends(get_session)):
    rows = (await session.execute(select(FeeRule))).scalars().all()
    return [fee_rule_out(r) for r in rows]

async def _deactivate_fee_rules(session, keep_id=None):
    rows = (await session.execute(select(FeeRule).where(FeeRule.active == True))).scalars().all()  # noqa
    for r in rows:
        if r.id != keep_id: r.active = False

@router.put("/admin/fee-rules")
async def admin_fee_rule_put(body: FeeRuleIn, user: User = Depends(ADMIN), session: AsyncSession = Depends(get_session)):
    """Admin app saves the single active rule via PUT with
    base_fee_paise/rounding_paise aliases (see FeeRuleIn)."""
    r = (await session.execute(select(FeeRule).where(FeeRule.active == True))).scalars().first()  # noqa
    if not r:
        r = FeeRule(); session.add(r)
    r.base_paise = body.base_paise; r.per_km_paise = body.per_km_paise
    r.round_to_paise = body.round_to_paise; r.active = True
    r.light_base_paise = body.light_base_paise; r.light_max_kg = body.light_max_kg
    await session.flush(); await _deactivate_fee_rules(session, keep_id=r.id)
    await audit(session, user, "admin.fee_rule_update", "fee_rule", r.id)
    await session.commit(); await session.refresh(r)
    return fee_rule_out(r)

@router.post("/admin/fee-rules", status_code=201)
async def admin_fee_rule_create(body: FeeRuleIn, user: User = Depends(ADMIN), session: AsyncSession = Depends(get_session)):
    r = FeeRule(**body.model_dump()); session.add(r); await session.flush()
    if r.active: await _deactivate_fee_rules(session, keep_id=r.id)
    await audit(session, user, "admin.fee_rule_create", "fee_rule", r.id)
    await session.commit(); await session.refresh(r)
    return fee_rule_out(r)

@router.patch("/admin/fee-rules/{rule_id}")
async def admin_fee_rule_patch(rule_id: str, body: FeeRulePatch, user: User = Depends(ADMIN), session: AsyncSession = Depends(get_session)):
    r = await session.get(FeeRule, rule_id)
    if not r: raise HTTPException(404, "Fee rule not found")
    if r.active and body.active is False:
        # No active rule = delivery_fee_paise silently falls back to
        # hardcoded defaults; switch by activating another rule instead.
        raise HTTPException(409, "Cannot deactivate the active fee rule; activate another rule first")
    for k, v in body.model_dump(exclude_unset=True).items():
        # light_base_paise may be explicitly cleared back to null (no discount).
        if v is not None or k == "light_base_paise": setattr(r, k, v)
    if r.active: await _deactivate_fee_rules(session, keep_id=r.id)
    await audit(session, user, "admin.fee_rule_update", "fee_rule", r.id)
    await session.commit()
    return fee_rule_out(r)

@router.delete("/admin/fee-rules/{rule_id}")
async def admin_fee_rule_delete(rule_id: str, user: User = Depends(ADMIN), session: AsyncSession = Depends(get_session)):
    r = await session.get(FeeRule, rule_id)
    if not r: raise HTTPException(404, "Fee rule not found")
    if r.active:
        raise HTTPException(409, "Cannot delete the active fee rule; activate another rule first")
    await audit(session, user, "admin.fee_rule_delete", "fee_rule", r.id)
    await session.delete(r); await session.commit(); return {"deleted": True}

@router.get("/admin/orders")
async def admin_orders(user: User = Depends(ADMIN), session: AsyncSession = Depends(get_session),
                       limit: int = Query(100, ge=1, le=200), offset: int = Query(0, ge=0, le=10_000_000)):
    rows = (await session.execute(select(Order).order_by(Order.created_at.desc()).limit(limit).offset(offset))).scalars().all()
    return await enrich_many(session, rows, viewer="admin")

@router.post("/admin/orders/{order_id}/delivery-code", status_code=201)
async def admin_delivery_code(order_id: str, body: SupportCodeIn, user: User = Depends(ADMIN),
                              session: AsyncSession = Depends(get_session)):
    """Fallback when the farmer's phone is off: after support has confirmed the
    handover with the farmer another way, issue a one-time 6-digit code the
    driver enters instead of the OTP. Valid 30 minutes, single use, replaces
    any earlier code; the audit log records who issued it and why, never the code."""
    rate_check(f"delivery-code:{user.id}", 20, 3600)
    o = await get_order(session, order_id)
    if o.state != "out_for_delivery": raise HTTPException(409, f"No delivery in progress ({o.state})")
    code = "".join(secrets.choice("0123456789") for _ in range(6))
    o.support_code_hash = _support_hash(o.id, code)
    o.support_code_expires_at = now() + SUPPORT_CODE_TTL
    await audit(session, user, "admin.delivery_code_issued", "order", o.id, body.reason.strip())
    await session.commit()
    return {"code": code, "expires_at": iso(o.support_code_expires_at)}
LIVE_TRIP_STATES = ("awaiting_driver", "awaiting_payment", "paid", "ready", "out_for_delivery", "returning")

def trip_health(o, at):
    """(minutes in the current state, stuck reason or None) for the admin board (#47).
    updated_at moves on every state change, so it stands in for time in state."""
    since = aware(o.updated_at or o.created_at)
    minutes = max(0, int((at - since).total_seconds() // 60))
    if o.state == "awaiting_driver" and o.driver_deadline and aware(o.driver_deadline) <= at:
        return minutes, "no_driver"
    if o.state == "awaiting_payment" and o.payment_deadline and aware(o.payment_deadline) <= at:
        return minutes, "not_paid"
    if o.state in ("paid", "ready") and o.driver_id and not o.loaded_at and minutes >= settings.stuck_pickup_minutes:
        return minutes, "not_picked_up"
    if o.state == "out_for_delivery" and minutes >= settings.stuck_delivery_minutes:
        return minutes, "delivery_slow"
    if o.state == "returning" and minutes >= settings.stuck_delivery_minutes:
        return minutes, "return_slow"
    return minutes, None

@router.get("/admin/trips/live")
async def admin_live_trips(user: User = Depends(ADMIN), session: AsyncSession = Depends(get_session),
                           limit: int = Query(200, ge=1, le=500)):
    """Active delivery trips with time in state, a stuck flag and driver reports;
    stuck first, then the longest waiting."""
    rows = (await session.execute(
        select(Order).where(Order.fulfilment == "delivery", Order.state.in_(LIVE_TRIP_STATES))
        .order_by(Order.updated_at.asc()).limit(limit))).scalars().all()
    at = now()
    out = []
    for o, row in zip(rows, await enrich_many(session, rows, viewer="admin")):
        minutes, reason = trip_health(o, at)
        out.append({**row, "minutes_in_state": minutes, "minutesInState": minutes,
                    "stuck": reason is not None, "stuck_reason": reason, "stuckReason": reason,
                    "has_report": bool(o.report_kind), "hasReport": bool(o.report_kind)})
    out.sort(key=lambda r: (not r["stuck"], not r["has_report"], -r["minutes_in_state"]))
    return {"thresholds": {"pickup_minutes": settings.stuck_pickup_minutes,
                           "delivery_minutes": settings.stuck_delivery_minutes},
            "trips": out}

@router.get("/admin/delivery-stats")
async def admin_delivery_stats(user: User = Depends(ADMIN), session: AsyncSession = Depends(get_session),
                               days: int = Query(7, ge=1, le=90)):
    """Delivery numbers for operations (#56) over the last `days`, from
    order rows and audit-log timestamps only."""
    from .analytics import delivery_stats
    since = now() - timedelta(days=days)
    orders = (await session.execute(select(Order).where(
        Order.fulfilment == "delivery", Order.created_at >= since))).scalars().all()
    ids = [o.id for o in orders]
    audits = {}
    if ids:
        rows = (await session.execute(select(AuditLog).where(
            AuditLog.entity == "order", AuditLog.entity_id.in_(ids))
            .order_by(AuditLog.created_at.asc()))).scalars().all()
        for r in rows: audits.setdefault(r.entity_id, []).append(r)
    driver_ids = {o.driver_id for o in orders if o.driver_id}
    releasers = {r.actor_id for rs in audits.values() for r in rs
                 if r.actor_id and ((r.detail or "").startswith("driver released")
                                    or (r.detail or "").startswith("driver accepted"))}
    drivers = {}
    if driver_ids or releasers:
        drivers = {d.id: d for d in (await session.execute(select(Driver).where(
            or_(Driver.id.in_(driver_ids), Driver.user_id.in_(releasers))))).scalars().all()}
    shop_ids = {o.shop_id for o in orders}
    shops = {s.id: s for s in (await session.execute(select(Shop).where(Shop.id.in_(shop_ids)))).scalars().all()} if shop_ids else {}
    return {"days": days, **delivery_stats(orders, audits, drivers, shops)}

# ---- Outbox / DLQ visibility (#81) ----
# Audit stays synchronous in-transaction; this is the operations view of the
# event outbox: real counts only, payload never returned (it carries
# notification titles and user ids), dead events replayable by admin.
OUTBOX_STATUSES = ("pending", "processing", "done", "dead")

def _outbox_row(e):
    return {"id": e.id, "event_id": e.event_id, "event_type": e.event_type,
            "aggregate_type": e.aggregate_type, "aggregate_id": e.aggregate_id,
            "status": e.status, "attempts": e.attempts,
            "last_error": safe_error_text(e.last_error), "created_at": iso(e.created_at),
            "next_attempt_at": iso(e.next_attempt_at),
            "processed_at": iso(e.processed_at)}

@router.get("/admin/outbox/stats")
async def admin_outbox_stats(user: User = Depends(ADMIN), session: AsyncSession = Depends(get_session),
                             days: int = Query(7, ge=1, le=90)):
    """Counts by status (all retained rows) plus the order-event funnel:
    events per event_type created in the last `days`. Done events are pruned
    after the retention window, so the funnel is a window, not all-time."""
    from .events import RETENTION_DAYS
    by_status = {s: 0 for s in OUTBOX_STATUSES}
    for status, n in (await session.execute(
            select(OutboxEvent.status, func.count()).group_by(OutboxEvent.status))).all():
        if status in by_status: by_status[status] = n
    since = now() - timedelta(days=days)
    funnel = [{"event_type": t, "count": n} for t, n in (await session.execute(
        select(OutboxEvent.event_type, func.count())
        .where(OutboxEvent.created_at >= since)
        .group_by(OutboxEvent.event_type)
        .order_by(func.count().desc(), OutboxEvent.event_type))).all()]
    oldest_pending = (await session.execute(
        select(func.min(OutboxEvent.created_at))
        .where(OutboxEvent.status.in_(("pending", "processing"))))).scalar()
    return {"days": days, "retention_days": RETENTION_DAYS,
            "by_status": by_status, "funnel": funnel,
            "oldest_pending_at": iso(oldest_pending)}

@router.get("/admin/outbox")
async def admin_outbox_list(user: User = Depends(ADMIN), session: AsyncSession = Depends(get_session),
                            status: str | None = Query(None),
                            limit: int = Query(100, ge=1, le=500),
                            offset: int = Query(0, ge=0, le=10_000_000)):
    """Newest events first (metadata only). Filter by status, e.g. dead."""
    if status is not None and status not in OUTBOX_STATUSES:
        raise HTTPException(422, "Unknown outbox status")
    stmt = select(OutboxEvent).order_by(OutboxEvent.id.desc()).limit(limit).offset(offset)
    if status: stmt = stmt.where(OutboxEvent.status == status)
    rows = (await session.execute(stmt)).scalars().all()
    return [_outbox_row(e) for e in rows]

@router.post("/admin/outbox/{event_pk}/replay")
async def admin_outbox_replay(event_pk: int, user: User = Depends(ADMIN),
                              session: AsyncSession = Depends(get_session)):
    """Requeue a dead-lettered event. Consumers are idempotent
    (processed_events dedupe), so a consumer that already succeeded before
    the failure does not run twice."""
    e = await session.get(OutboxEvent, event_pk)
    if not e: raise HTTPException(404, "Outbox event not found")
    if e.status != "dead":
        raise HTTPException(409, f"Only dead events can be replayed (this one is {e.status})")
    e.status = "pending"; e.attempts = 0; e.lease_until = None
    e.last_error = None; e.next_attempt_at = now(); e.processed_at = None
    await audit(session, user, "admin.outbox_replay", "outbox_event", e.id,
                f"{e.event_type} {e.aggregate_type}:{e.aggregate_id}")
    await session.commit()
    return _outbox_row(e)
@router.get("/admin/demand")
async def admin_demand(user: User = Depends(ADMIN), session: AsyncSession = Depends(get_session),
                       weeks: int = Query(12, ge=1, le=52)):
    """Peak-season demand (#54): real orders by IST week, village and mandal,
    plus the current driver supply. No forecast is computed."""
    from .analytics import IST_OFFSET, demand_report
    end_date = (now() + IST_OFFSET).date()
    monday = end_date - timedelta(days=end_date.weekday())
    since = datetime.combine(monday - timedelta(weeks=weeks - 1),
                             datetime.min.time(), tzinfo=timezone.utc) - IST_OFFSET
    orders = (await session.execute(select(Order).where(
        Order.created_at >= since))).scalars().all()
    village_ids = {o.village_id for o in orders if o.village_id}
    villages = {v.id: v for v in (await session.execute(select(Village).where(
        Village.id.in_(village_ids)))).scalars().all()} if village_ids else {}
    approved = (await session.execute(select(func.count()).select_from(Driver).where(
        Driver.status == "approved"))).scalar() or 0
    online = (await session.execute(select(func.count()).select_from(Driver).where(
        Driver.status == "approved", Driver.is_online == True))).scalar() or 0  # noqa: E712
    return {"weeks_requested": weeks, "drivers_approved": approved,
            "drivers_online": online, **demand_report(orders, villages, weeks, end_date)}

@router.post("/admin/orders/{order_id}/release-driver")
async def admin_release_driver(order_id: str, body: ReleaseIn = Body(default_factory=ReleaseIn),
                               user: User = Depends(ADMIN), session: AsyncSession = Depends(get_session)):
    """Admin takes a stuck trip off its driver so another driver can take it."""
    o = await get_order(session, order_id)
    await release_trip(session, o, user, body.reason.strip() or "reassigned by admin")
    await session.commit(); return await enrich(session, o, viewer="admin")

@router.get("/admin/disputes")
async def admin_disputes(user: User = Depends(ADMIN), session: AsyncSession = Depends(get_session),
                         limit: int = Query(100, ge=1, le=200), offset: int = Query(0, ge=0, le=10_000_000)):
    rows = (await session.execute(select(Dispute).order_by(Dispute.created_at.desc()).limit(limit).offset(offset))).scalars().all()
    ids = {d.order_id for d in rows}
    found = {o.id: o for o in (await session.execute(select(Order).where(Order.id.in_(ids)))).scalars()} if ids else {}
    # The state to go back to tells the admin which outcomes make sense (#710).
    return [{"id": d.id, "order_id": d.order_id, "reason": d.reason, "status": d.status,
             "resolution": d.resolution, "created_at": iso(d.created_at),
             "order_state_before": found[d.order_id].previous_state if d.order_id in found
             and d.status == "open" else None} for d in rows]

@router.post("/admin/disputes/{dispute_id}/resolve")
async def admin_dispute_resolve(dispute_id: str, body: ResolveIn = Body(default_factory=ResolveIn),
                                user: User = Depends(ADMIN), session: AsyncSession = Depends(get_session)):
    d = await session.get(Dispute, dispute_id)
    if not d: raise HTTPException(404, "Dispute not found")
    if d.status == "resolved": raise HTTPException(409, "Dispute already resolved")
    o = await session.get(Order, d.order_id)
    open_order = o if o and o.state == "disputed" and o.previous_state else None
    before = open_order.previous_state if open_order else None
    if body.outcome != "continue" and not open_order:
        raise HTTPException(409, "This order is no longer waiting on a complaint")
    door = open_order is not None and fee_first(open_order)
    if door and body.outcome == "refund" and before in ("awaiting_driver", "awaiting_payment", "expired"):
        raise HTTPException(409, "This fee went to the driver, not the shop: let the order continue, or stop it without a refund")
    if body.outcome == "no_refund" and before in ("paid", "ready", "out_for_delivery", "returning") \
            and not (door and open_order.bags_paid_at is None):
        # Stopping a paid order without giving the money back would leave the
        # farmer with neither bags nor money.
        raise HTTPException(409, "This order is paid: let it continue, or stop it with a refund")
    d.status = "resolved"; d.resolution = body.resolution
    if open_order:
        # Restore through transition() like every other state change (#239):
        # direct assignment left the farmer/shop/driver unnotified, emitted
        # no order event, kept a stale updated_at and previous_state.
        target, o.previous_state = o.previous_state, None
        if body.outcome != "continue":
            # Fee first: the shop at fault gives back the fee too.
            if door: o.fee_refund = body.outcome == "refund" and bool(o.fee_received)
            set_refund(o, "due" if body.outcome == "refund" else "not_due")
            if target in ("awaiting_payment", "paid", "ready") or (door and target == "awaiting_driver"):
                # Bags are still in the shop.
                target = "cancelled"; o.cancelled_by = "admin"
                await release_stock(session, o)
            elif target == "out_for_delivery":
                target = "returning"  # driver brings the bags back first
        elif target == "awaiting_payment":
            # Time stood still during the complaint: give a fresh window.
            o.payment_deadline = now() + timedelta(minutes=60)
        await transition(session, o, target, user,
                         f"dispute resolved ({body.outcome}): {body.resolution}",
                         event_type="order.dispute_resolved.v1")
    await audit(session, user, "admin.dispute_resolve", "dispute", d.id, body.resolution)
    await session.commit()
    return {"id": d.id, "order_id": d.order_id, "status": d.status, "resolution": d.resolution}

# ---- Bag photos (#812): shops publish them, so the team can see and hide them ----
async def admin_bag_out(session, rows):
    """Rows for the admin page, with what helps to judge them. Fixed queries."""
    if not rows: return []
    shas = {b.source_sha256 for b in rows}
    twins = (await session.execute(select(BagPhoto.source_sha256, BagPhoto.shop_id, Shop.name)
             .join(Shop, Shop.id == BagPhoto.shop_id).where(BagPhoto.source_sha256.in_(shas)).distinct())).all()
    shops = {s.id: s for s in (await session.execute(select(Shop).where(
        Shop.id.in_({b.shop_id for b in rows})))).scalars()}
    products = {p.id: p for p in (await session.execute(select(Product).where(
        Product.id.in_({b.product_id for b in rows})))).scalars()}
    prices = {(s.shop_id, s.product_id): s.price_paise for s in (await session.execute(select(ShopStock).where(
        ShopStock.shop_id.in_({b.shop_id for b in rows}), ShopStock.product_id.in_({b.product_id for b in rows})))).scalars()}
    return [{**bag_photo_out(b, signed=True), "state": b.state, "hideReason": b.hide_reason, "unclear": b.unclear,
             "shopName": shops[b.shop_id].name, "productName": products[b.product_id].name,
             "shopPricePaise": prices.get((b.shop_id, b.product_id)),
             "sameAsShops": sorted({name for sha, shop_id, name in twins
                                    if sha == b.source_sha256 and shop_id != b.shop_id})} for b in rows]

@router.get("/admin/bag-photos")
async def admin_bag_photos(user: User = Depends(ADMIN), session: AsyncSession = Depends(get_session),
                           check: bool = False,
                           limit: int = Query(50, ge=1, le=200), offset: int = Query(0, ge=0, le=10_000_000)):
    """Newest first. check=true: only photos worth a look: held back, or live and unclear."""
    stmt = select(BagPhoto).order_by(BagPhoto.created_at.desc(), BagPhoto.id)
    if check:
        stmt = stmt.where((BagPhoto.state == "held") | ((BagPhoto.state == "live") & (BagPhoto.unclear == True)))  # noqa: E712
    return await admin_bag_out(session, (await session.execute(stmt.limit(limit).offset(offset))).scalars().all())

@router.post("/admin/bag-photos/{photo_id}/hide")
async def admin_bag_photo_hide(photo_id: str, body: BagPhotoHideIn, user: User = Depends(ADMIN),
                               session: AsyncSession = Depends(get_session)):
    b = (await session.execute(select(BagPhoto).where(BagPhoto.id == photo_id).with_for_update())).scalars().first()
    if not b: raise HTTPException(404, "Photo not found")
    if b.state not in ("live", "held"): raise HTTPException(409, f"This photo is already {b.state}")
    b.state = "hidden"; b.hide_reason = body.note if body.reason == "other" else body.reason
    shop = await session.get(Shop, b.shop_id)
    await audit(session, user, "admin.bag_photo_hide", "bag_photo", b.id, f"{b.shop_id}:{b.product_id} {b.hide_reason}")
    if shop.owner_id:
        await emit(session, "bag_photo.hidden.v1", "bag_photo", b.id, payload={"shop_id": b.shop_id},
                   notifications=[status_note(shop.owner_id, "shop", "bag_hidden")])
    await session.commit()
    return (await admin_bag_out(session, [b]))[0]

@router.post("/admin/bag-photos/{photo_id}/show")
async def admin_bag_photo_show(photo_id: str, user: User = Depends(ADMIN), session: AsyncSession = Depends(get_session)):
    """Let farmers see a held photo, or one hidden by mistake. Says nothing about the product."""
    b = (await session.execute(select(BagPhoto).where(BagPhoto.id == photo_id).with_for_update())).scalars().first()
    if not b: raise HTTPException(404, "Photo not found")
    if b.state not in ("held", "hidden"): raise HTTPException(409, f"This photo is already {b.state}")
    same = (BagPhoto.shop_id == b.shop_id, BagPhoto.product_id == b.product_id)
    if (await session.execute(select(BagPhoto.id).where(*same, BagPhoto.created_at > b.created_at).limit(1))).first():
        raise HTTPException(409, "The shop has a newer photo of this product")
    stock = (await session.execute(select(ShopStock).where(
        ShopStock.shop_id == b.shop_id, ShopStock.product_id == b.product_id))).scalars().first()
    if stock and stock.price_paise > b.printed_price_paise:
        raise HTTPException(409, "The shop's price is above the price printed on this bag")
    await session.execute(update(BagPhoto).where(*same, BagPhoto.state == "live").values(state="replaced"))
    b.state = "live"; b.hide_reason = None
    try: await session.flush()
    except IntegrityError:
        await session.rollback()
        raise HTTPException(409, "The shop saved a new photo at the same moment. Refresh and look again")
    await audit(session, user, "admin.bag_photo_show", "bag_photo", b.id, f"{b.shop_id}:{b.product_id}")
    await session.commit()
    return (await admin_bag_out(session, [b]))[0]

@router.get("/admin/audit-log")
async def admin_audit(user: User = Depends(ADMIN), session: AsyncSession = Depends(get_session),
                      limit: int = Query(200, ge=1, le=500), offset: int = Query(0, ge=0, le=10_000_000)):
    rows = (await session.execute(select(AuditLog).order_by(AuditLog.created_at.desc()).limit(limit).offset(offset))).scalars().all()
    return [{"id": a.id, "actor_id": a.actor_id, "actor_role": a.actor_role, "action": a.action,
             "entity": a.entity, "entity_id": a.entity_id, "detail": a.detail, "created_at": iso(a.created_at)} for a in rows]

# ---- Uploads (private) ----
ALLOWED_UPLOAD_TYPES = {"image/jpeg", "image/png", "image/webp", "image/heic", "application/pdf"}
# Spellings some pickers report for allowed types (#31); stored canonical.
UPLOAD_TYPE_ALIASES = {"image/heif": "image/heic", "image/jpg": "image/jpeg", "image/pjpeg": "image/jpeg"}
MAX_UPLOAD_BYTES = 10 * 1024 * 1024
# The declared content_type is a client claim; the stored bytes must prove it
# (#177), so a licence/bill "photo" cannot be arbitrary bytes labelled jpeg.
_HEIF_BRANDS = {b"heic", b"heix", b"hevc", b"hevx", b"mif1", b"mif2", b"msf1", b"heim", b"heis"}

def upload_bytes_match(content_type: str, data: bytes) -> bool:
    if content_type == "image/jpeg":
        return data[:3] == b"\xff\xd8\xff"
    if content_type == "image/png":
        return data[:8] == b"\x89PNG\r\n\x1a\n"
    if content_type == "image/webp":
        return len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP"
    if content_type == "image/heic":
        # ISO-BMFF: <size>ftyp<brand>; brand at bytes 8-12.
        return len(data) >= 12 and data[4:8] == b"ftyp" and data[8:12] in _HEIF_BRANDS
    if content_type == "application/pdf":
        return data[:5] == b"%PDF-"
    return False

@router.post("/uploads")
async def create_upload(body: UploadIn, user: User = Depends(ANY), session: AsyncSession = Depends(get_session)):
    content_type = (body.content_type or "").strip().lower()
    content_type = UPLOAD_TYPE_ALIASES.get(content_type, content_type)
    if content_type not in ALLOWED_UPLOAD_TYPES:
        raise HTTPException(422, "Only photo/PDF uploads are allowed")
    rate_check(f"upload-create:{user.id}", 60, 3600)
    up = Upload(owner_id=user.id, filename=body.filename, content_type=content_type)
    session.add(up); await session.flush()
    upload_url, file_url = upload_urls(up.id)
    await audit(session, user, "upload.create", "upload", up.id, body.filename)
    await session.commit()
    return {"id": up.id, "upload_url": upload_url, "file_url": file_url,
            "storage": storage_kind()}

@router.put("/uploads/{upload_id}/content")
async def upload_content(upload_id: str, request: Request, token: str = "", session: AsyncSession = Depends(get_session)):
    if not verify_file_token(upload_id, token, purpose="upload"): raise HTTPException(403, "Invalid upload token")
    up = await session.get(Upload, upload_id)
    if not up: raise HTTPException(404, "Upload not found")
    if up.stored_path:
        # Stored uploads are evidence (licence/bill/loading photos checked
        # by others under this URL); the 30-day upload token must not let
        # the owner swap the bytes afterwards (#233). The client always
        # creates a fresh upload per file, so no legit flow re-PUTs.
        raise HTTPException(409, "File already uploaded; create a new upload to replace it")
    if int(request.headers.get("content-length") or 0) > MAX_UPLOAD_BYTES:
        raise HTTPException(413, "File too large (max 10 MB)")
    data = await request.body()
    if len(data) > MAX_UPLOAD_BYTES: raise HTTPException(413, "File too large (max 10 MB)")
    if not data: raise HTTPException(422, "Empty file")
    if not upload_bytes_match(up.content_type, data):
        raise HTTPException(422, "File content does not match its declared type")
    try:
        up.stored_path = await save_upload(upload_id, up.filename, up.content_type, data)
    except StorageError as e:
        log.warning("upload %s not stored: %s", upload_id, e)
        raise HTTPException(503, "Could not save the file right now. Please try again.")
    await session.commit()
    _, file_url = upload_urls(upload_id)
    return {"stored": True, "bytes": len(data), "file_url": file_url}

@router.get("/files/{upload_id}")
async def download_file(upload_id: str, token: str = "", session: AsyncSession = Depends(get_session)):
    if not verify_file_token(upload_id, token, purpose="file"): raise HTTPException(403, "Invalid file token")
    up = await session.get(Upload, upload_id)
    if not up or not up.stored_path: raise HTTPException(404, "File not found")
    # Attachment + nosniff: user-supplied content must never render inline
    # as HTML on the API origin.
    headers = {"Content-Disposition": content_disposition(up.filename),
               "X-Content-Type-Options": "nosniff"}
    if is_s3_path(up.stored_path):
        try:
            data = await read_s3(up.stored_path)
        except StorageError as e:
            log.warning("file %s not readable: %s", upload_id, e)
            raise HTTPException(503, "Could not load the file right now. Please try again.")
        if data is None: raise HTTPException(404, "File not found")
        return Response(content=data, media_type=up.content_type, headers=headers)
    return FileResponse(up.stored_path, media_type=up.content_type, headers=headers)
