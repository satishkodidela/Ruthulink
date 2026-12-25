"""An order keeps the bag its farmer was shown (#810)."""
import os
import pathlib
import sqlite3
import subprocess
import sys
import time

import pytest
from sqlalchemy import create_engine, event, update
from sqlalchemy.orm import Session

from app import models as m
from app import security
from .conftest import login
from .test_bag_photo_offers import set_price
from .test_bag_photos import API, photo, save, upload

LINKS = ("thumbUrl", "frontUrl")


async def order(c, who, items=None):
    r = await c.post(f"{API}/orders", headers=who, json={
        "shop_id": "s1", "fulfilment": "pickup", "items": items or [{"product_id": "p7", "qty": 1}]})
    assert r.status_code == 201, r.text
    return r.json()


async def read(c, who, order_id):
    return (await c.get(f"{API}/orders/{order_id}", headers=who)).json()


async def set_state(ctx, photo_id, state):
    async with ctx["maker"]() as s:
        await s.execute(update(m.BagPhoto).where(m.BagPhoto.id == photo_id).values(state=state)); await s.commit()


@pytest.fixture
async def shown(ctx, shop):
    return (await save(ctx["client"], shop, (await upload(ctx["client"], shop, photo(1)))[0])).json()


async def test_a_later_photo_does_not_change_the_order(ctx, shop, farmer, admin, shown):
    c = ctx["client"]
    made = await order(c, farmer)
    bag = made["items"][0]["bagPhoto"]
    assert (bag["id"], bag["batchNo"], bag["unit"]) == (shown["id"], "B-1042", "bag")
    newer = (await save(c, shop, (await upload(c, shop, photo(2)))[0], batch_no="B-2")).json()
    for who in (farmer, shop, admin):
        again = (await read(c, who, made["id"]))["items"][0]["bagPhoto"]
        assert (again["id"], again["batchNo"]) == (shown["id"], "B-1042")
        for link in LINKS:
            assert (await c.get(again[link])).status_code == 200
        listed = (await c.get(f"{API}/orders", headers=who)).json()
        assert listed[0]["items"][0]["bagPhoto"]["id"] == shown["id"]
    assert (await order(c, farmer))["items"][0]["bagPhoto"]["id"] == newer["id"]


async def test_still_opens_after_60_days_and_after_admin_hides_it(ctx, farmer, shown, monkeypatch):
    c = ctx["client"]
    made = await order(c, farmer)
    old_link = made["items"][0]["bagPhoto"]["frontUrl"]
    await set_state(ctx, shown["id"], "hidden")
    assert (await c.get(old_link.split("?")[0])).status_code == 404  # the public link is closed
    real = time.time
    monkeypatch.setattr(time, "time", lambda: real() + 60 * 24 * 3600)
    # Only the photo links move on: the farmer signs in again after so long.
    who = await login(c, "9000000020", "farmer")
    fresh = (await read(c, who, made["id"]))["items"][0]["bagPhoto"]["frontUrl"]
    r = await c.get(fresh)
    assert r.status_code == 200 and r.headers["cache-control"].startswith("private")
    assert (await c.get(old_link)).status_code == 404


async def test_the_link_stays_the_same_while_an_app_polls(monkeypatch):
    noon = 1_800_000_000 // 86400 * 86400 + 43200
    monkeypatch.setattr(time, "time", lambda: noon)
    first = security.sign_day_link("b1", "bag")
    monkeypatch.setattr(time, "time", lambda: noon + 3600)
    assert security.sign_day_link("b1", "bag") == first
    monkeypatch.setattr(time, "time", lambda: noon + 7 * 86400)
    assert security.verify_file_token("b1", first, purpose="bag")
    assert security.sign_day_link("b1", "bag") != first
    assert not security.verify_file_token("b2", first, purpose="bag")
    assert not security.verify_file_token("b1", first, purpose="file")


async def test_nobody_else_gets_the_photo_through_the_order(ctx, farmer, shown):
    c = ctx["client"]
    made = await order(c, farmer)
    await set_state(ctx, shown["id"], "hidden")
    stranger = await login(c, "9000000777", "farmer")
    assert (await c.get(f"{API}/orders/{made['id']}", headers=stranger)).status_code in (403, 404)
    base = made["items"][0]["bagPhoto"]["frontUrl"].split("?")[0]
    for token in ("", "x", "9999999999.abc"):
        assert (await c.get(f"{base}?token={token}")).status_code == 404


async def test_orders_without_a_photo_open_as_before(ctx, farmer, shop):
    c = ctx["client"]
    made = await order(c, farmer)
    assert made["items"][0]["bagPhoto"] is None
    # A photo taken later is not presented as what the farmer was shown.
    await save(c, shop, (await upload(c, shop, photo(1)))[0])
    assert (await read(c, farmer, made["id"]))["items"][0]["bagPhoto"] is None


async def test_held_photo_never_reaches_an_order(ctx, farmer, shown):
    await set_state(ctx, shown["id"], "held")
    assert (await order(ctx["client"], farmer))["items"][0]["bagPhoto"] is None


async def test_drivers_do_not_get_it_yet(ctx, farmer, shown):
    from app.serializers import order_out
    made = await order(ctx["client"], farmer)
    async with ctx["maker"]() as s:
        o = await s.get(m.Order, made["id"]); b = await s.get(m.BagPhoto, shown["id"])
        for viewer in ("driver", "driver_offer", None):
            assert order_out(o, viewer=viewer, bags={b.id: (b, "bag")})["items"][0]["bagPhoto"] is None


async def test_price_above_the_printed_one_cannot_be_ordered(ctx, farmer, shown):
    async with ctx["maker"]() as s:  # as if a price and a photo were saved at the same moment
        await s.execute(update(m.ShopStock).where(m.ShopStock.product_id == "p7").values(price_paise=180001))
        await s.execute(update(m.Product).where(m.Product.id == "p7").values(mrp_paise=None)); await s.commit()
    r = await ctx["client"].post(f"{API}/orders", headers=farmer, json={
        "shop_id": "s1", "fulfilment": "pickup", "items": [{"product_id": "p7", "qty": 1}]})
    assert r.status_code == 422 and "printed on the bag" in r.json()["detail"]


async def test_the_list_asks_once_for_all_photos(ctx, shop, farmer, shown):
    c = ctx["client"]
    for _ in range(4): await order(c, farmer)
    seen = []
    engine = ctx["maker"].kw["bind"].sync_engine
    def count(conn, cur, sql, *a):
        if "FROM bag_photos" in sql: seen.append(sql)
    event.listen(engine, "before_cursor_execute", count)
    try: rows = (await c.get(f"{API}/orders", headers=farmer)).json()
    finally: event.remove(engine, "before_cursor_execute", count)
    assert len(rows) >= 4 and len(seen) == 1


def test_migration_adds_the_column_to_an_old_database(tmp_path):
    backend = pathlib.Path(__file__).parents[1]
    db = tmp_path / "old.db"
    env = {**os.environ, "DATABASE_URL": f"sqlite+aiosqlite:///{db}"}
    run = lambda *a: subprocess.run([sys.executable, "-m", "alembic", *a], cwd=backend, env=env,
                                    check=True, capture_output=True, text=True)
    con = sqlite3.connect(db)
    cols = lambda: {r[1] for r in con.execute("PRAGMA table_info(order_items)")}
    keys = lambda: {(r[3], r[2]) for r in con.execute("PRAGMA foreign_key_list(order_items)")}
    # 0001 builds from today's models; stepping back below 0028 gives an old table.
    run("upgrade", "head"); assert "bag_photo_id" in cols()
    run("downgrade", "0026"); assert "bag_photo_id" not in cols()
    with Session(create_engine(f"sqlite:///{db}")) as s:  # a real order, so the keys hold
        s.add_all([m.User(id="f", role="farmer"), m.Product(id="p1", name="DAP")]); s.flush()
        s.add(m.Shop(id="s", name="S")); s.flush()
        s.add(m.Order(id="o1", farmer_id="f", shop_id="s", fulfilment="pickup", state="requested",
                      item_total_paise=100, pickup_code="1", delivery_otp="2")); s.commit()
    con.execute("INSERT INTO order_items (id, order_id, product_id, product_name, qty, price_paise, weight_kg) "
                "VALUES ('i1', 'o1', 'p1', 'DAP', 1, 100, 50)"); con.commit()
    run("upgrade", "head")
    assert ("bag_photo_id", "bag_photos") in keys()
    assert con.execute("SELECT product_name, bag_photo_id FROM order_items").fetchall() == [("DAP", None)]
    con.close()
