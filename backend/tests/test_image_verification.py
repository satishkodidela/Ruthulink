"""Image verification (#656): deterministic quality/duplicate signals on
uploads, admin-only enrichment, no leakage to public serializers."""
import io
import json
import random

import pytest
from PIL import Image, ImageDraw, ImageFilter
from sqlalchemy import select

from app.image_verification import analyze_image, CorruptImageError
from app.models import Driver, Order, Shop, Upload, User
from tests.conftest import image_bytes


def _encode(img, fmt="JPEG"):
    buf = io.BytesIO()
    img.save(buf, fmt)
    return buf.getvalue()


def _noise(size=(800, 600), seed=7):
    rng = random.Random(seed)
    img = Image.new("L", size)
    img.putdata([rng.randint(0, 255) for _ in range(size[0] * size[1])])
    return img.convert("RGB")


# ---- unit: analysis ----

def test_sharp_image_passes():
    r = analyze_image(image_bytes(), "image/jpeg", "bill")
    assert r["quality_status"] == "pass" and r["quality_flags"] == []
    assert r["quality_score"] == 100
    assert (r["width"], r["height"]) == (800, 600)
    assert len(r["sha256"]) == 64 and len(r["perceptual_hash"]) == 16


def test_blurry_dark_blank_lowres_flags():
    blurred = _encode(_noise().filter(ImageFilter.GaussianBlur(4)))
    r = analyze_image(blurred, "image/jpeg", "other")
    assert "blurry" in r["quality_flags"] and r["quality_status"] == "warn"

    dark = _encode(_noise().point(lambda p: p // 10))
    r = analyze_image(dark, "image/jpeg", "other")
    assert "too_dark" in r["quality_flags"]

    blank = _encode(Image.new("RGB", (800, 600), (200, 200, 200)))
    r = analyze_image(blank, "image/jpeg", "other")
    assert "blank" in r["quality_flags"]
    assert r["quality_status"] == "manual_review"
    assert "blurry" not in r["quality_flags"]  # no redundant flags

    small = image_bytes(size=(320, 240))
    r = analyze_image(small, "image/jpeg", "other")
    assert "low_resolution" in r["quality_flags"]
    # Document purposes are stricter: 640x480 is fine generally, not a bill.
    doc = image_bytes(size=(640, 480))
    assert "low_resolution" not in analyze_image(doc, "image/jpeg", "other")["quality_flags"]
    assert "low_resolution" in analyze_image(doc, "image/jpeg", "bill")["quality_flags"]


def test_white_document_not_overexposed_but_washed_out_is():
    page = Image.new("RGB", (1000, 700), (255, 255, 255))
    d = ImageDraw.Draw(page)
    for i in range(20):
        d.text((50, 30 + i * 30), "RythuLink licence bill total 1350", fill=(0, 0, 0))
    r = analyze_image(_encode(page), "image/jpeg", "bill")
    assert "overexposed" not in r["quality_flags"]

    washed = _encode(_noise().point(lambda p: 240 + p // 16))
    r = analyze_image(washed, "image/jpeg", "other")
    assert "overexposed" in r["quality_flags"]


def test_screenshot_and_extreme_aspect_heuristics():
    phone_png = image_bytes("PNG", size=(1080, 2400))  # 20:9 portrait
    r = analyze_image(phone_png, "image/png", "shop_licence")
    assert "possible_screenshot" in r["quality_flags"]
    # Same shape for a non-document purpose does not flag.
    r = analyze_image(phone_png, "image/png", "loading")
    assert "possible_screenshot" not in r["quality_flags"]
    # 16:9 JPEG is a normal camera photo; 16:9 PNG licence is suspect.
    wide = image_bytes("JPEG", size=(1280, 720))
    assert "possible_screenshot" not in analyze_image(wide, "image/jpeg", "bill")["quality_flags"]
    wide_png = image_bytes("PNG", size=(1280, 720))
    assert "possible_screenshot" in analyze_image(wide_png, "image/png", "bill")["quality_flags"]

    strip = image_bytes(size=(1600, 400))
    assert "extreme_aspect" in analyze_image(strip, "image/jpeg", "other")["quality_flags"]


def test_corrupt_and_unsupported():
    with pytest.raises(CorruptImageError):
        analyze_image(b"\xff\xd8\xff\xe0not-a-jpeg", "image/jpeg", "bill")
    with pytest.raises(CorruptImageError):
        analyze_image(b"\x89PNG\r\n\x1a\nnot-a-png", "image/png", "bill")
    for ctype, payload in (("image/heic", b"\x00\x00\x00\x18ftypheicx"),
                           ("application/pdf", b"%PDF-1.7 x")):
        r = analyze_image(payload, ctype, "shop_licence")
        assert r["quality_status"] == "manual_review"
        assert r["quality_flags"] == ["unsupported_decode"]
        assert r["quality_score"] is None and r["width"] is None
        assert len(r["sha256"]) == 64 and r["byte_size"] == len(payload)


# ---- API ----

async def _upload(c, headers, payload, ctype="image/jpeg", purpose=None,
                  filename="photo.jpg"):
    body = {"filename": filename, "content_type": ctype}
    if purpose is not None:
        body["purpose"] = purpose
    r = await c.post("/api/v1/uploads", headers=headers, json=body)
    assert r.status_code == 200, r.text
    up = r.json()
    r = await c.put(up["upload_url"], content=payload)
    return up, r


async def test_purpose_validation_and_default(ctx, farmer):
    c = ctx["client"]
    r = await c.post("/api/v1/uploads", headers=farmer, json={
        "filename": "x.jpg", "content_type": "image/jpeg", "purpose": "aadhaar"})
    assert r.status_code == 422
    up, r = await _upload(c, farmer, image_bytes())
    assert r.status_code == 200, r.text
    v = r.json()["verification"]
    assert v["purpose"] == "other" and v["status"] == "pass"
    assert v["duplicate"] is False and (v["width"], v["height"]) == (800, 600)
    async with ctx["maker"]() as s:
        row = await s.get(Upload, up["id"])
        assert row.purpose == "other" and row.verified_at is not None
        assert row.byte_size == len(image_bytes()) and row.sha256
        assert json.loads(row.quality_flags) == []


async def test_corrupt_upload_rejected_and_not_stored(ctx, farmer):
    c = ctx["client"]
    up, r = await _upload(c, farmer, b"\xff\xd8\xff\xe0fake-jpeg",
                          purpose="shop_licence")
    assert r.status_code == 422
    assert "corrupt" in r.json()["detail"].lower()
    assert (await c.get(up["file_url"])).status_code == 404
    async with ctx["maker"]() as s:
        row = await s.get(Upload, up["id"])
        assert row.stored_path is None and row.verified_at is None


async def test_low_quality_still_stores_with_warning(ctx, farmer):
    c = ctx["client"]
    blank = _encode(Image.new("RGB", (800, 600), (10, 10, 10)))
    up, r = await _upload(c, farmer, blank, purpose="bill")
    assert r.status_code == 200, r.text  # never reject low quality
    v = r.json()["verification"]
    assert v["status"] == "manual_review" and "blank" in v["flags"]


async def test_exact_and_near_duplicate(ctx, farmer, shop):
    c = ctx["client"]
    payload = image_bytes()
    first, r = await _upload(c, farmer, payload, purpose="bill")
    assert r.json()["verification"]["duplicate"] is False

    # Same bytes, different owner/purpose: exact duplicate, but the client
    # response must not reveal the other upload's id.
    second, r = await _upload(c, shop, payload, purpose="shop_licence")
    v = r.json()["verification"]
    assert v["duplicate"] is True and "exact_duplicate" in v["flags"]
    assert v["status"] == "manual_review"
    assert first["id"] not in r.text
    async with ctx["maker"]() as s:
        row = await s.get(Upload, second["id"])
        assert row.duplicate_of_upload_id == first["id"]

    # Near duplicate: same scene re-encoded at lower quality / resized.
    img = Image.open(io.BytesIO(payload)).resize((760, 570))
    near, r = await _upload(c, farmer, _encode(img), purpose="bill")
    v = r.json()["verification"]
    assert v["duplicate"] is True and "near_duplicate" in v["flags"], v
    assert v["status"] == "manual_review"


async def test_heic_and_pdf_manual_review_via_api(ctx, farmer):
    c = ctx["client"]
    _, r = await _upload(c, farmer, b"\x00\x00\x00\x18ftypheicbytes",
                         ctype="image/heic", purpose="driver_licence",
                         filename="licence.heic")
    assert r.status_code == 200, r.text
    v = r.json()["verification"]
    assert v["status"] == "manual_review" and v["flags"] == ["unsupported_decode"]
    assert v["score"] is None and v["width"] is None

    _, r = await _upload(c, farmer, b"%PDF-1.7 fake", ctype="application/pdf",
                         purpose="shop_licence", filename="licence.pdf")
    assert r.status_code == 200, r.text
    assert r.json()["verification"]["status"] == "manual_review"


async def test_admin_enrichment_and_no_public_leak(ctx, farmer, admin):
    c = ctx["client"]
    doc, r = await _upload(c, farmer, _encode(_noise(seed=11)), purpose="shop_licence")
    assert r.status_code == 200
    # Distinct noise scenes: checkerboard seeds share a perceptual hash.
    lic, r = await _upload(c, farmer, _encode(_noise(seed=12)),
                           purpose="driver_licence")
    bill, r = await _upload(c, farmer, _encode(_noise(seed=13)), purpose="bill")
    async with ctx["maker"]() as s:
        shop_row = await s.get(Shop, "s1")
        shop_row.document_url = doc["file_url"]
        driver_row = (await s.execute(select(Driver))).scalars().first()
        driver_row.licence_photo_url = lic["file_url"]
        driver_id = driver_row.id
        farmer_id = (await s.execute(select(User).where(
            User.role == "farmer"))).scalars().first().id
        order = Order(farmer_id=farmer_id, shop_id="s1", fulfilment="pickup",
                      bill_photo_url=bill["file_url"])
        s.add(order)
        await s.commit()
        order_id = order.id

    shops = (await c.get("/api/v1/admin/shops", headers=admin)).json()
    row = next(x for x in shops if x["id"] == "s1")
    v = row["document_verification"]
    assert v["status"] == "pass" and v["purpose"] == "shop_licence"
    assert v["duplicate"] is False and v["verified_at"]
    # Shops without a document get None, not a fabricated verdict.
    assert any(x["document_verification"] is None for x in shops
               if x["id"] != "s1")

    drivers = (await c.get("/api/v1/admin/drivers", headers=admin)).json()
    row = next(x for x in drivers if x["id"] == driver_id)
    assert row["licence_verification"]["purpose"] == "driver_licence"

    orders = (await c.get("/api/v1/admin/orders", headers=admin)).json()
    row = next(x for x in orders if x["id"] == order_id)
    assert row["bill_verification"]["status"] == "pass"
    assert row["loading_verification"] is None
    assert row["handover_verification"] is None

    # Public shop serializer must not leak verification/duplicate data.
    public = (await c.get("/api/v1/shops/s1")).json()
    assert "document_verification" not in public
    assert "quality" not in json.dumps(public)
    assert "duplicate" not in json.dumps(public)


def test_migration_0019_on_production_shape(tmp_path):
    """Old uploads table (pre-0019 columns) upgrades in place; model
    metadata and migrated schema agree."""
    import importlib.util
    import pathlib

    import sqlalchemy as sa
    from alembic.migration import MigrationContext
    from alembic.operations import Operations

    from app.models import Upload as UploadModel

    engine = sa.create_engine(f"sqlite:///{tmp_path}/prod.db")
    with engine.begin() as conn:
        conn.execute(sa.text(
            "CREATE TABLE users (id VARCHAR PRIMARY KEY)"))
        conn.execute(sa.text(
            "CREATE TABLE uploads (id VARCHAR PRIMARY KEY, owner_id VARCHAR "
            "REFERENCES users(id), filename VARCHAR, content_type VARCHAR, "
            "stored_path VARCHAR, created_at DATETIME)"))
        conn.execute(sa.text(
            "INSERT INTO uploads VALUES ('u1','o1','a.jpg','image/jpeg',"
            "'/x/a.jpg','2026-12-01')"))
        path = (pathlib.Path(__file__).parents[1] / "alembic" / "versions"
                / "0019_upload_verification.py")
        spec = importlib.util.spec_from_file_location("mig0019", path)
        mig = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mig)
        assert mig.down_revision == "0018"
        ctx = MigrationContext.configure(conn)
        with Operations.context(ctx):
            mig.upgrade()
            mig.upgrade()  # guarded: second run is a no-op
        cols = {c["name"] for c in sa.inspect(conn).get_columns("uploads")}
        assert cols == {c.name for c in UploadModel.__table__.columns}
        indexes = {i["name"] for i in sa.inspect(conn).get_indexes("uploads")}
        assert "ix_uploads_sha256" in indexes
        row = conn.execute(sa.text(
            "SELECT purpose, quality_flags, sha256 FROM uploads "
            "WHERE id='u1'")).one()
        assert row == ("other", "[]", None)
        with Operations.context(ctx):
            mig.downgrade()
        cols = {c["name"] for c in sa.inspect(conn).get_columns("uploads")}
        assert "purpose" not in cols and "sha256" not in cols
