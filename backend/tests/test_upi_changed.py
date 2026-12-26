"""A changed UPI ID leaves a trace and is announced (#840)."""
import pytest
from sqlalchemy import select, update

from app.events import relay_once
from app.models import AuditLog, Driver, Notification, Shop, User

pytestmark = pytest.mark.asyncio
API = "/api/v1"


async def seen(ctx, action):
    """(audit details, {role: [(title, body)]}) after the alerts went out."""
    await relay_once(ctx["maker"])
    async with ctx["maker"]() as s:
        details = list((await s.execute(select(AuditLog.detail).where(AuditLog.action == action))).scalars())
        told = {}
        for n, role in (await s.execute(select(Notification, User.role).join(
                User, User.id == Notification.user_id).where(Notification.order_id == None))).all():  # noqa: E711
            told.setdefault(role, []).append((n.title, n.body))
        return details, told


async def test_shop_change_is_logged_and_announced(ctx, shop, admin):
    c = ctx["client"]
    async with ctx["maker"]() as s: old = (await s.get(Shop, "s1")).upi_id
    r = await c.patch(f"{API}/shops/me", headers=shop, json={"upi_id": "newshop@okbank"})
    assert r.status_code == 200
    details, told = await seen(ctx, "shop.upi_changed")
    assert details == [f"{old} -> newshop@okbank"]
    assert [t for t, _ in told["shop"]] == ["Your UPI ID was changed"]
    assert [t for t, _ in told["admin"]] == ["UPI ID changed"]
    # The ID itself never travels in a push or an event.
    assert not any("@" in body for rows in told.values() for _, body in rows)


async def test_same_id_or_other_fields_are_quiet(ctx, shop, admin):
    c = ctx["client"]
    async with ctx["maker"]() as s: old = (await s.get(Shop, "s1")).upi_id
    for body in ({"upi_id": f" {old} "}, {"is_open": True}):
        assert (await c.patch(f"{API}/shops/me", headers=shop, json=body)).status_code == 200
    assert await seen(ctx, "shop.upi_changed") == ([], {})


async def test_driver_first_id_is_logged_a_later_one_announced(ctx, driver, admin):
    c = ctx["client"]
    async with ctx["maker"]() as s:
        await s.execute(update(Driver).where(Driver.id == "d1").values(upi_id=None))
        await s.execute(update(User).where(User.phone == "9000000011").values(lang="te")); await s.commit()
    await c.patch(f"{API}/drivers/me", headers=driver, json={"upi_id": "raju@okbank"})
    assert await seen(ctx, "driver.upi_changed") == (["none -> raju@okbank"], {})
    await c.patch(f"{API}/drivers/me", headers=driver, json={"upi_id": "other@okbank"})
    details, told = await seen(ctx, "driver.upi_changed")
    assert sorted(details)[1] == "raju@okbank -> other@okbank"
    assert [t for t, _ in told["driver"]] == ["మీ UPI ID మార్చబడింది"] and len(told["admin"]) == 1
