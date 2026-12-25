"""Private document storage (licence photos, bills).

Two back ends, picked by environment:
- S3-compatible object storage (Cloudflare R2, AWS S3, MinIO) when S3_BUCKET,
  S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY are set. Files survive container
  restarts and redeploys. Requests are signed with AWS Signature V4 using
  httpx (no boto3: keeps the container image small).
- Local UPLOAD_DIR otherwise (dev/tests). On Cloudflare Containers this disk is
  ephemeral, so production must set the S3 variables.

The apps never talk to the bucket: they keep using the signed-token
/uploads/{id}/content and /files/{id} endpoints, so auth, type and size checks
stay on the API.
"""
import datetime as _dt
import hashlib
import hmac
import os
import pathlib
import re
import time
from dataclasses import dataclass
from urllib.parse import quote, urlsplit

import httpx

from .config import settings, log
from .security import sign_file, verify_file_token

S3_PREFIX = "s3://"
EMPTY_SHA256 = hashlib.sha256(b"").hexdigest()
# Tests swap this for an httpx.MockTransport; None = real network.
_transport: httpx.AsyncBaseTransport | None = None


class StorageError(Exception):
    """Object storage unreachable or refused the request."""


@dataclass(frozen=True)
class S3Config:
    bucket: str
    access_key_id: str
    secret_access_key: str
    region: str
    endpoint_url: str

    @classmethod
    def from_env(cls) -> "S3Config | None":
        bucket = os.getenv("S3_BUCKET", "").strip()
        key_id = os.getenv("S3_ACCESS_KEY_ID", "").strip()
        secret = os.getenv("S3_SECRET_ACCESS_KEY", "").strip()
        if not (bucket and key_id and secret):
            return None
        # R2 (endpoint set) signs with region "auto"; AWS (no endpoint) needs
        # the bucket's real region, and "auto" there would build a host that
        # doesn't exist (#67).
        endpoint = os.getenv("S3_ENDPOINT_URL", "").strip().rstrip("/")
        region = os.getenv("S3_REGION", "").strip()
        if not endpoint:
            if region in ("", "auto"):
                log.warning("S3_ENDPOINT_URL is empty (AWS S3) and S3_REGION is %s; using us-east-1. "
                            "Set S3_REGION to the bucket's region.", region or "unset")
                region = "us-east-1"
            endpoint = f"https://s3.{region}.amazonaws.com"
        region = region or "auto"
        return cls(bucket, key_id, secret, region, endpoint)

    def object_url(self, key: str) -> str:
        # Path-style addressing works on R2, MinIO and AWS alike.
        return f"{self.endpoint_url}/{quote(self.bucket, safe='')}/{quote(key, safe='/-_.~')}"


def is_s3_configured() -> bool:
    return S3Config.from_env() is not None


def storage_kind() -> str:
    return "s3" if is_s3_configured() else "local-mock"


def upload_urls(upload_id):
    up = sign_file(upload_id, purpose="upload", ttl_seconds=3600)
    dl = sign_file(upload_id, purpose="file", ttl_seconds=30 * 24 * 3600)
    return (f"/api/v1/uploads/{upload_id}/content?token={up}",
            f"/api/v1/files/{upload_id}?token={dl}")


_FILE_URL = re.compile(r"^/api/v1/files/([A-Za-z0-9-]{1,64})\?token=(.+)$")
_DAY = 24 * 3600


def file_id(url: str | None) -> str | None:
    """The upload id inside one of our own file links, else None."""
    m = _FILE_URL.match(url or "")
    return m.group(1) if m else None


def fresh_file_url(stored: str | None) -> str | None:
    """A working link for a stored file link whose 30 days may be over.

    Orders keep the link the upload returned, so a bill stopped opening after
    a month. Call this only where the reader's right to the file was already
    checked (order_out). The new link lives one to two days, and stays the
    same within a day so a polling screen does not load the photo again.
    Only a link this server really issued is renewed: a made-up token must
    not turn into a real one."""
    m = _FILE_URL.match(stored or "")
    if not m or not verify_file_token(m.group(1), m.group(2), allow_expired=True):
        return stored
    now = int(time.time())
    ttl = (now // _DAY + 2) * _DAY - now
    return f"/api/v1/files/{m.group(1)}?token={sign_file(m.group(1), ttl_seconds=ttl)}"


def _safe_name(filename: str) -> str:
    return "".join(c for c in (filename or "") if c.isalnum() or c in "._-") or "file"


def content_disposition(filename: str) -> str:
    """Safe attachment header for a user-supplied filename (#211).

    Headers are latin-1, so a raw Telugu filename raised UnicodeEncodeError
    and the download 500ed; quotes/newlines/paths broke the header too.
    Emit an ASCII fallback plus RFC 5987 filename* with the cleaned
    original (basename only, no controls/quotes) when they differ."""
    cleaned = "".join(c for c in (filename or "").replace("\\", "/").rsplit("/", 1)[-1]
                      if c >= " " and c != '"').strip() or "file"
    fallback = "".join(c for c in cleaned if c.isascii() and (c.isalnum() or c in "._-"))
    if not fallback or fallback.startswith("."):
        fallback = "file" + fallback
    header = f'attachment; filename="{fallback}"'
    if cleaned != fallback:
        header += f"; filename*=UTF-8''{quote(cleaned, safe='')}"
    return header


def object_key(upload_id: str, filename: str) -> str:
    return f"uploads/{upload_id}/{_safe_name(filename)}"


def save_local(upload_id, filename, data: bytes):
    d = pathlib.Path(settings.upload_dir); d.mkdir(parents=True, exist_ok=True)
    path = d / f"{upload_id}_{_safe_name(filename)}"
    path.write_bytes(data)
    return str(path)


# ---- AWS Signature Version 4 ----

def _hmac(key: bytes, msg: str) -> bytes:
    return hmac.new(key, msg.encode(), hashlib.sha256).digest()


def sigv4_headers(method: str, url: str, *, access_key_id: str, secret_access_key: str,
                  region: str, payload_sha256: str, headers: dict[str, str] | None = None,
                  now: _dt.datetime | None = None, service: str = "s3") -> dict[str, str]:
    """Return the request headers (including Authorization) for a SigV4-signed
    S3 request. `url` must already be URI-encoded; query strings are not used."""
    now = now or _dt.datetime.now(_dt.timezone.utc)
    amz_date = now.strftime("%Y%m%dT%H%M%SZ")
    day = amz_date[:8]
    parts = urlsplit(url)
    out = dict(headers or {})
    out.setdefault("host", parts.netloc)
    out["x-amz-content-sha256"] = payload_sha256
    out["x-amz-date"] = amz_date
    canon = {k.lower().strip(): " ".join(str(v).split()) for k, v in out.items()}
    signed = ";".join(sorted(canon))
    canonical_request = "\n".join([
        method.upper(),
        parts.path or "/",
        parts.query,
        "".join(f"{k}:{canon[k]}\n" for k in sorted(canon)),
        signed,
        payload_sha256,
    ])
    scope = f"{day}/{region}/{service}/aws4_request"
    to_sign = "\n".join(["AWS4-HMAC-SHA256", amz_date, scope,
                         hashlib.sha256(canonical_request.encode()).hexdigest()])
    k = _hmac(("AWS4" + secret_access_key).encode(), day)
    k = _hmac(_hmac(_hmac(k, region), service), "aws4_request")
    signature = hmac.new(k, to_sign.encode(), hashlib.sha256).hexdigest()
    out["Authorization"] = (f"AWS4-HMAC-SHA256 Credential={access_key_id}/{scope}, "
                            f"SignedHeaders={signed}, Signature={signature}")
    out.pop("host", None)  # httpx sets Host itself from the URL
    return out


async def _s3_request(cfg: S3Config, method: str, key: str, data: bytes = b"",
                      extra: dict[str, str] | None = None) -> httpx.Response:
    url = cfg.object_url(key)
    headers = sigv4_headers(method, url, access_key_id=cfg.access_key_id,
                            secret_access_key=cfg.secret_access_key, region=cfg.region,
                            payload_sha256=hashlib.sha256(data).hexdigest() if data else EMPTY_SHA256,
                            headers=extra)
    try:
        async with httpx.AsyncClient(timeout=20, transport=_transport) as client:
            return await client.request(method, url, content=data or None, headers=headers)
    except httpx.HTTPError as e:
        raise StorageError(f"object storage unreachable: {type(e).__name__}") from e


async def save_upload(upload_id: str, filename: str, content_type: str, data: bytes) -> str:
    """Store bytes and return the value for Upload.stored_path."""
    cfg = S3Config.from_env()
    if cfg is None:
        return save_local(upload_id, filename, data)
    key = object_key(upload_id, filename)
    res = await _s3_request(cfg, "PUT", key, data, {"content-type": content_type})
    if res.status_code not in (200, 201):
        raise StorageError(f"object storage PUT failed: HTTP {res.status_code}")
    return S3_PREFIX + key


def is_s3_path(stored_path: str | None) -> bool:
    return bool(stored_path and stored_path.startswith(S3_PREFIX))


async def read_s3(stored_path: str) -> bytes | None:
    """Fetch an object saved by save_upload. None if it no longer exists."""
    cfg = S3Config.from_env()
    if cfg is None:
        raise StorageError("file is in object storage but S3 is not configured")
    res = await _s3_request(cfg, "GET", stored_path[len(S3_PREFIX):])
    if res.status_code == 404:
        return None
    if res.status_code != 200:
        raise StorageError(f"object storage GET failed: HTTP {res.status_code}")
    return res.content
