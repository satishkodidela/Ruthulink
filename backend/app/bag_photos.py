"""Bag photos a shop shows to farmers (#798).

A shop photographs each batch once and types what the bag says. Unlike
licence and bill photos, these are public, so the server never publishes the
phone's own file: it redraws the pixels into a new JPEG, which drops the GPS
position, camera data and comments, and makes a small copy for lists.

The photo shows only the outside of a bag. Nothing here says or implies that
a product is genuine.
"""
import asyncio
import hashlib
import io

from PIL import Image, ImageFilter, ImageOps, ImageStat

MAX_IMAGE_PIXELS = 40_000_000  # a small file must not expand into gigabytes
MAX_EDGE, THUMB_EDGE = 1600, 320
PHOTO_TYPES = ("image/jpeg", "image/png", "image/webp")
# "Unclear" only suggests a retake; it never blocks a shop. Starting values,
# to be tuned on real photos: mean brightness, and edge variance at 512 px.
DARK_MEAN, BLUR_VARIANCE = 40.0, 60.0
_LAPLACIAN = ImageFilter.Kernel((3, 3), (0, 1, 0, 1, -4, 1, 0, 1, 0), scale=1, offset=128)


class UnreadablePhoto(Exception):
    """The bytes are not a photo the server can open."""


def _open(data: bytes) -> Image.Image:
    try:
        img = Image.open(io.BytesIO(data))
        if img.width * img.height > MAX_IMAGE_PIXELS:
            raise UnreadablePhoto("too many pixels")
        img = ImageOps.exif_transpose(img).convert("RGBA")
    except UnreadablePhoto:
        raise
    except Exception as e:  # Pillow raises many types for damaged files
        raise UnreadablePhoto(type(e).__name__) from e
    # A new canvas carries only pixels: no EXIF, GPS, comments or profiles.
    clean = Image.new("RGB", img.size, "white")
    clean.paste(img, mask=img.getchannel("A"))
    return clean


def _jpeg(img: Image.Image, edge: int, quality: int) -> bytes:
    small = img.copy()
    small.thumbnail((edge, edge), Image.Resampling.LANCZOS)
    out = io.BytesIO()
    small.save(out, "JPEG", quality=quality, optimize=True)
    return out.getvalue()


def _is_unclear(img: Image.Image) -> bool:
    grey = img.convert("L")
    if ImageStat.Stat(grey).mean[0] < DARK_MEAN:
        return True
    grey.thumbnail((512, 512))
    edges = grey.filter(_LAPLACIAN)
    # The filter leaves a 1px border unfiltered; it would read as an edge.
    if min(edges.size) > 2:
        edges = edges.crop((1, 1, edges.width - 1, edges.height - 1))
    return ImageStat.Stat(edges).var[0] < BLUR_VARIANCE


def _clean(data: bytes, with_thumb: bool):
    img = _open(data)
    return {
        "photo": _jpeg(img, MAX_EDGE, 82),
        "thumb": _jpeg(img, THUMB_EDGE, 72) if with_thumb else None,
        "unclear": _is_unclear(img),
        "sha256": hashlib.sha256(data).hexdigest(),
    }


async def clean_photo(data: bytes, with_thumb: bool = False) -> dict:
    """{photo, thumb, unclear, sha256}. CPU work, so off the event loop."""
    return await asyncio.to_thread(_clean, data, with_thumb)
