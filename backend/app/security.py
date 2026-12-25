import base64, hashlib, hmac, os, re
from datetime import datetime, timedelta, timezone
import jwt
from fastapi import Depends, HTTPException, Request
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from .config import settings
from .db import get_session
from .models import User

def hash_code(phone, code):
    return hashlib.sha256(f"{phone}:{code}:{settings.jwt_secret}".encode()).hexdigest()

def make_token(user):
    # No phone/email claims: JWT payloads are readable by anyone holding the
    # token. Role is re-read from DB in current_user, so revocation/role
    # changes take effect immediately despite the 7-day expiry.
    now = datetime.now(timezone.utc)
    days = min(max(settings.jwt_expire_days, 1), 30)
    payload = {"sub": user.id, "role": user.role, "sv": int(user.session_version or 0), "iat": now,
               "exp": now + timedelta(days=days)}
    return jwt.encode(payload, settings.jwt_secret, algorithm="HS256")

def norm_phone(p):
    p = re.sub(r"[\s-]", "", p or "")
    if p.startswith("+91"): p = p[3:]
    elif len(p) == 12 and p.startswith("91"): p = p[2:]
    elif len(p) == 11 and p.startswith("0"): p = p[1:]
    return p
def valid_phone(p): return bool(re.fullmatch(r"[6-9]\d{9}", norm_phone(p)))

async def current_user(request: Request, session: AsyncSession = Depends(get_session)):
    auth = request.headers.get("authorization", "")
    if not auth.lower().startswith("bearer "):
        raise HTTPException(401, "Missing bearer token")
    try:
        payload = jwt.decode(auth[7:], settings.jwt_secret, algorithms=["HS256"])
    except Exception:
        raise HTTPException(401, "Invalid or expired token")
    if not payload.get("sub"):
        raise HTTPException(401, "Invalid or expired token")
    user = await session.get(User, payload.get("sub"))
    if not user or not user.is_active:
        raise HTTPException(401, "User not found or deleted")
    if int(payload.get("sv") or 0) != int(user.session_version or 0):
        raise HTTPException(401, "Session ended after a password change; please log in again")
    return user

def require(*roles):
    async def dep(user: User = Depends(current_user)):
        if roles and user.role not in roles:
            raise HTTPException(403, f"Role {user.role} cannot access this endpoint")
        return user
    return dep

def sign_file(upload_id, purpose="file", ttl_seconds=30 * 24 * 3600):
    """Purpose-bound, expiring file token: a leaked download link cannot be
    replayed as an upload (overwrite) token, and neither lives forever."""
    import time
    exp = int(time.time()) + ttl_seconds
    sig = hmac.new(settings.jwt_secret.encode(),
                   f"{purpose}:{upload_id}:{exp}".encode(), hashlib.sha256).hexdigest()[:32]
    return f"{exp}.{sig}"

def sign_day_link(item_id, purpose, days=7):
    """A token that stays the same all day and lasts at least `days`. Made
    fresh on every read, so it never goes stale in a record, while an app
    that polls keeps one address and doesn't download the photo again."""
    import time
    day = 24 * 3600
    now_s = int(time.time())
    return sign_file(item_id, purpose, (now_s // day + days + 1) * day - now_s)

def verify_file_token(upload_id, token, purpose="file"):
    import time
    try:
        exp_s, sig = (token or "").split(".", 1)
        exp = int(exp_s)
    except (ValueError, AttributeError):
        return False
    if exp < int(time.time()):
        return False
    expected = hmac.new(settings.jwt_secret.encode(),
                        f"{purpose}:{upload_id}:{exp}".encode(), hashlib.sha256).hexdigest()[:32]
    return hmac.compare_digest(expected, sig)

async def optional_user(request: Request, session: AsyncSession = Depends(get_session)):
    """Guest browsing: user if a valid bearer token is present, else None.
    Never raises — a stale/invalid token must not block public reads."""
    try:
        return await current_user(request, session)
    except HTTPException:
        return None


# ---- Password hashing: PBKDF2-HMAC-SHA256 (stdlib, no extra deps) ----
_PBKDF2_ITERATIONS = 600_000

def hash_password(password: str) -> str:
    salt = os.urandom(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, _PBKDF2_ITERATIONS)
    return "pbkdf2_sha256${}${}${}".format(
        _PBKDF2_ITERATIONS,
        base64.b64encode(salt).decode(),
        base64.b64encode(dk).decode())

# Precomputed so unknown-user logins cost the same PBKDF2 as wrong-password
# ones (no timing oracle for which phones are registered).
_DUMMY_HASH = None

def verify_password(password: str, stored: str | None) -> bool:
    global _DUMMY_HASH
    if not stored:
        if _DUMMY_HASH is None:
            _DUMMY_HASH = hash_password("dummy-password-for-timing")
        stored = _DUMMY_HASH
        _verify(password, stored)
        return False
    return _verify(password, stored)

def _verify(password: str, stored: str) -> bool:
    try:
        algo, iterations, salt_b64, dk_b64 = stored.split("$")
        if algo != "pbkdf2_sha256":
            return False
        dk = hashlib.pbkdf2_hmac("sha256", password.encode(),
                                 base64.b64decode(salt_b64), int(iterations))
        return hmac.compare_digest(dk, base64.b64decode(dk_b64))
    except Exception:
        return False
