"""An admin can record a renewed licence (#839)."""
from datetime import date, timedelta

import pytest
from sqlalchemy import select, update

from app.events import relay_once
from app.models import AuditLog, Driver, Notification, Shop, User
from app.services import ist_today

pytestmark = pytest.mark.asyncio
API = "/api/v1"
PAST = date(2024, 1, 1)


def later(): return (ist_today() + timedelta(days=700)).isoformat()


async def expire(ctx, model, row_id, field, **more):
    async with ctx["maker"]() as s:
        await s.execute(update(model).where(model.id == row_id).values(**{field: PAST}, **more)); await s.commit()


async def alerts(ctx, user_id):
    await relay_once(ctx["maker"])
    async with ctx["maker"]() as s:
        return [n.title for n in (await s.execute(select(Notification).where(
            Notification.user_id == user_id))).scalars()]


async def test_shop_takes_orders_again(ctx, farmer, admin):
    c = ctx["client"]
    await expire(ctx, Shop, "s1", "authorisation_expiry")
    order = {"shop_id": "s1", "fulfilment": "pickup", "items": [{"product_id": "p7", "qty": 1}]}
    assert (await c.post(f"{API}/orders", headers=farmer, json=order)).status_code == 404
    r = await c.post(f"{API}/admin/shops/s1/licence", headers=admin, json={"number": " FL/NEW/77 ", "expiry": later()})
    assert r.status_code == 200, r.text
    assert (r.json()["authorisation_no"], r.json()["authorisation_expiry"]) == ("FL/NEW/77", later())
    assert (await c.post(f"{API}/orders", headers=farmer, json=order)).status_code == 201
    async with ctx["maker"]() as s:
        log = (await s.execute(select(AuditLog).where(AuditLog.action == "admin.shop_licence"))).scalars().one()
        assert "2024-01-01" in log.detail and "FL/NEW/77" in log.detail and log.actor_role == "admin"
        owner = (await s.get(Shop, "s1")).owner_id
        await s.execute(update(User).where(User.id == owner).values(lang="te")); await s.commit()
    assert "మీ లైసెన్స్ నవీకరించాం" in await alerts(ctx, owner)


async def test_driver_gets_trips_again(ctx, driver, admin):
    c = ctx["client"]
    await expire(ctx, Driver, "d1", "licence_expiry")
    assert (await c.get(f"{API}/driver/offers", headers=driver)).status_code == 403
    r = await c.post(f"{API}/admin/drivers/d1/licence", headers=admin, json={"number": "ts09 2020 1234", "expiry": later()})
    assert r.status_code == 200 and r.json()["licence_number"] == "TS0920201234"
    assert (await c.get(f"{API}/driver/offers", headers=driver)).status_code == 200
    async with ctx["maker"]() as s: uid = (await s.get(Driver, "d1")).user_id
    assert "Your driving licence is updated" in await alerts(ctx, uid)


async def test_refusals(ctx, shop, driver, admin):
    c = ctx["client"]
    ok = {"number": "FL/NEW/77", "expiry": later()}
    for who in (shop, driver):
        assert (await c.post(f"{API}/admin/shops/s1/licence", headers=who, json=ok)).status_code == 403
        assert (await c.post(f"{API}/admin/drivers/d1/licence", headers=who, json=ok)).status_code == 403
    for kind, row in (("shops", "s1"), ("drivers", "d1")):
        url = f"{API}/admin/{kind}/{row}/licence"
        yesterday = (ist_today() - timedelta(days=1)).isoformat()
        for bad in ({**ok, "expiry": yesterday}, {**ok, "expiry": "31-03-2028"}, {**ok, "number": "   "}):
            assert (await c.post(url, headers=admin, json=bad)).status_code == 422, bad
        assert (await c.post(f"{API}/admin/{kind}/nope/licence", headers=admin, json=ok)).status_code == 404
    # s2 has no owner, so there is nobody whose licence it could be.
    assert (await c.post(f"{API}/admin/shops/s2/licence", headers=admin, json=ok)).status_code == 409


async def test_suspended_shop_stays_suspended(ctx, admin):
    c = ctx["client"]
    await expire(ctx, Shop, "s1", "authorisation_expiry", status="suspended")
    r = await c.post(f"{API}/admin/shops/s1/licence", headers=admin, json={"number": "FL/NEW/77", "expiry": later()})
    assert r.status_code == 200 and r.json()["status"] == "suspended"
