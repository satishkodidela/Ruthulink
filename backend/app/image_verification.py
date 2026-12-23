"""Deterministic upload image verification (#656).

No ML and no network: Pillow decodes JPEG/PNG/WebP and we compute simple,
explainable quality signals so admin reviewers can triage licence / bill /
loading / handover photos. Low quality is NEVER a rejection — it only
produces flags, a 0-100 score and a status (pass | warn | manual_review).
The only hard failure is bytes that claim to be a decodable image but do
not decode (corrupt / decompression bomb), raised as CorruptImageError.

HEIC and PDF are accepted uploads but Pillow cannot decode them here, so
they are routed to manual_review with flag ``unsupported_decode`` and no
score/dimensions.

Thresholds (calibrated on synthetic images, see tests):
- blank: grayscale stddev < 2 (single-colour / empty frame)
- too_dark: mean brightness < 40; overexposed: mean > 235 with almost no
  dark pixels and low contrast (a white bill/licence page with dark text
  must not flag as overexposed)
- low_contrast: stddev < 10 (suppressed when blank)
- blurry: variance of the Laplacian edge response on a <=512px grayscale
  downsample < 60 (sharp text/checkerboard/noise score >1000, gaussian
  blur radius >=2 scores <60; suppressed when blank)
- low_resolution: short edge < 480px or < 0.3 MP; for document purposes
  (licences, bill, product_bag) also long edge < 800px
- extreme_aspect: ratio > 3 or < 1/3
- possible_screenshot: exact common phone aspect (19.5:9, 20:9, 16:9 or
  portrait reciprocal, within 1.5%) for licence/bill purposes. 16:9 is a
  normal camera aspect, so it only flags for PNG; the tall phone aspects
  flag for any decodable format. Flag only — never a rejection.
"""
import hashlib
import io
import json
import math

from PIL import Image, ImageOps

# 10 MB upload cap already bounds bytes; this bounds decoded pixels so a
# small file cannot expand into gigabytes of RAM (decompression bomb).
MAX_IMAGE_PIXELS = 40_000_000
Image.MAX_IMAGE_PIXELS = MAX_IMAGE_PIXELS

PURPOSES = ("shop_licence", "driver_licence", "bill", "loading",
            "handover", "report", "product_bag", "other")
DECODABLE_TYPES = ("image/jpeg", "image/png", "image/webp")
STRICT_RESOLUTION_PURPOSES = ("shop_licence", "driver_licence", "bill",
                              "product_bag")
SCREENSHOT_PURPOSES = ("shop_licence", "driver_licence", "bill")

# Score deductions per flag; score is floored at 0.
DEDUCTIONS = {
    "blank": 60,
    "exact_duplicate": 50,
    "near_duplicate": 40,
    "blurry": 25,
    "too_dark": 20,
    "overexposed": 20,
    "low_resolution": 20,
    "low_contrast": 15,
    "extreme_aspect": 15,
    "possible_screenshot": 10,
    "unsupported_decode": 0,
}

_BLANK_STDDEV = 2.0
_LOW_CONTRAST_STDDEV = 10.0
_DARK_MEAN = 40.0
_BRIGHT_MEAN = 235.0
_BLUR_LAPLACIAN_VARIANCE = 60.0
_PHONE_ASPECTS = (19.5 / 9, 20 / 9, 16 / 9)


class CorruptImageError(Exception):
    """Bytes claim a decodable image type but do not decode."""


def _score(flags):
    return max(0.0, 100.0 - sum(DEDUCTIONS.get(f, 10) for f in flags))


def _status(flags):
    if "unsupported_decode" in flags or "blank" in flags \
            or "exact_duplicate" in flags or "near_duplicate" in flags:
        return "manual_review"
    return "warn" if flags else "pass"


def perceptual_hash(gray):
    """8x8 average hash as 16 hex chars."""
    small = gray.resize((8, 8), Image.LANCZOS)
    px = list(small.getdata())
    mean = sum(px) / len(px)
    bits = 0
    for p in px:
        bits = (bits << 1) | (1 if p > mean else 0)
    return f"{bits:016x}"


def hamming(a, b):
    try:
        return bin(int(a, 16) ^ int(b, 16)).count("1")
    except (TypeError, ValueError):
        return 64


def _laplacian_variance(px, w, h):
    if w < 3 or h < 3:
        return 0.0
    total = 0.0
    total_sq = 0.0
    n = 0
    for y in range(1, h - 1):
        row = y * w
        for x in range(1, w - 1):
            i = row + x
            v = px[i - 1] + px[i + 1] + px[i - w] + px[i + w] - 4 * px[i]
            total += v
            total_sq += v * v
            n += 1
    if not n:
        return 0.0
    mean = total / n
    return total_sq / n - mean * mean


def analyze_image(data: bytes, content_type: str, purpose: str = "other") -> dict:
    """Return verification metadata for one upload's bytes.

    Raises CorruptImageError for undecodable JPEG/PNG/WebP. Duplicate
    detection needs the DB, so it happens in the route and is merged in
    with apply_duplicate().
    """
    result = {
        "purpose": purpose if purpose in PURPOSES else "other",
        "byte_size": len(data),
        "sha256": hashlib.sha256(data).hexdigest(),
        "perceptual_hash": None,
        "width": None,
        "height": None,
        "quality_status": None,
        "quality_score": None,
        "quality_flags": [],
        "duplicate": False,
        "duplicate_of_upload_id": None,
    }
    if content_type not in DECODABLE_TYPES:
        result["quality_flags"] = ["unsupported_decode"]
        result["quality_status"] = "manual_review"
        return result
    try:
        with Image.open(io.BytesIO(data)) as img:
            if img.width * img.height > MAX_IMAGE_PIXELS:
                raise CorruptImageError("image dimensions too large")
            img.seek(0)  # first frame of animated WebP
            img.load()
            img = ImageOps.exif_transpose(img)
            width, height = img.size
            gray = img.convert("L")
    except CorruptImageError:
        raise
    except Exception as e:  # UnidentifiedImageError, OSError, bomb, ...
        raise CorruptImageError(str(e)) from e

    result["width"], result["height"] = width, height
    result["perceptual_hash"] = perceptual_hash(gray)

    small = gray.copy()
    small.thumbnail((512, 512), Image.LANCZOS)
    px = list(small.getdata())
    n = len(px)
    mean = sum(px) / n
    variance = sum((p - mean) ** 2 for p in px) / n
    stddev = math.sqrt(variance)
    # <128, not <50: downsampling dilutes thin dark text to grey.
    dark_fraction = sum(1 for p in px if p < 128) / n

    flags = []
    blank = stddev < _BLANK_STDDEV
    if blank:
        flags.append("blank")
    if mean < _DARK_MEAN:
        flags.append("too_dark")
    elif mean > _BRIGHT_MEAN and dark_fraction < 0.001 and stddev < 20:
        flags.append("overexposed")
    if not blank and stddev < _LOW_CONTRAST_STDDEV:
        flags.append("low_contrast")
    if not blank and _laplacian_variance(px, small.width, small.height) \
            < _BLUR_LAPLACIAN_VARIANCE:
        flags.append("blurry")
    if min(width, height) < 480 or width * height < 300_000 or (
            purpose in STRICT_RESOLUTION_PURPOSES
            and max(width, height) < 800):
        flags.append("low_resolution")
    ratio = width / height if height else 0
    if ratio > 3 or ratio < 1 / 3:
        flags.append("extreme_aspect")
    elif purpose in SCREENSHOT_PURPOSES:
        long_ratio = max(ratio, 1 / ratio) if ratio else 0
        for aspect in _PHONE_ASPECTS:
            if abs(long_ratio - aspect) / aspect <= 0.015:
                # 16:9 is a normal camera aspect: only suspect a
                # screenshot when it arrives as PNG.
                if aspect == 16 / 9 and content_type != "image/png":
                    continue
                flags.append("possible_screenshot")
                break

    result["quality_flags"] = flags
    result["quality_score"] = _score(flags)
    result["quality_status"] = _status(flags)
    return result


def apply_duplicate(result: dict, duplicate_of_upload_id, exact: bool) -> dict:
    """Merge a duplicate finding into an analyze_image() result."""
    flag = "exact_duplicate" if exact else "near_duplicate"
    if flag not in result["quality_flags"]:
        result["quality_flags"] = [*result["quality_flags"], flag]
    result["duplicate"] = True
    result["duplicate_of_upload_id"] = duplicate_of_upload_id
    if result["quality_score"] is not None:
        result["quality_score"] = _score(result["quality_flags"])
    result["quality_status"] = _status(result["quality_flags"])
    return result


def parse_flags(raw):
    try:
        flags = json.loads(raw or "[]")
        return flags if isinstance(flags, list) else []
    except (TypeError, ValueError):
        return []


def public_verification(result: dict) -> dict:
    """Client-facing verification: duplicate is a boolean only — never the
    other upload's id or owner (privacy)."""
    return {
        "status": result["quality_status"],
        "score": result["quality_score"],
        "flags": result["quality_flags"],
        "width": result["width"],
        "height": result["height"],
        "duplicate": bool(result.get("duplicate")),
        "purpose": result["purpose"],
    }


def admin_verification(upload) -> dict:
    """Admin-facing verification for a stored Upload row (may include the
    duplicate target id so a reviewer can compare the two files)."""
    if upload is None or upload.verified_at is None:
        return None
    return {
        "status": upload.quality_status,
        "score": upload.quality_score,
        "flags": parse_flags(upload.quality_flags),
        "width": upload.width,
        "height": upload.height,
        "purpose": upload.purpose,
        "duplicate": upload.duplicate_of_upload_id is not None,
        "duplicate_of_upload_id": upload.duplicate_of_upload_id,
        "verified_at": upload.verified_at.isoformat()
        if upload.verified_at else None,
    }
