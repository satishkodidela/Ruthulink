"""Bag photos a shop shows to farmers (#798): what may become public, what is
kept private, and what is refused."""
import io
import os
import random
import sqlite3
import subprocess
import sys
import pathlib

import pytest
from PIL import Image
from sqlalchemy import select, update

from app import models as m
from app.security import hash_password

API = "/api/v1"
BAG = {"company": "Coromandel International", "batch_no": "B-1042", "printed_price_paise": 180000}


def photo(seed=1, size=(1200, 900), fmt="JPEG", **save):
    """A sharp, busy picture; each seed gives a different one."""
    rnd = random.Random(seed)
    img = Image.new("RGB", (size[0] // 20, size[1] // 20))
    img.putdata([tuple(rnd.randrange(256) for _ in range(3)) for _ in range(img.width * img.height)])
    out = io.BytesIO()
    img.resize(size, Image.Resampling.NEAREST).save(out, fmt, **save)
    return out.getvalue()


def photo_with_location(seed=1):
    exif = Image.Exif()
    exif[0x010F] = "SecretPhoneMaker"
    gps = exif.get_ifd(0x8825)
    gps[1], gps[2] = "N", (17.0, 8.0, 24.0)
    exif[0x8825] = gps
    return photo(seed, exif=exif, comment=b"SecretComment")


async def upload(c, who, data, content_type="image/jpeg", name="bag.jpg"):
    r = await c.post(f"{API}/uploads", headers=who, json={"filename": name, "content_type": content_type})
    assert r.status_code == 200, r.text
    put = await c.put(r.json()["upload_url"], content=data)
    assert put.status_code == 200, put.text
    return r.json()["id"], put.json()["file_url"]


async def save(c, who, upload_id, product="p7", **over):
    return await c.post(f"{API}/shops/me/stock/{product}/bag-photo", headers=who,
                        json={**BAG, "upload_id": upload_id, **over})


async def second_shop(ctx):
    """An approved shop with its own owner, stocking p7."""
    async with ctx["maker"]() as s:
        s.add(m.User(id="u-other", phone="9000000555", role="shop", name="Other",
                     password_hash=hash_password("secret1")))
        await s.flush()
        await s.execute(update(m.Shop).where(m.Shop.id == "s2").values(owner_id="u-other"))
        if not (await s.execute(select(m.ShopStock).where(m.ShopStock.shop_id == "s2",
                                                          m.ShopStock.product_id == "p7"))).first():
            s.add(m.ShopStock(shop_id="s2", product_id="p7", qty=5, price_paise=1000))
        await s.commit()
    r = await ctx["client"].post(f"{API}/auth/login", json={"phone": "9000000555", "password": "secret1", "role": "shop"})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


async def test_saved_photo_is_public_and_says_what_the_shop_typed(ctx, shop):
    c = ctx["client"]
    front, _ = await upload(c, shop, photo(1, (3000, 2000)))
    label, _ = await upload(c, shop, photo(2))
    r = await save(c, shop, front, label_upload_id=label, company="  Company   X ")
    assert r.status_code == 201, r.text
    b = r.json()
    assert (b["company"], b["batchNo"], b["printedPricePaise"], b["state"]) == ("Company X", "B-1042", 180000, "live")
    assert b["takenAt"] and not b["unclear"]
    for key, edge in (("thumbUrl", 320), ("frontUrl", 1600), ("labelUrl", 1600)):
        got = await c.get(b[key])  # a guest, no login
        assert got.status_code == 200 and got.headers["content-type"] == "image/jpeg"
        assert "max-age" in got.headers["cache-control"]
        assert max(Image.open(io.BytesIO(got.content)).size) <= edge
    mine = (await c.get(f"{API}/shops/me/bag-photos", headers=shop)).json()
    assert [x["id"] for x in mine] == [b["id"]]


async def test_location_and_camera_data_are_gone_everywhere(ctx, shop):
    c = ctx["client"]
    raw = photo_with_location()
    assert b"SecretPhoneMaker" in raw and b"SecretComment" in raw
    front, private_url = await upload(c, shop, raw)
    b = (await save(c, shop, front)).json()
    for url in (b["frontUrl"], b["thumbUrl"], private_url):  # the private copy too
        data = (await c.get(url)).content
        img = Image.open(io.BytesIO(data))
        assert not img.getexif() and "exif" not in img.info and "comment" not in img.info
        assert b"SecretPhoneMaker" not in data and b"SecretComment" not in data
    async with ctx["maker"]() as s:
        path = (await s.get(m.Upload, front)).stored_path
    leftovers = [p for p in pathlib.Path(path).parent.glob(f"{front}*")
                 if b"SecretPhoneMaker" in p.read_bytes()]
    assert leftovers == []


async def test_what_the_shop_must_say(ctx, shop):
    c = ctx["client"]
    front, _ = await upload(c, shop, photo())
    async with ctx["maker"]() as s:
        assert not (await s.get(m.Product, "p7")).manufacturer  # a plain name: must ask
    for bad in ({"company": " "}, {"batch_no": None}, {"batch_no": "  "}, {"no_batch": True},
                {"printed_price_paise": 0}, {"label_upload_id": front}):
        assert (await save(c, shop, front, **bad)).status_code == 422, bad
    r = await save(c, shop, front, batch_no=None, no_batch=True)
    assert r.status_code == 201 and r.json()["batchNo"] is None


async def test_branded_product_keeps_its_catalogue_company(ctx, shop):
    c = ctx["client"]
    async with ctx["maker"]() as s:
        await s.execute(update(m.Product).where(m.Product.id == "p7").values(manufacturer="IFFCO"))
        await s.commit()
    front, _ = await upload(c, shop, photo())
    assert (await save(c, shop, front, company="Someone else")).json()["company"] == "IFFCO"


async def test_only_stocked_products_and_never_urea(ctx, shop, farmer):
    c = ctx["client"]
    front, _ = await upload(c, shop, photo())
    async with ctx["maker"]() as s:
        s.add(m.Product(id="p-unlisted", name="Not stocked")); await s.commit()
    assert (await save(c, shop, front, product="p1")).status_code == 422  # urea
    assert (await save(c, shop, front, product="p-unlisted")).status_code == 422
    assert (await save(c, shop, front, product="nope")).status_code == 404
    assert (await save(c, farmer, front)).status_code == 403
    assert (await c.get(f"{API}/shops/me/bag-photos")).status_code == 401


async def test_private_files_cannot_be_published(ctx, shop, farmer):
    c = ctx["client"]
    # Someone else's upload.
    other, _ = await upload(c, farmer, photo(1))
    assert (await save(c, shop, other)).status_code == 404
    # The shop's own licence.
    licence, licence_url = await upload(c, shop, photo(2))
    async with ctx["maker"]() as s:
        await s.execute(update(m.Shop).where(m.Shop.id == "s1").values(document_url=licence_url)); await s.commit()
    assert (await save(c, shop, licence)).status_code == 422
    # A photo already used on an order, whichever kind.
    async with ctx["maker"]() as s:
        o = m.Order(farmer_id=(await s.execute(select(m.User.id).where(m.User.role == "farmer"))).scalars().first(),
                    shop_id="s1", fulfilment="pickup", state="ready")
        s.add(o); await s.commit(); oid = o.id
    for n, col in enumerate(("bill_photo_url", "loading_photo_url", "handover_photo_url", "report_photo_url")):
        used, url = await upload(c, shop, photo(10 + n))
        async with ctx["maker"]() as s:
            await s.execute(update(m.Order).where(m.Order.id == oid).values({col: url})); await s.commit()
        assert (await save(c, shop, used)).status_code == 422, col
    # An old upload is not today's bag.
    old, _ = await upload(c, shop, photo(30))
    async with ctx["maker"]() as s:
        from datetime import timedelta
        await s.execute(update(m.Upload).where(m.Upload.id == old).values(created_at=m.now() - timedelta(hours=2)))
        await s.commit()
    assert (await save(c, shop, old)).status_code == 422
    # Nothing slipped through, and the public address opens only bag photos.
    assert (await c.get(f"{API}/shops/me/bag-photos", headers=shop)).json() == []
    for size in ("front", "thumb", "label"):
        assert (await c.get(f"{API}/bag-photos/{licence}/{size}")).status_code == 404


async def test_heic_pdf_and_damaged_photos_are_refused(ctx, shop):
    c = ctx["client"]
    heic, _ = await upload(c, shop, b"\x00\x00\x00\x18ftypheic" + b"0" * 40, "image/heic", "a.heic")
    pdf, _ = await upload(c, shop, b"%PDF-1.4 hello", "application/pdf", "a.pdf")
    broken, _ = await upload(c, shop, b"\xff\xd8\xff\xe0 not really a photo")
    for up in (heic, pdf, broken):
        r = await save(c, shop, up)
        assert r.status_code == 422, r.text
    # A tiny file that would unpack to a huge picture.
    bomb = io.BytesIO(); Image.new("1", (9000, 9000)).save(bomb, "PNG")
    up, _ = await upload(c, shop, bomb.getvalue(), "image/png", "a.png")
    assert (await save(c, shop, up)).status_code == 422


async def test_dark_or_blurred_photo_is_saved_with_a_warning(ctx, shop):
    c = ctx["client"]
    out = io.BytesIO(); Image.new("RGB", (900, 900), (12, 12, 12)).save(out, "JPEG")
    up, _ = await upload(c, shop, out.getvalue())
    r = await save(c, shop, up)
    assert r.status_code == 201 and r.json()["unclear"] is True and r.json()["state"] == "live"


async def test_new_photo_replaces_the_old_one_and_keeps_it(ctx, shop):
    c = ctx["client"]
    first = (await save(c, shop, (await upload(c, shop, photo(1)))[0])).json()
    second = (await save(c, shop, (await upload(c, shop, photo(2)))[0], batch_no="B-2")).json()
    assert (await c.get(first["frontUrl"])).status_code == 404
    assert (await c.get(second["frontUrl"])).status_code == 200
    async with ctx["maker"]() as s:
        states = dict((await s.execute(select(m.BagPhoto.id, m.BagPhoto.state))).all())
        old = await s.get(m.BagPhoto, first["id"])
        assert pathlib.Path((await s.get(m.Upload, old.front_upload_id)).stored_path).exists()
    assert states == {first["id"]: "replaced", second["id"]: "live"}
    assert [x["batchNo"] for x in (await c.get(f"{API}/shops/me/bag-photos", headers=shop)).json()] == ["B-2"]


async def test_same_request_twice_saves_once(ctx, shop):
    c = ctx["client"]
    up, _ = await upload(c, shop, photo())
    a, b = await save(c, shop, up), await save(c, shop, up)
    assert a.status_code == b.status_code == 201 and a.json()["id"] == b.json()["id"]
    async with ctx["maker"]() as s:
        s.add(m.ShopStock(shop_id="s1", product_id="p-x2", qty=1, price_paise=100))
        s.add(m.Product(id="p-x2", name="Another")); await s.commit()
    assert (await save(c, shop, up, product="p-x2")).status_code == 409
    again, _ = await upload(c, shop, photo())  # the same file, sent again
    assert (await save(c, shop, again, product="p-x2")).status_code == 409


async def test_photo_copied_from_another_shop_is_held(ctx, shop):
    c = ctx["client"]
    other = await second_shop(ctx)
    mine = (await save(c, shop, (await upload(c, shop, photo(1)))[0])).json()
    own = (await save(c, other, (await upload(c, other, photo(5)))[0])).json()
    copied = (await save(c, other, (await upload(c, other, photo(1)))[0])).json()
    assert copied["state"] == "held"
    assert (await c.get(f"{API}/bag-photos/{copied['id']}/front")).status_code == 404
    assert (await c.get(copied["frontUrl"])).status_code == 200  # its own shop still sees it
    # Neither shop's real photo disappears because of it.
    assert (await c.get(mine["frontUrl"])).status_code == 200
    assert (await c.get(own["frontUrl"])).status_code == 200


async def test_hidden_photo_is_not_public_and_cannot_be_sent_again(ctx, shop):
    c = ctx["client"]
    b = (await save(c, shop, (await upload(c, shop, photo(1)))[0])).json()
    async with ctx["maker"]() as s:
        await s.execute(update(m.BagPhoto).values(state="hidden", hide_reason="Can't read it")); await s.commit()
    assert (await c.get(b["frontUrl"])).status_code == 404
    mine = (await c.get(f"{API}/shops/me/bag-photos", headers=shop)).json()
    assert (mine[0]["state"], mine[0]["hideReason"]) == ("hidden", "Can't read it")
    assert (await save(c, shop, (await upload(c, shop, photo(1)))[0])).status_code == 422
    assert (await save(c, shop, (await upload(c, shop, photo(2)))[0])).json()["state"] == "live"


async def test_photo_is_not_public_when_the_shop_is_not(ctx, shop):
    c = ctx["client"]
    b = (await save(c, shop, (await upload(c, shop, photo()))[0])).json()
    async with ctx["maker"]() as s:
        await s.execute(update(m.Shop).where(m.Shop.id == "s1").values(status="suspended")); await s.commit()
    assert (await c.get(b["frontUrl"])).status_code == 404


async def test_lost_file_is_not_found_not_a_crash(ctx, shop):
    c = ctx["client"]
    b = (await save(c, shop, (await upload(c, shop, photo()))[0])).json()
    async with ctx["maker"]() as s:
        row = await s.get(m.BagPhoto, b["id"]); os.remove(row.thumb_path)
    assert (await c.get(b["thumbUrl"])).status_code == 404


def test_migration_matches_the_model(tmp_path):
    """Old database (0022) up, down and up again; same columns as create_all."""
    backend = pathlib.Path(__file__).parents[1]
    db = tmp_path / "old.db"
    env = {**os.environ, "DATABASE_URL": f"sqlite+aiosqlite:///{db}"}
    run = lambda *a: subprocess.run([sys.executable, "-m", "alembic", *a], cwd=backend, env=env,
                                    check=True, capture_output=True, text=True)
    run("upgrade", "0022")
    con = sqlite3.connect(db)
    # 0001 builds from today's models, so drop the table to get an old database.
    con.execute("DROP TABLE IF EXISTS bag_photos"); con.commit()
    run("upgrade", "head")
    cols = lambda: {r[1]: bool(r[3]) for r in con.execute("PRAGMA table_info(bag_photos)")}
    want = {col.name: not col.nullable for col in m.BagPhoto.__table__.columns}
    assert cols() == want
    indexes = {r[1] for r in con.execute("PRAGMA index_list(bag_photos)")}
    assert {i.name for i in m.BagPhoto.__table__.indexes} <= indexes
    run("downgrade", "0022"); assert cols() == {}
    run("upgrade", "head"); assert cols() == want
    con.close()
