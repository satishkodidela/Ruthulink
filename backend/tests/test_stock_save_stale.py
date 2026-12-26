"""A stock save must not put reserved bags back on sale (#838)."""
import pytest
from sqlalchemy import delete

from app.models import ShopStock

pytestmark = pytest.mark.asyncio
API = "/api/v1"
PUT = f"{API}/shops/me/stock/p7"


async def save(c, shop, qty, price=80000, **extra):
    return await c.put(PUT, headers=shop, json={"qty": qty, "price_paise": price, **extra})


async def on_hand(c, shop):
    rows = (await c.get(f"{API}/shops/me/stock", headers=shop)).json()
    return next(r for r in rows if r["product_id"] == "p7")


async def order(c, farmer, shop, qty):
    o = (await c.post(f"{API}/orders", headers=farmer, json={
        "shop_id": "s1", "fulfilment": "pickup", "items": [{"product_id": "p7", "qty": qty}]}))
    if o.status_code != 201: return o
    return await c.post(f"{API}/orders/{o.json()['id']}/accept", headers=shop)


async def test_price_save_from_an_old_screen_keeps_reserved_bags(ctx, farmer, shop):
    c = ctx["client"]
    await save(c, shop, 10)
    assert (await order(c, farmer, shop, 8)).status_code == 200
    r = await save(c, shop, 10, price=79000, expected_qty=10)
    assert r.status_code == 200, r.text
    assert (r.json()["qty"], r.json()["price_paise"]) == (2, 79000)
    assert (await order(c, farmer, shop, 8)).status_code == 422  # only 2 are left


async def test_new_number_from_an_old_screen_is_refused(ctx, farmer, shop):
    c = ctx["client"]
    await save(c, shop, 10)
    await order(c, farmer, shop, 8)
    r = await save(c, shop, 12, price=79000, expected_qty=10)
    assert r.status_code == 409 and "Stock changed" in r.json()["detail"]
    row = await on_hand(c, shop)
    assert (row["qty"], row["price_paise"]) == (2, 80000)  # nothing half-saved
    assert (await save(c, shop, 4, expected_qty=2)).json()["qty"] == 4


async def test_same_save_again_after_a_lost_reply(ctx, shop):
    c = ctx["client"]
    await save(c, shop, 10)
    for _ in range(2):
        assert (await save(c, shop, 12, expected_qty=10)).status_code == 200
    assert (await on_hand(c, shop))["qty"] == 12


async def test_older_app_and_new_listing_still_save(ctx, shop):
    c = ctx["client"]
    assert (await save(c, shop, 5)).json()["qty"] == 5
    async with ctx["maker"]() as s:
        await s.execute(delete(ShopStock).where(ShopStock.shop_id == "s1", ShopStock.product_id == "p12"))
        await s.commit()
    r = await c.put(f"{API}/shops/me/stock/p12", headers=shop,
                    json={"qty": 3, "price_paise": 150000, "expected_qty": 0})
    assert r.status_code == 200 and r.json()["qty"] == 3
