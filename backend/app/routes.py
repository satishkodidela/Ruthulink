import hmac, secrets
from datetime import datetime, timedelta, timezone, date
from fastapi import APIRouter, Body, Depends, HTTPException, Request, Query
from fastapi.responses import FileResponse, Response
from sqlalchemy import select, func, delete, update, or_
from sqlalchemy.ext.asyncio import AsyncSession
from .config import settings
from .db import get_session
from .models import *
from .schemas import *
from .security import require, current_user, optional_user, make_token, hash_code, hash_password, verify_password, valid_phone, norm_phone, verify_file_token
from .google_auth import verify_google_id_token, GoogleAuthError, configured_client_ids
from .serializers import *
from .services import notify, haversine_km, delivery_fee_paise, shop_visible, shop_orderable, shop_deadline, audit, reserve_stock, release_stock, aware
from .events import emit, emit_order, note, ORDER_EVENTS
from .sms import send_sms_otp, SmsError
from .storage import upload_urls, save_upload, storage_kind, is_s3_path, read_s3, StorageError
from .config import log
from .payments import adapter_status

router = APIRouter(prefix="/api/v1")
ANY = require("farmer", "shop", "driver", "admin")
FARMER = require("farmer"); SHOP = require("shop"); DRIVER = require("driver"); ADMIN = require("admin")

def now(): return datetime.now(timezone.utc)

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

async def enrich(session, o, viewer=None):
    farmer = await session.get(User, o.farmer_id); shop = await session.get(Shop, o.shop_id)
    village = await session.get(Village, o.village_id) if o.village_id else None
    driver = await session.get(Driver, o.driver_id) if o.driver_id else None
    prior = await prior_address_flags(session, [o], viewer)
    return with_address_flags(order_out(o, farmer, shop, village, driver, viewer=viewer), o, prior, viewer)

async def enrich_many(session, orders, viewer=None):
    """Batched enrich: 4 IN queries total instead of 4 per order."""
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
    return [with_address_flags(order_out(o, farmers.get(o.farmer_id), shops.get(o.shop_id),
                                         villages.get(o.village_id), drivers.get(o.driver_id), viewer=viewer),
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

async def claim_state(session, o, from_states, to_state):
    """Atomic state transition: concurrent accept/driver-accept/cancel races
    resolve to exactly one winner (conditional UPDATE, rowcount checked)."""
    t = Order.__table__
    res = await session.execute(
        update(t).where(t.c.id == o.id, t.c.state.in_(from_states))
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

async def alert_drivers(session, o, shop):
    """Push a loud new-trip alert to approved, online drivers near the shop
    whose vehicle has room for the load."""
    drivers = (await session.execute(select(Driver).where(
        Driver.status == "approved", Driver.is_online == True))).scalars().all()  # noqa: E712
    weight = order_weight(o); bags = sum(i.qty for i in o.items)
    sent = 0
    for drv in drivers:
        if not drv.user_id: continue
        if await is_own_order(session, o, await session.get(User, drv.user_id)): continue
        if not within_radius(await driver_home(session, drv), shop): continue
        if drv.capacity_kg < weight + await driver_load_kg(session, drv): continue
        await notify(session, drv.user_id, "New trip",
                     f"{bags} bags from {shop.name if shop else 'a shop'}", o.id,
                     sound=True, channel_id="trips", kind="trip_offer")
        sent += 1
    return sent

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
    notes = [note(o.farmer_id, "Order update", f"Order {state}", o.id)]
    shop = await session.get(Shop, o.shop_id)
    if shop and shop.owner_id and shop.owner_id != o.farmer_id:
        notes.append(note(shop.owner_id, "Order update", f"Order {state}", o.id))
    if o.driver_id:
        drv = await session.get(Driver, o.driver_id)
        if drv and drv.user_id:
            notes.append(note(drv.user_id, "Order update", f"Order {state}", o.id))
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

@router.post("/auth/google")
async def google_login(body: GoogleAuthIn, request: Request, session: AsyncSession = Depends(get_session)):
    if not configured_client_ids():
        raise HTTPException(503, "Google sign-in is not configured yet")
    rate_check(f"google-ip:{client_key(request)}", 50, 3600)
    _check_role(body.role)
    try:
        claims = await verify_google_id_token(body.id_token)
    except GoogleAuthError as e:
        raise HTTPException(401, str(e))
    sub, email = claims["sub"], (claims.get("email") or "").lower() or None
    user = (await session.execute(select(User).where(
        User.google_sub == sub, User.role == body.role))).scalars().first()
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

@router.get("/me")
async def me(user: User = Depends(ANY)): return user_out(user)

@router.delete("/me")
async def delete_me(user: User = Depends(ANY), session: AsyncSession = Depends(get_session)):
    await audit(session, user, "account.delete", "user", user.id)
    # Clear every login identity, else Google/OTP login resurrects the account.
    user.is_active = False; user.name = ""; user.push_token = None
    user.phone = f"deleted-{user.id[:8]}"; user.email = None
    user.google_sub = None; user.password_hash = None
    shop = (await session.execute(select(Shop).where(Shop.owner_id == user.id))).scalars().first()
    if shop: shop.is_open = False; shop.status = "suspended"
    drv = (await session.execute(select(Driver).where(Driver.user_id == user.id))).scalars().first()
    if drv: drv.is_online = False; drv.status = "suspended"
    await session.commit()
    return {"deleted": True}

@router.post("/me/push-token")
async def push_token(body: PushToken, user: User = Depends(ANY), session: AsyncSession = Depends(get_session)):
    user.push_token = body.token; await session.commit(); return {"saved": True}

@router.get("/app/version")
async def app_version():
    return {"min_version": settings.min_version, "latest_version": settings.latest_version}

@router.get("/payments/adapter/status")
async def payment_status(user: User = Depends(ANY)): return adapter_status()

# ---- Catalogue ----
@router.get("/villages")
async def villages(session: AsyncSession = Depends(get_session),
                   limit: int = Query(500, ge=1, le=1000), offset: int = Query(0, ge=0)):
    rows = (await session.execute(select(Village).limit(limit).offset(offset))).scalars().all()
    return [village_out(v) for v in rows]

@router.get("/mandals")
async def mandals(session: AsyncSession = Depends(get_session)):
    rows = (await session.execute(select(Village.mandal).distinct())).scalars().all()
    return sorted(m for m in rows if m)

@router.get("/products/{product_id}")
async def product_detail(product_id: str, session: AsyncSession = Depends(get_session)):
    product = await session.get(Product, product_id)
    if not product: raise HTTPException(404, "Product not found")
    return product_out(product)

@router.get("/products")
async def products(session: AsyncSession = Depends(get_session),
                   limit: int = Query(100, ge=1, le=500), offset: int = Query(0, ge=0),
                   q: str = Query("", max_length=100)):
    stmt = select(Product)
    if q:
        esc = q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        like = f"%{esc}%"
        stmt = stmt.where(Product.name.ilike(like, escape="\\")
                          | Product.brand.ilike(like, escape="\\")
                          | Product.manufacturer.ilike(like, escape="\\")
                          | Product.grade.ilike(like, escape="\\"))
    rows = (await session.execute(stmt.limit(limit).offset(offset))).scalars().all()
    # Branded shelf products first (farmers ask by brand), then category/name.
    rows.sort(key=lambda p: (0 if (p.brand or "") else 1, p.category, p.name))
    return [product_out(p) for p in rows]

@router.get("/products/{product_id}/shops")
async def product_shops(product_id: str, session: AsyncSession = Depends(get_session),
                        village_id: str = None,
                        lat: float = Query(None, ge=-90, le=90), lng: float = Query(None, ge=-180, le=180)):
    product = await session.get(Product, product_id)
    if not product: raise HTTPException(404, "Product not found")
    village = await session.get(Village, village_id) if village_id else None
    olat = lat if lat is not None else (village.lat if village else None)
    olng = lng if lng is not None else (village.lng if village else None)
    rows = (await session.execute(select(ShopStock, Shop).join(Shop, Shop.id == ShopStock.shop_id)
            .where(ShopStock.product_id == product_id))).all()
    out = []
    for st, shop in rows:
        if not shop_visible(shop): continue
        dist = haversine_km(olat, olng, shop.lat, shop.lng) if olat else 0.0
        out.append({"shop": shop_out_public(shop, dist), "stock": stock_out(st), "distance_km": dist, "distanceKm": dist,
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
    village = await session.get(Village, village_id) if village_id else None
    olat = lat if lat is not None else (village.lat if village else None)
    olng = lng if lng is not None else (village.lng if village else None)
    shops = (await session.execute(select(Shop))).scalars().all()
    out = [shop_out_public(s, haversine_km(olat, olng, s.lat, s.lng) if olat else 0.0) for s in shops if shop_visible(s)]
    _rank = {"exact": 0, "village": 1, "mandal": 2}
    out.sort(key=lambda x: (round(x["distance_km"] * 2) / 2,
                            _rank.get(x.get("location_precision"), 2),
                            x["distance_km"], x["name"]))
    return out[:limit]


@router.get("/shops/directory")
async def shops_directory(session: AsyncSession = Depends(get_session),
                          lat: float = Query(None, ge=-90, le=90), lng: float = Query(None, ge=-180, le=180),
                          limit: int = Query(300, ge=1, le=500), offset: int = Query(0, ge=0)):
    """All listings incl. unclaimed/pending (browsable, not orderable until
    claimed + licence-verified + approved). Suspended shops are hidden."""
    shops = (await session.execute(select(Shop).where(Shop.status != "suspended"))).scalars().all()
    out = [shop_out_public(s, haversine_km(lat, lng, s.lat, s.lng) if lat else 0.0) for s in shops]
    out.sort(key=lambda x: x["distance_km"])
    return out[offset:offset + limit]


@router.post("/delivery-fee/quote")
async def fee_quote(body: FeeQuote, session: AsyncSession = Depends(get_session)):
    shop = await session.get(Shop, body.shop_id)
    if not shop: raise HTTPException(404, "Shop not found")
    village = await session.get(Village, body.village_id) if body.village_id else None
    olat = body.lat if body.lat is not None else (village.lat if village else shop.lat)
    olng = body.lng if body.lng is not None else (village.lng if village else shop.lng)
    dist = haversine_km(shop.lat, shop.lng, olat, olng)
    rule = (await session.execute(select(FeeRule).where(FeeRule.active == True))).scalars().first()  # noqa
    fee = delivery_fee_paise(dist, rule)
    return {"fee_paise": fee, "feePaise": fee, "distance_km": dist}

# ---- Orders ----
@router.post("/orders", status_code=201)
async def create_order(body: OrderCreate, user: User = Depends(FARMER), session: AsyncSession = Depends(get_session)):
    if body.fulfilment not in ("pickup", "delivery"): raise HTTPException(422, "fulfilment must be pickup or delivery")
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
    # Merge duplicate product lines so stock checks/reservation see totals.
    merged: dict[str, int] = {}
    for it in body.items:
        merged[it.product_id] = merged.get(it.product_id, 0) + it.qty
    if any(q > 1000 for q in merged.values()):
        raise HTTPException(422, "Quantity per product is too large")
    items, total = [], 0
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
        total += stock.price_paise * it.qty
        items.append(OrderItem(product_id=product.id, product_name=product.name, qty=it.qty,
                               price_paise=stock.price_paise, weight_kg=product.weight_kg))
    fee = 0
    if body.fulfilment == "delivery":
        village = await session.get(Village, village_id) if village_id else None
        dist = haversine_km(shop.lat, shop.lng, village.lat, village.lng) if village else 0
        rule = (await session.execute(select(FeeRule).where(FeeRule.active == True))).scalars().first()  # noqa
        fee = delivery_fee_paise(dist, rule)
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
                  drop_lat=drop_lat, drop_lng=drop_lng,
                  state="requested", address=body.address, item_total_paise=total, delivery_fee_paise=fee,
                  pickup_code=f"{secrets.randbelow(9000)+1000}",
                  delivery_otp=f"{secrets.randbelow(9000)+1000}",
                  shop_deadline=shop_deadline(created, shop.open_hour, shop.close_hour), created_at=created)
    if order.delivery_otp == order.pickup_code:
        order.delivery_otp = f"{(int(order.delivery_otp) + 1) % 9000 + 1000}"
    order.items = items
    session.add(order); await session.flush()
    await audit(session, user, "order.requested", "order", order.id)
    await emit_order(session, order, ORDER_EVENTS["requested"],
                     notifications=[note(shop.owner_id, "New order", "New order request", order.id)]
                     if shop.owner_id else [])
    await session.commit(); await session.refresh(order)
    return await enrich(session, order, viewer="farmer")

@router.get("/orders")
async def list_orders(user: User = Depends(ANY), session: AsyncSession = Depends(get_session),
                      limit: int = Query(100, ge=1, le=200), offset: int = Query(0, ge=0)):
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
        await alert_drivers(session, o, shop)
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
async def cancel_order(order_id: str, user: User = Depends(FARMER), session: AsyncSession = Depends(get_session)):
    o = await get_order(session, order_id)
    if o.farmer_id != user.id: raise HTTPException(403, "Not your order")
    if o.payment_declared:
        raise HTTPException(409, "Payment already declared; raise a dispute instead of cancelling")
    if o.state not in ("requested", "accepted", "awaiting_driver", "awaiting_payment"):
        raise HTTPException(409, f"Cannot cancel order in state {o.state}")
    await claim_state(session, o, ("requested", "accepted", "awaiting_driver", "awaiting_payment"), "cancelled")
    await release_stock(session, o)
    await transition(session, o, "cancelled", user)
    await session.commit(); return await enrich(session, o, viewer="farmer")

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
    o.previous_state = None
    if target == "awaiting_payment": o.payment_deadline = now() + timedelta(minutes=60)
    await transition(session, o, target, user,
                     f"switched to pickup; delivery fee {waived} paise waived; fee_received={o.fee_received}")
    await session.commit(); return await enrich(session, o, viewer="farmer")

@router.post("/orders/{order_id}/driver-accept")
async def driver_accept(order_id: str, user: User = Depends(DRIVER), session: AsyncSession = Depends(get_session)):
    drv = await my_driver(session, user)
    if drv.status != "approved": raise HTTPException(403, "Driver not approved")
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
    if o.state != "awaiting_payment":
        raise HTTPException(409, "Payment is only allowed after shop accepts and (for delivery) a driver accepts")
    if o.payment_declared:
        raise HTTPException(409, "Payment already declared")
    if o.payment_deadline and aware(o.payment_deadline) <= now():
        raise HTTPException(409, "Payment window expired")
    if body.method not in ("upi", "cash"): raise HTTPException(422, "method must be upi or cash")
    if body.method == "cash" and o.fulfilment != "pickup": raise HTTPException(422, "Cash is pickup only")
    o.payment_method = body.method; o.payment_declared = True
    await audit(session, user, "order.payment_declared", "order", o.id, body.method)
    shop = await session.get(Shop, o.shop_id)
    await emit_order(session, o, "order.payment_declared.v1", method=body.method,
                     notifications=[note(shop.owner_id, "Payment declared", body.method, o.id)]
                     if shop and shop.owner_id else [])
    await session.commit(); return await enrich(session, o, viewer="farmer")

@router.post("/orders/{order_id}/confirm-payment")
async def confirm_payment(order_id: str, user: User = Depends(SHOP), session: AsyncSession = Depends(get_session)):
    shop = await my_shop(session, user); o = await get_order(session, order_id)
    if o.shop_id != shop.id: raise HTTPException(403, "Not your shop's order")
    if o.state != "awaiting_payment" or not o.payment_declared:
        raise HTTPException(409, "Farmer has not declared payment yet")
    await claim_state(session, o, ("awaiting_payment",), "paid")
    await transition(session, o, "paid", user)
    await session.commit(); return await enrich(session, o, viewer="shop")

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
    used_support = support_code_matches(o, body.otp)
    if not used_support: check_code(o.id, "deliver", body.otp, o.delivery_otp)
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
                     f"fee_received={body.fee_received}" + (" via support code" if used_support else "") + proof)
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
    if o.state == "awaiting_payment" and o.payment_declared:
        pass  # paid but shop never confirmed: farmer must have a remedy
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
    await notify(session, o.farmer_id, "Driver report", label, o.id)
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
    t = Order.__table__
    res = await session.execute(
        update(t).where(t.c.id == o.id, t.c.state == prev, t.c.driver_id == o.driver_id)
        .values(driver_id=None, state="awaiting_driver", driver_timeout_offer=False,
                previous_state=prev if prev in ("paid", "ready") else None,
                driver_deadline=now() + timedelta(minutes=30), updated_at=now()))
    if res.rowcount != 1:
        await session.rollback(); raise HTTPException(409, "Order state changed; please refresh")
    old_driver = await session.get(Driver, o.driver_id)
    await session.refresh(o)
    await transition(session, o, "awaiting_driver", actor, f"driver released: {reason or 'no reason'}")
    if old_driver and old_driver.user_id:
        await notify(session, old_driver.user_id, "Trip released", reason or "", o.id)
    await alert_drivers(session, o, await session.get(Shop, o.shop_id))

@router.post("/orders/{order_id}/driver-release")
async def driver_release(order_id: str, body: ReleaseIn = Body(default_factory=ReleaseIn),
                         user: User = Depends(DRIVER), session: AsyncSession = Depends(get_session)):
    drv = await my_driver(session, user); o = await get_order(session, order_id)
    if o.driver_id != drv.id: raise HTTPException(403, "Not your trip")
    if not body.reason.strip(): raise HTTPException(422, "Give a reason for handing back the trip")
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
    o.loaded_at = now(); o.loading_photo_url = body.photo_url
    await audit(session, user, "order.loaded", "order", o.id, f"bags={expected}")
    await session.commit(); return await enrich(session, o, viewer="driver")

@router.post("/orders/{order_id}/return-start")
async def return_start(order_id: str, user: User = Depends(DRIVER), session: AsyncSession = Depends(get_session)):
    """After "farmer not available" and the wait, take the bags back to the shop."""
    drv = await my_driver(session, user); o = await get_order(session, order_id)
    if o.driver_id != drv.id: raise HTTPException(403, "Not your trip")
    if o.state != "out_for_delivery": raise HTTPException(409, f"Cannot return from {o.state}")
    if o.report_kind != "farmer_unavailable" or not o.report_at:
        raise HTTPException(409, "Report the farmer not available first")
    wait_until = return_after(o)
    if wait_until > now():
        mins = int((wait_until - now()).total_seconds() // 60) + 1
        raise HTTPException(409, f"Wait {mins} more minutes for the farmer before returning")
    await claim_state(session, o, ("out_for_delivery",), "returning")
    await transition(session, o, "returning", user, "farmer not available")
    await session.commit(); return await enrich(session, o, viewer="driver")

@router.post("/orders/{order_id}/confirm-return")
async def confirm_return(order_id: str, user: User = Depends(SHOP), session: AsyncSession = Depends(get_session)):
    """Shop confirms the bags are back: stock goes back on the shelf."""
    shop = await my_shop(session, user); o = await get_order(session, order_id)
    if o.shop_id != shop.id: raise HTTPException(403, "Not your shop's order")
    if o.state != "returning": raise HTTPException(409, f"Cannot confirm return from {o.state}")
    await claim_state(session, o, ("returning",), "returned")
    await release_stock(session, o)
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
    await notify(session, o.farmer_id, "Driver is close",
                 "Your driver is about 10 minutes away. Please be at the drop point with your code.", o.id)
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
    phone = norm_phone(body.phone) if body.phone else (user.phone or "")
    if phone and not valid_phone(phone): raise HTTPException(422, "Invalid shop phone number")
    try:
        expiry = date.fromisoformat(body.authorisation_expiry) if body.authorisation_expiry else None
    except ValueError:
        raise HTTPException(422, "authorisation_expiry must be YYYY-MM-DD")
    shop = Shop(owner_id=user.id, name=body.name.strip(), village_id=body.village_id, authorisation_no=body.authorisation_no,
                authorisation_expiry=expiry, upi_id=body.upi_id, phone=phone, claimed=True,
                opening_hours=body.opening_hours, open_hour=body.open_hour, close_hour=body.close_hour,
                document_url=body.document_url, lat=body.lat, lng=body.lng, status="pending",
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
    if expiry < date.today():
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
    if data.get("phone"):
        data["phone"] = norm_phone(data["phone"])
        if not valid_phone(data["phone"]): raise HTTPException(422, "Invalid shop phone number")
    if (data.get("close_hour", shop.close_hour) or 0) <= (data.get("open_hour", shop.open_hour) or 0):
        raise HTTPException(422, "close_hour must be after open_hour")
    for k, v in data.items(): setattr(shop, k, v)
    await audit(session, user, "shop.patch", "shop", shop.id)
    await session.commit(); return shop_out(shop)

@router.get("/shops/me/stock")
async def shop_stock(user: User = Depends(SHOP), session: AsyncSession = Depends(get_session)):
    shop = await my_shop(session, user)
    rows = (await session.execute(select(ShopStock).where(ShopStock.shop_id == shop.id))).scalars().all()
    return [stock_out(r) for r in rows]

# Back-in-stock alerts (#83): the first consumer of stock.updated.v1.
# Recipients are farmers who actually bought this product from this shop
# recently — no watchlist table, no marketing blast.
BACK_IN_STOCK_DAYS = 90
BACK_IN_STOCK_MAX_RECIPIENTS = 50
PURCHASED_STATES = ("paid", "ready", "collected", "out_for_delivery", "delivered")

@router.put("/shops/me/stock/{product_id}")
async def shop_stock_put(product_id: str, body: StockPut, user: User = Depends(SHOP), session: AsyncSession = Depends(get_session)):
    shop = await my_shop(session, user)
    product = await session.get(Product, product_id)
    if not product: raise HTTPException(404, "Product not found")
    if product.mrp_paise is not None and body.price_paise > product.mrp_paise:
        raise HTTPException(422, f"Price above MRP ({product.mrp_paise} paise)")
    st = (await session.execute(select(ShopStock).where(ShopStock.shop_id == shop.id,
          ShopStock.product_id == product_id))).scalars().first()
    was_available = bool(st and st.qty > 0 and not st.out_of_stock)
    if not st:
        st = ShopStock(shop_id=shop.id, product_id=product_id); session.add(st)
    st.qty = body.qty; st.price_paise = body.price_paise; st.out_of_stock = body.out_of_stock; st.updated_at = now()
    await audit(session, user, "shop.stock_update", "shop_stock", f"{shop.id}:{product_id}", f"qty={body.qty} price={body.price_paise}")
    # stock.updated.v1 only on an unavailable -> available transition and
    # only when someone would be notified: no spam events (#83). A brand-new
    # stock row counts as a transition (the product was not buyable here).
    if not was_available and body.qty > 0 and not body.out_of_stock:
        buyer_ids = (await session.execute(
            select(Order.farmer_id).distinct()
            .join(OrderItem, OrderItem.order_id == Order.id)
            .where(Order.shop_id == shop.id, OrderItem.product_id == product_id,
                   Order.state.in_(PURCHASED_STATES),
                   Order.created_at >= now() - timedelta(days=BACK_IN_STOCK_DAYS))
            .limit(BACK_IN_STOCK_MAX_RECIPIENTS))).scalars().all()
        if buyer_ids:
            await emit(session, "stock.updated.v1", "shop_stock",
                       f"{shop.id}:{product_id}",
                       payload={"shop_id": shop.id, "product_id": product_id,
                                "qty": body.qty, "price_paise": body.price_paise,
                                "transition": "back_in_stock"},
                       notifications=[note(fid, "Back in stock",
                                           f"{product.name} is available again at {shop.name}")
                                      for fid in buyer_ids])
    await session.commit(); await session.refresh(st)
    return stock_out(st)

@router.get("/shops/{shop_id}")
async def shop_detail(shop_id: str, user: User = Depends(optional_user), session: AsyncSession = Depends(get_session)):
    shop = await session.get(Shop, shop_id)
    if not shop: raise HTTPException(404, "Shop not found")
    # Directory listings (incl. unclaimed/pending) are browsable by guests;
    # ordering still requires approved + unexpired authorisation.
    if user and (user.role == "admin" or shop.owner_id == user.id):
        return shop_out(shop)
    return shop_out_public(shop)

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
    if licence_expiry < date.today(): raise HTTPException(422, "Driving licence has expired")
    drv = Driver(user_id=user.id, name=body.name or user.name, phone=user.phone or "", vehicle_type=body.vehicle_type,
                 capacity_kg=body.capacity_kg, licence_photo_url=body.licence_photo_url,
                 village_id=body.village_id, status="pending", vehicle_number=vehicle_number,
                 licence_number=licence_number, licence_expiry=licence_expiry)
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
    for k, v in body.model_dump(exclude_none=True).items(): setattr(drv, k, v)
    await audit(session, user, "driver.patch", "driver", drv.id)
    await session.commit(); return driver_out(drv)

EARNINGS_TZ = "Asia/Kolkata"

@router.get("/drivers/me/earnings")
async def driver_earnings(days: int = Query(7, ge=1, le=31), user: User = Depends(DRIVER),
                          session: AsyncSession = Depends(get_session)):
    """Delivery fees per local (IST) day for the last `days` days, from the
    server's own records: a trip counts on the day it was delivered; fees the
    driver marked received are split by cash/UPI, the rest are pending.
    Returned trips are not counted until who pays on a failed delivery is
    decided (#60)."""
    from zoneinfo import ZoneInfo
    drv = await my_driver(session, user)
    tz = ZoneInfo(EARNINGS_TZ)
    today = now().astimezone(tz).date()
    first = today - timedelta(days=days - 1)
    start = datetime(first.year, first.month, first.day, tzinfo=tz).astimezone(timezone.utc)
    rows = (await session.execute(
        select(Order, AuditLog.created_at)
        .join(AuditLog, (AuditLog.entity == "order") & (AuditLog.entity_id == Order.id)
              & (AuditLog.action == "order.delivered"))
        .where(Order.driver_id == drv.id, Order.state == "delivered", AuditLog.created_at >= start)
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

# ---- Admin ----
@router.get("/admin/shops")
async def admin_shops(user: User = Depends(ADMIN), session: AsyncSession = Depends(get_session),
                      status: str = None, limit: int = Query(500, ge=1, le=1000), offset: int = Query(0, ge=0)):
    stmt = select(Shop).limit(limit).offset(offset)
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
        if not shop.authorisation_expiry or shop.authorisation_expiry < date.today():
            raise HTTPException(409, "Shop authorisation missing or expired")
    shop.status = status
    await audit(session, user, f"admin.shop_{status}", "shop", shop.id)
    await emit(session, f"shop.{status}.v1", "shop", shop.id,
               payload={"shop_id": shop.id, "status": status},
               notifications=[note(shop.owner_id, "Shop status", status)] if shop.owner_id else [])
    await session.commit(); return shop_out(shop)

@router.post("/admin/shops/{shop_id}/approve")
async def admin_shop_approve(shop_id: str, user: User = Depends(ADMIN), session: AsyncSession = Depends(get_session)):
    return await _admin_shop_status(shop_id, "approved", user, session)

@router.post("/admin/shops/{shop_id}/suspend")
async def admin_shop_suspend(shop_id: str, user: User = Depends(ADMIN), session: AsyncSession = Depends(get_session)):
    return await _admin_shop_status(shop_id, "suspended", user, session)

@router.get("/admin/drivers")
async def admin_drivers(user: User = Depends(ADMIN), session: AsyncSession = Depends(get_session),
                        status: str = None, limit: int = Query(500, ge=1, le=1000), offset: int = Query(0, ge=0)):
    stmt = select(Driver).limit(limit).offset(offset)
    if status: stmt = stmt.where(Driver.status == status)
    return [driver_out(d) for d in (await session.execute(stmt)).scalars().all()]

async def _admin_driver_status(driver_id, status, user, session):
    drv = await session.get(Driver, driver_id)
    if not drv: raise HTTPException(404, "Driver not found")
    if status == "approved" and (not drv.user_id or drv.capacity_kg <= 0):
        raise HTTPException(409, "Driver needs an account and vehicle capacity before approval")
    if status == "approved" and drv.licence_expiry and drv.licence_expiry < date.today():
        raise HTTPException(409, "Driving licence has expired")
    drv.status = status
    await audit(session, user, f"admin.driver_{status}", "driver", drv.id)
    await emit(session, f"driver.{status}.v1", "driver", drv.id,
               payload={"driver_id": drv.id, "status": status},
               notifications=[note(drv.user_id, "Driver status", status)] if drv.user_id else [])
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
    for k, v in body.model_dump(exclude_unset=True).items(): setattr(p, k, v)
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
    return [product_out(p) for p in (await session.execute(select(Product))).scalars().all()]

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
    return [village_out(v) for v in (await session.execute(select(Village))).scalars().all()]

@router.get("/admin/fee-rules")
async def admin_fee_rules(user: User = Depends(ADMIN), session: AsyncSession = Depends(get_session)):
    rows = (await session.execute(select(FeeRule))).scalars().all()
    return [{"id": r.id, "base_paise": r.base_paise, "per_km_paise": r.per_km_paise,
             "round_to_paise": r.round_to_paise, "active": r.active} for r in rows]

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
    await session.flush(); await _deactivate_fee_rules(session, keep_id=r.id)
    await audit(session, user, "admin.fee_rule_update", "fee_rule", r.id)
    await session.commit(); await session.refresh(r)
    return {"id": r.id, "base_paise": r.base_paise, "per_km_paise": r.per_km_paise, "round_to_paise": r.round_to_paise, "active": r.active}

@router.post("/admin/fee-rules", status_code=201)
async def admin_fee_rule_create(body: FeeRuleIn, user: User = Depends(ADMIN), session: AsyncSession = Depends(get_session)):
    r = FeeRule(**body.model_dump()); session.add(r); await session.flush()
    if r.active: await _deactivate_fee_rules(session, keep_id=r.id)
    await audit(session, user, "admin.fee_rule_create", "fee_rule", r.id)
    await session.commit(); await session.refresh(r)
    return {"id": r.id, "base_paise": r.base_paise, "per_km_paise": r.per_km_paise, "round_to_paise": r.round_to_paise, "active": r.active}

@router.patch("/admin/fee-rules/{rule_id}")
async def admin_fee_rule_patch(rule_id: str, body: FeeRulePatch, user: User = Depends(ADMIN), session: AsyncSession = Depends(get_session)):
    r = await session.get(FeeRule, rule_id)
    if not r: raise HTTPException(404, "Fee rule not found")
    for k, v in body.model_dump(exclude_unset=True).items():
        if v is not None: setattr(r, k, v)
    if r.active: await _deactivate_fee_rules(session, keep_id=r.id)
    await audit(session, user, "admin.fee_rule_update", "fee_rule", r.id)
    await session.commit()
    return {"id": r.id, "base_paise": r.base_paise, "per_km_paise": r.per_km_paise, "round_to_paise": r.round_to_paise, "active": r.active}

@router.delete("/admin/fee-rules/{rule_id}")
async def admin_fee_rule_delete(rule_id: str, user: User = Depends(ADMIN), session: AsyncSession = Depends(get_session)):
    r = await session.get(FeeRule, rule_id)
    if not r: raise HTTPException(404, "Fee rule not found")
    await audit(session, user, "admin.fee_rule_delete", "fee_rule", r.id)
    await session.delete(r); await session.commit(); return {"deleted": True}

@router.get("/admin/orders")
async def admin_orders(user: User = Depends(ADMIN), session: AsyncSession = Depends(get_session),
                       limit: int = Query(100, ge=1, le=200), offset: int = Query(0, ge=0)):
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

@router.post("/admin/orders/{order_id}/release-driver")
async def admin_release_driver(order_id: str, body: ReleaseIn = Body(default_factory=ReleaseIn),
                               user: User = Depends(ADMIN), session: AsyncSession = Depends(get_session)):
    """Admin takes a stuck trip off its driver so another driver can take it."""
    o = await get_order(session, order_id)
    await release_trip(session, o, user, body.reason.strip() or "reassigned by admin")
    await session.commit(); return await enrich(session, o, viewer="admin")

@router.get("/admin/disputes")
async def admin_disputes(user: User = Depends(ADMIN), session: AsyncSession = Depends(get_session),
                         limit: int = Query(100, ge=1, le=200), offset: int = Query(0, ge=0)):
    rows = (await session.execute(select(Dispute).order_by(Dispute.created_at.desc()).limit(limit).offset(offset))).scalars().all()
    return [{"id": d.id, "order_id": d.order_id, "reason": d.reason, "status": d.status,
             "resolution": d.resolution, "created_at": iso(d.created_at)} for d in rows]

@router.post("/admin/disputes/{dispute_id}/resolve")
async def admin_dispute_resolve(dispute_id: str, body: ResolveIn = Body(default_factory=ResolveIn),
                                user: User = Depends(ADMIN), session: AsyncSession = Depends(get_session)):
    d = await session.get(Dispute, dispute_id)
    if not d: raise HTTPException(404, "Dispute not found")
    if d.status == "resolved": raise HTTPException(409, "Dispute already resolved")
    d.status = "resolved"; d.resolution = body.resolution
    o = await session.get(Order, d.order_id)
    if o and o.state == "disputed" and o.previous_state:
        o.state = o.previous_state
    await audit(session, user, "admin.dispute_resolve", "dispute", d.id, body.resolution)
    await session.commit()
    return {"id": d.id, "order_id": d.order_id, "status": d.status, "resolution": d.resolution}

@router.get("/admin/audit-log")
async def admin_audit(user: User = Depends(ADMIN), session: AsyncSession = Depends(get_session),
                      limit: int = Query(200, ge=1, le=500), offset: int = Query(0, ge=0)):
    rows = (await session.execute(select(AuditLog).order_by(AuditLog.created_at.desc()).limit(limit).offset(offset))).scalars().all()
    return [{"id": a.id, "actor_id": a.actor_id, "actor_role": a.actor_role, "action": a.action,
             "entity": a.entity, "entity_id": a.entity_id, "detail": a.detail, "created_at": iso(a.created_at)} for a in rows]

# ---- Uploads (private) ----
ALLOWED_UPLOAD_TYPES = {"image/jpeg", "image/png", "image/webp", "image/heic", "application/pdf"}
# Spellings some pickers report for allowed types (#31); stored canonical.
UPLOAD_TYPE_ALIASES = {"image/heif": "image/heic", "image/jpg": "image/jpeg", "image/pjpeg": "image/jpeg"}
MAX_UPLOAD_BYTES = 10 * 1024 * 1024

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
    if int(request.headers.get("content-length") or 0) > MAX_UPLOAD_BYTES:
        raise HTTPException(413, "File too large (max 10 MB)")
    data = await request.body()
    if len(data) > MAX_UPLOAD_BYTES: raise HTTPException(413, "File too large (max 10 MB)")
    if not data: raise HTTPException(422, "Empty file")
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
    headers = {"Content-Disposition": f'attachment; filename="{up.filename}"',
               "X-Content-Type-Options": "nosniff"}
    if is_s3_path(up.stored_path):
        try:
            data = await read_s3(up.stored_path)
        except StorageError as e:
            log.warning("file %s not readable: %s", upload_id, e)
            raise HTTPException(503, "Could not load the file right now. Please try again.")
        if data is None: raise HTTPException(404, "File not found")
        return Response(content=data, media_type=up.content_type, headers=headers)
    return FileResponse(up.stored_path, media_type=up.content_type, filename=up.filename,
                        headers=headers)
