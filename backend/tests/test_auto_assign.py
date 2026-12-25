"""Auto-assign trips (#49): one driver at a time, then everyone.

Seed: shop s1 is in v1. d1 (home v1, 0 km) and d2 (home v2, ~6 km) are
online; d3 is offline. So with auto-assign on, d1 is offered first.
"""
from datetime import datetime, timedelta, timezone
import pytest
from sqlalchemy import select
from app.config import settings
from app.events import relay_once
from app.models import Driver, Notification, Order
from app.worker import run_timeouts
from tests.conftest import login

pytestmark = pytest.mark.asyncio
API = "/api/v1"


@pytest.fixture
def auto_on(monkeypatch):
    monkeypatch.setattr(settings, "auto_assign_enabled", True)
    monkeypatch.setattr(settings, "auto_assign_window_seconds", 60)
    monkeypatch.setattr(settings, "auto_assign_max_drivers", 3)


async def new_trip(c, farmer, shop):
    r = await c.post(f"{API}/orders", headers=farmer, json={
        "shop_id": "s1", "fulfilment": "delivery", "village_id": "v2",
        "items": [{"product_id": "p7", "qty": 2}]})
    assert r.status_code == 201, r.text
    o = r.json()
    r = await c.post(f"{API}/orders/{o['id']}/accept", headers=shop)
    assert r.json()["state"] == "awaiting_driver", r.text
    return o["id"]


async def alerted(ctx, order_id):
    async with ctx["maker"]() as s:
        rows = (await s.execute(select(Notification).where(
            Notification.order_id == order_id, Notification.title == "New trip")
            .order_by(Notification.created_at))).scalars().all()
        return [n.user_id for n in rows]


async def order(ctx, order_id):
    async with ctx["maker"]() as s:
        return await s.get(Order, order_id)


async def offer_ids(c, headers):
    r = await c.get(f"{API}/driver/offers", headers=headers)
    assert r.status_code == 200, r.text
    return {o["id"]: o for o in r.json()}


async def test_off_by_default_alerts_everyone(ctx, farmer, shop):
    assert settings.auto_assign_enabled is False
    oid = await new_trip(ctx["client"], farmer, shop)
    await relay_once(ctx["maker"])
    assert sorted(await alerted(ctx, oid)) == ["u-d1", "u-d2"]
    o = await order(ctx, oid)
    assert o.offer_driver_id is None and o.offer_expires_at is None


async def test_nearest_driver_offered_first_and_only_they_see_it(ctx, farmer, shop, driver, auto_on):
    c = ctx["client"]
    oid = await new_trip(c, farmer, shop)
    await relay_once(ctx["maker"])
    assert await alerted(ctx, oid) == ["u-d1"]
    o = await order(ctx, oid)
    assert o.offer_driver_id == "d1" and o.offer_count == 1
    mine = await offer_ids(c, driver)
    assert oid in mine and mine[oid]["offer_for_you_until"]
    d2 = await login(c, "9000000012", "driver")
    assert oid not in await offer_ids(c, d2)
    r = await c.get(f"{API}/orders/{oid}", headers=d2)
    assert r.status_code == 403
    r = await c.post(f"{API}/orders/{oid}/driver-accept", headers=d2)
    assert r.status_code == 409 and "another driver" in r.text
    # The offered driver can take it; the farmer then pays as before.
    r = await c.post(f"{API}/orders/{oid}/driver-accept", headers=driver)
    assert r.status_code == 200 and r.json()["state"] == "awaiting_payment", r.text
    o = await order(ctx, oid)
    assert o.driver_id == "d1" and o.offer_driver_id is None


async def test_rating_breaks_distance_tie(ctx, farmer, shop, auto_on):
    # Put d2 in v1 too, with a better rating than d1.
    async with ctx["maker"]() as s:
        (await s.get(Driver, "d2")).village_id = "v1"
        (await s.get(Driver, "d2")).rating = 4.8
        (await s.get(Driver, "d1")).rating = 4.1
        await s.commit()
    oid = await new_trip(ctx["client"], farmer, shop)
    await relay_once(ctx["maker"])
    assert await alerted(ctx, oid) == ["u-d2"]


async def test_pass_moves_to_next_then_everyone(ctx, farmer, shop, driver, auto_on):
    c = ctx["client"]
    oid = await new_trip(c, farmer, shop)
    await relay_once(ctx["maker"])
    d2 = await login(c, "9000000012", "driver")
    # Only the offered driver can pass.
    r = await c.post(f"{API}/orders/{oid}/driver-pass", headers=d2)
    assert r.status_code == 409
    r = await c.post(f"{API}/orders/{oid}/driver-pass", headers=driver)
    assert r.status_code == 200, r.text
    assert (await order(ctx, oid)).offer_driver_id == "d2"
    assert oid in await offer_ids(c, d2) and oid not in await offer_ids(c, driver)
    # d2 passes too: nobody left untried, so everyone eligible is alerted
    # and anyone may accept, including d1 who passed.
    r = await c.post(f"{API}/orders/{oid}/driver-pass", headers=d2)
    assert r.status_code == 200, r.text
    o = await order(ctx, oid)
    assert o.offer_driver_id is None and o.offer_count == 2
    sent = await alerted(ctx, oid)
    assert sent[:2] == ["u-d1", "u-d2"] and sorted(sent[2:]) == ["u-d1", "u-d2"]
    r = await c.post(f"{API}/orders/{oid}/driver-accept", headers=driver)
    assert r.status_code == 200, r.text


async def test_window_end_moves_offer_via_worker(ctx, farmer, shop, auto_on):
    c = ctx["client"]
    oid = await new_trip(c, farmer, shop)
    await relay_once(ctx["maker"])
    async with ctx["maker"]() as s:
        assert (await run_timeouts(s))["offer_moved"] == 0  # window still open
    later = datetime.now(timezone.utc) + timedelta(seconds=61)
    async with ctx["maker"]() as s:
        assert (await run_timeouts(s, now=later))["offer_moved"] == 1
    o = await order(ctx, oid)
    assert o.offer_driver_id == "d2" and o.offer_count == 2
    # A late accept from d1 after their window is refused while d2 holds it.
    r = await c.post(f"{API}/orders/{oid}/driver-accept", headers=await login(c, "9000000011", "driver"))
    assert r.status_code == 409


async def test_max_drivers_then_broadcast(ctx, farmer, shop, monkeypatch, auto_on):
    monkeypatch.setattr(settings, "auto_assign_max_drivers", 1)
    oid = await new_trip(ctx["client"], farmer, shop)
    await relay_once(ctx["maker"])
    later = datetime.now(timezone.utc) + timedelta(seconds=61)
    async with ctx["maker"]() as s:
        await run_timeouts(s, now=later)
    o = await order(ctx, oid)
    assert o.offer_driver_id is None
    assert sorted((await alerted(ctx, oid))[1:]) == ["u-d1", "u-d2"]


async def test_nobody_fits_falls_back_to_broadcast_path(ctx, farmer, shop, auto_on):
    async with ctx["maker"]() as s:
        for d in ("d1", "d2"):
            (await s.get(Driver, d)).is_online = False
        await s.commit()
    oid = await new_trip(ctx["client"], farmer, shop)
    await relay_once(ctx["maker"])
    o = await order(ctx, oid)
    assert o.offer_driver_id is None and await alerted(ctx, oid) == []


async def test_window_never_runs_past_driver_deadline(ctx, farmer, shop, auto_on):
    oid = await new_trip(ctx["client"], farmer, shop)
    deadline = datetime.now(timezone.utc) + timedelta(seconds=30)
    async with ctx["maker"]() as s:
        o = await s.get(Order, oid)
        o.driver_deadline = deadline
        await s.commit()
    await relay_once(ctx["maker"])
    o = await order(ctx, oid)
    # Capped at the deadline instead of the 60 s window.
    assert o.offer_driver_id == "d1"
    held_until = o.offer_expires_at.replace(tzinfo=timezone.utc) if o.offer_expires_at.tzinfo is None else o.offer_expires_at
    assert abs((held_until - deadline).total_seconds()) < 1
    # After the deadline the timeout owns it: nobody is held or alerted.
    later = deadline + timedelta(seconds=31)
    async with ctx["maker"]() as s:
        counts = await run_timeouts(s, now=later)
    assert counts["offer_moved"] == 0 and counts["driver_timeout"] == 1
    assert await alerted(ctx, oid) == ["u-d1"]


async def test_pass_after_deadline_releases_hold_without_alerts(ctx, farmer, shop, driver, auto_on):
    from app.auto_assign import offer_next
    from app.models import Shop
    oid = await new_trip(ctx["client"], farmer, shop)
    await relay_once(ctx["maker"])
    async with ctx["maker"]() as s:
        o = await s.get(Order, oid)
        o.driver_deadline = datetime.now(timezone.utc) - timedelta(seconds=1)
        await s.commit()
        assert await offer_next(s, o, await s.get(Shop, o.shop_id)) == "closed"
        await s.commit()
    o = await order(ctx, oid)
    assert o.offer_driver_id is None and await alerted(ctx, oid) == ["u-d1"]


async def test_release_starts_fresh_round_without_releasing_driver(ctx, farmer, shop, driver, auto_on):
    c = ctx["client"]
    oid = await new_trip(c, farmer, shop)
    await relay_once(ctx["maker"])
    r = await c.post(f"{API}/orders/{oid}/driver-accept", headers=driver)
    assert r.status_code == 200, r.text
    r = await c.post(f"{API}/orders/{oid}/driver-release", headers=driver, json={"reason": "breakdown"})
    assert r.status_code == 200, r.text
    await relay_once(ctx["maker"])
    o = await order(ctx, oid)
    assert o.offer_driver_id == "d2" and o.offer_count == 1
    before = len(await alerted(ctx, oid))
    # When d2's window ends nobody is left, so it goes to everyone except d1.
    later = datetime.now(timezone.utc) + timedelta(seconds=61)
    async with ctx["maker"]() as s:
        await run_timeouts(s, now=later)
    o = await order(ctx, oid)
    assert o.offer_driver_id is None
    assert (await alerted(ctx, oid))[before:] == ["u-d2"]


async def test_turning_off_mid_offer_broadcasts_at_window_end(ctx, farmer, shop, monkeypatch, auto_on):
    oid = await new_trip(ctx["client"], farmer, shop)
    await relay_once(ctx["maker"])
    monkeypatch.setattr(settings, "auto_assign_enabled", False)
    later = datetime.now(timezone.utc) + timedelta(seconds=61)
    async with ctx["maker"]() as s:
        await run_timeouts(s, now=later)
    o = await order(ctx, oid)
    assert o.offer_driver_id is None
    assert sorted((await alerted(ctx, oid))[1:]) == ["u-d1", "u-d2"]


def test_migration_0027_down_and_up(tmp_path):
    """0027 removes and restores the four offer columns (SQLite rebuilds the
    table, since a DB built from today's models has the driver FK)."""
    import os, pathlib, sqlite3, subprocess, sys
    backend = pathlib.Path(__file__).parents[1]
    db = tmp_path / "mig.db"
    env = {**os.environ, "DATABASE_URL": f"sqlite+aiosqlite:///{db}"}
    run = lambda *a: subprocess.run([sys.executable, "-m", "alembic", *a], cwd=backend, env=env,
                                    check=True, capture_output=True, text=True)
    want = {"offer_driver_id", "offer_expires_at", "offer_tried", "offer_count"}
    cols = lambda: {r[1] for r in sqlite3.connect(db).execute("PRAGMA table_info(orders)")} & want
    run("upgrade", "head"); assert cols() == want
    run("downgrade", "0026"); assert cols() == set()
    run("upgrade", "head"); assert cols() == want


async def test_fee_first_trip_skips_driver_without_upi(ctx, farmer, shop, auto_on):
    """Fee first: the farmer pays the driver by UPI before the trip, so the
    one-driver window goes to the nearest driver who has a UPI ID."""
    async with ctx["maker"]() as s:
        (await s.get(Driver, "d1")).upi_id = None
        (await s.get(Driver, "d2")).upi_id = "imran@okbank"
        await s.commit()
    c = ctx["client"]
    r = await c.post(f"{API}/orders", headers=farmer, json={
        "shop_id": "s1", "fulfilment": "delivery", "village_id": "v1", "address": "x",
        "pay_plan": "fee_first", "items": [{"product_id": "p7", "qty": 2}]})
    assert r.status_code == 201, r.text
    oid = r.json()["id"]
    assert (await c.post(f"{API}/orders/{oid}/accept", headers=shop)).status_code == 200
    await relay_once(ctx["maker"])
    o = await order(ctx, oid)
    assert o.offer_driver_id == "d2" and await alerted(ctx, oid) == ["u-d2"]
    # A plain (pay-the-shop) trip still goes to the nearest driver, UPI or not.
    plain = await new_trip(c, farmer, shop)
    await relay_once(ctx["maker"])
    assert (await order(ctx, plain)).offer_driver_id == "d1"
