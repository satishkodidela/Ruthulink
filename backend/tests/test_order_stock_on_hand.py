# #773 (slice of #726): the shop's requested-order payload carries stock
# on hand per line so the owner sees a shortfall before Accept. Read-only
# serializer fields, shop viewer only; unknown stays null, never invented.
import pytest
from sqlalchemy import select

from app.models import ShopStock

pytestmark = pytest.mark.asyncio


async def _order(client, farmer, qty=2, product="p7"):
    r = await client.post("/api/v1/orders", headers=farmer, json={
        "shop_id": "s1", "fulfilment": "pickup", "village_id": "v1",
        "items": [{"product_id": product, "qty": qty}]})
    assert r.status_code == 201, r.text
    return r.json()


async def _set_stock(ctx, qty, out=False, product="p7"):
    async with ctx["maker"]() as s:
        st = (await s.execute(select(ShopStock).where(
            ShopStock.shop_id == "s1",
            ShopStock.product_id == product))).scalars().first()
        st.qty = qty
        st.out_of_stock = out
        await s.commit()


async def test_shop_sees_stock_on_hand_per_line(ctx, farmer, shop):
    o = await _order(ctx["client"], farmer, qty=2)
    # A walk-in sale after ordering leaves 1 on hand: shortfall visible.
    await _set_stock(ctx, 1)
    r = await ctx["client"].get("/api/v1/orders", headers=shop)
    assert r.status_code == 200, r.text
    mine = next(x for x in r.json() if x["id"] == o["id"])
    item = mine["items"][0]
    assert item["qty"] == 2
    assert item["stock_qty"] == 1 and item["stockQty"] == 1
    assert item["stock_out_of_stock"] is False
    # Detail view carries it too.
    r = await ctx["client"].get(f"/api/v1/orders/{o['id']}", headers=shop)
    assert r.json()["items"][0]["stock_qty"] == 1


async def test_marked_out_of_stock_is_flagged(ctx, farmer, shop):
    o = await _order(ctx["client"], farmer, qty=1)
    await _set_stock(ctx, 9, out=True)
    r = await ctx["client"].get(f"/api/v1/orders/{o['id']}", headers=shop)
    item = r.json()["items"][0]
    assert item["stock_qty"] == 9
    assert item["stock_out_of_stock"] is True


async def test_farmer_and_admin_payloads_have_null_stock(ctx, farmer, admin):
    await _set_stock(ctx, 5)
    o = await _order(ctx["client"], farmer, qty=1)
    # The create response (farmer viewer) must not leak shop stock.
    assert o["items"][0]["stock_qty"] is None
    for headers in (farmer, admin):
        r = await ctx["client"].get(f"/api/v1/orders/{o['id']}", headers=headers)
        assert r.status_code == 200, r.text
        item = r.json()["items"][0]
        assert item["stock_qty"] is None and item["stock_out_of_stock"] is None


async def test_missing_stock_row_is_null_not_invented(ctx, farmer, shop):
    o = await _order(ctx["client"], farmer, qty=1)
    async with ctx["maker"]() as s:
        st = (await s.execute(select(ShopStock).where(
            ShopStock.shop_id == "s1",
            ShopStock.product_id == "p7"))).scalars().first()
        await s.delete(st)
        await s.commit()
    r = await ctx["client"].get(f"/api/v1/orders/{o['id']}", headers=shop)
    item = r.json()["items"][0]
    assert item["stock_qty"] is None and item["stock_out_of_stock"] is None
