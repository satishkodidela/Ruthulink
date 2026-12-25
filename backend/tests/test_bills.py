"""The farmer can open the shop's bill months later, and the shop can add it
after the bags have left. Nobody else can (#832)."""
import time

import pytest
from sqlalchemy import select

from app import security, storage
from app.models import AuditLog, Order, Upload
from tests.conftest import login, upload_photo
from tests.test_farmer_alerts import title, told
from tests.test_stuck_payments import Shopfloor, edit

API = "/api/v1"
BILL = b"\xff\xd8\xff\xe0bill"


@pytest.fixture
def floor(ctx, farmer, shop): return Shopfloor(ctx, farmer, shop)


async def collected(floor, **ready):
    await floor.upto("paid")
    assert (await floor.s("ready", **ready)).status_code == 200
    code = (await floor.seen())["pickup_code"]
    r = await floor.s("collect", code=code)
    assert r.json()["state"] == "collected", r.text


def old_link(url):
    """The same file link, as if it had been signed 100 days ago."""
    uid = storage.file_id(url)
    return f"{API}/files/{uid}?token={security.sign_file(uid, ttl_seconds=-70 * 24 * 3600)}"


# ---- opening it months later ----

async def test_an_old_bill_still_opens_for_farmer_shop_and_admin(ctx, floor, admin):
    await collected(floor, bill_photo_url=await upload_photo(floor.c, floor.shop))
    stored = old_link((await floor.seen())["bill_photo_url"])
    await edit(ctx, floor.id, bill_photo_url=stored)
    assert (await floor.c.get(stored)).status_code == 403  # the kept link is over
    floor.admin = admin
    for who in ("farmer", "shop", "admin"):
        got = await floor.c.get((await floor.seen(who))["bill_photo_url"])
        assert got.status_code == 200 and got.content == BILL, who
    listed = (await floor.c.get(f"{API}/orders", headers=floor.farmer)).json()
    url = next(o for o in listed if o["id"] == floor.id)["billPhotoUrl"]
    assert (await floor.c.get(url)).status_code == 200


async def test_the_link_is_short_lived_and_steady_within_a_day(floor):
    await collected(floor, bill_photo_url=await upload_photo(floor.c, floor.shop))
    one, two = [(await floor.seen())["bill_photo_url"] for _ in range(2)]
    exp = int(one.split("token=")[1].split(".")[0])
    assert 24 * 3600 - 60 <= exp - time.time() <= 48 * 3600
    # Equal unless the test runs across midnight UTC.
    assert one == two or exp % 86400 == 0


async def test_other_people_do_not_get_the_bill(ctx, floor, driver):
    await collected(floor, bill_photo_url=await upload_photo(floor.c, floor.shop))
    other = await login(floor.c, "9000000021", "farmer")
    for headers in (other, driver):
        assert (await floor.c.get(f"{API}/orders/{floor.id}", headers=headers)).status_code == 403


async def test_a_made_up_link_is_never_turned_into_a_real_one(ctx, floor):
    """Only a link this server signed is renewed, whatever the row holds."""
    secret = await upload_photo(floor.c, floor.farmer)
    fake = f"{API}/files/{storage.file_id(secret)}?token=9999999999.{'0' * 32}"
    assert storage.fresh_file_url(fake) == fake
    assert storage.fresh_file_url(None) is None
    assert storage.fresh_file_url("https://evil.example/x.png") == "https://evil.example/x.png"
    # An upload link is not a file link.
    uid = storage.file_id(secret)
    upload_only = f"{API}/files/{uid}?token={security.sign_file(uid, purpose='upload')}"
    assert storage.fresh_file_url(upload_only) == upload_only


async def test_the_driver_link_still_ends_after_30_days(ctx, farmer, shop, driver):
    c = ctx["client"]
    o = (await c.post(f"{API}/orders", headers=farmer, json={
        "shop_id": "s1", "fulfilment": "delivery", "village_id": "v1",
        "items": [{"product_id": "p7", "qty": 1}]})).json()
    assert (await c.post(f"{API}/orders/{o['id']}/accept", headers=shop)).status_code == 200
    assert (await c.post(f"{API}/orders/{o['id']}/driver-accept", headers=driver)).status_code == 200
    stored = old_link(await upload_photo(c, shop))
    await edit(ctx, o["id"], bill_photo_url=stored, state="delivered")
    assert (await c.get(f"{API}/orders/{o['id']}", headers=driver)).json()["bill_photo_url"] == stored
    assert (await c.get(f"{API}/orders/{o['id']}", headers=farmer)).json()["bill_photo_url"] != stored


# ---- the shop adds it late ----

async def test_shop_adds_a_missing_bill_after_handover_and_the_farmer_is_told(ctx, floor):
    await collected(floor)
    assert (await floor.seen())["bill_photo_url"] is None
    async with ctx["maker"]() as s: moved = (await s.get(Order, floor.id)).updated_at
    r = await floor.s("bill", bill_photo_url=await upload_photo(floor.c, floor.shop))
    assert r.status_code == 200, r.text
    assert r.json()["state"] == "collected" and r.json()["items"] and r.json()["bill_photo_url"]
    assert (await floor.c.get((await floor.seen())["bill_photo_url"])).content == BILL
    assert (await told(ctx, floor))[-1][0] == title("bill_added")
    async with ctx["maker"]() as s:
        assert (await s.get(Order, floor.id)).updated_at == moved
        assert (await s.execute(select(AuditLog).where(AuditLog.action == "order.bill_added"))).scalars().all()


async def test_after_handover_the_bill_is_never_swapped(ctx, floor):
    first = await upload_photo(floor.c, floor.shop)
    await collected(floor)
    assert (await floor.s("bill", bill_photo_url=first)).status_code == 200
    # The same request again (its reply was lost) is fine and says nothing new.
    assert (await floor.s("bill", bill_photo_url=first)).status_code == 200
    assert [t for t, _ in await told(ctx, floor)].count(title("bill_added")) == 1
    second = await upload_photo(floor.c, floor.shop, data=BILL + b"2")
    r = await floor.s("bill", bill_photo_url=second)
    assert r.status_code == 409 and "already" in r.json()["detail"]
    assert (await floor.f("dispute", reason="Bag is bad")).status_code == 200
    assert (await floor.s("bill", bill_photo_url=second)).status_code == 409
    assert (await floor.c.get((await floor.seen())["bill_photo_url"])).content == BILL


async def test_before_handover_a_new_photo_replaces_the_old_one(ctx, floor):
    await floor.upto("paid")
    await floor.s("ready", bill_photo_url=await upload_photo(floor.c, floor.shop))
    r = await floor.s("bill", bill_photo_url=await upload_photo(floor.c, floor.shop, data=BILL + b"2"))
    assert r.status_code == 200, r.text
    assert (await floor.c.get((await floor.seen())["bill_photo_url"])).content == BILL + b"2"
    assert title("bill_added") not in [t for t, _ in await told(ctx, floor)]


async def test_no_bill_before_payment_or_on_a_closed_order(ctx, floor):
    url = await upload_photo(floor.c, floor.shop)
    await floor.upto("accepted")
    assert (await floor.s("bill", bill_photo_url=url)).status_code == 409
    for state in ("cancelled", "expired", "rejected", "returned"):
        await edit(ctx, floor.id, state=state)
        assert (await floor.s("bill", bill_photo_url=url)).status_code == 409, state


async def test_only_this_shop_and_only_its_own_photo(ctx, floor, driver):
    await collected(floor)
    url = await upload_photo(floor.c, floor.shop)
    path = f"{API}/orders/{floor.id}/bill"
    for headers in (floor.farmer, driver):
        assert (await floor.c.post(path, headers=headers, json={"bill_photo_url": url})).status_code == 403
    # Someone else's file, an unknown file, and one that was never sent.
    theirs = await upload_photo(floor.c, floor.farmer)
    unknown = f"{API}/files/0b7c6e2e-1111-4a2b-9c3d-123456789abc?token=abc123"
    empty = (await floor.c.post(f"{API}/uploads", headers=floor.shop,
                                json={"filename": "b.jpg", "content_type": "image/jpeg"})).json()["file_url"]
    for bad in (theirs, unknown, empty, "https://evil.example/x.png", ""):
        assert (await floor.s("bill", bill_photo_url=bad)).status_code == 422, bad
    assert (await floor.s("bill")).status_code == 422
    assert (await floor.seen())["bill_photo_url"] is None


async def test_ready_refuses_someone_elses_photo_too(floor):
    await floor.upto("paid")
    r = await floor.s("ready", bill_photo_url=await upload_photo(floor.c, floor.farmer))
    assert r.status_code == 422
    assert (await floor.seen())["state"] == "paid"


async def test_a_lost_file_says_not_found(ctx, floor, tmp_path):
    url = await upload_photo(floor.c, floor.shop)
    async with ctx["maker"]() as s:
        up = await s.get(Upload, storage.file_id(url)); up.stored_path = str(tmp_path / "gone.jpg"); await s.commit()
    assert (await floor.c.get(url)).status_code == 404
