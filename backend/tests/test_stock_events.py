"""stock.updated.v1 back-in-stock alerts (#83).

Emitted only on unavailable -> available transitions in
PUT /shops/me/stock/{product_id}, and only when recent buyers of that
product at that shop exist. Delivered by the notifications consumer.
"""
import json
from sqlalchemy import select
from app.events import relay_once
from app.models import Notification, Order, OrderItem, OutboxEvent, User


async def farmer_id(ctx):
    async with ctx["maker"]() as s:
        u = (await s.execute(select(User).where(
            User.phone == "9000000020", User.role == "farmer"))).scalars().first()
        return u.id


async def past_order(ctx, fid, state="delivered", product_id="p7"):
    async with ctx["maker"]() as s:
        o = Order(farmer_id=fid, shop_id="s1", fulfilment="pickup", state=state)
        s.add(o)
        await s.flush()
        s.add(OrderItem(order_id=o.id, product_id=product_id, qty=1,
                        price_paise=88000))
        await s.commit()
        return o.id


async def put_stock(ctx, shop, qty, out=False, product_id="p7"):
    r = await ctx["client"].put(f"/api/v1/shops/me/stock/{product_id}",
                                headers=shop,
                                json={"qty": qty, "price_paise": 88000,
                                      "out_of_stock": out})
    assert r.status_code == 200, r.text
    return r


async def stock_events(ctx):
    async with ctx["maker"]() as s:
        rows = (await s.execute(select(OutboxEvent).where(
            OutboxEvent.event_type == "stock.updated.v1"))).scalars().all()
        return rows


async def test_back_in_stock_alerts_recent_buyer(ctx, farmer, shop):
    fid = await farmer_id(ctx)
    await past_order(ctx, fid)
    await put_stock(ctx, shop, 0, out=True)       # becomes unavailable
    assert await stock_events(ctx) == []
    await put_stock(ctx, shop, 10)                # back in stock
    evs = await stock_events(ctx)
    assert len(evs) == 1
    assert evs[0].aggregate_type == "shop_stock"
    assert evs[0].aggregate_id == "s1:p7"
    payload = json.loads(evs[0].payload)
    assert payload["transition"] == "back_in_stock"
    assert payload["qty"] == 10
    assert [n["user_id"] for n in payload["notifications"]] == [fid]
    # Nothing delivered until the relay runs (never in the request path).
    counts = await relay_once(ctx["maker"])
    assert counts["done"] == 1
    async with ctx["maker"]() as s:
        notes = (await s.execute(select(Notification).where(
            Notification.user_id == fid))).scalars().all()
    assert len(notes) == 1 and notes[0].title == "Back in stock"
    assert "Neem Cake" in notes[0].body


async def test_no_event_when_already_available(ctx, farmer, shop):
    fid = await farmer_id(ctx)
    await past_order(ctx, fid)
    await put_stock(ctx, shop, 10)
    await put_stock(ctx, shop, 12)                # available -> available
    await put_stock(ctx, shop, 3)                 # still available
    assert await stock_events(ctx) == []


async def test_no_event_without_recent_buyers(ctx, shop):
    await put_stock(ctx, shop, 0, out=True)
    await put_stock(ctx, shop, 10)                # transition, no buyers
    assert await stock_events(ctx) == []


async def test_cancelled_order_buyer_not_alerted(ctx, farmer, shop):
    fid = await farmer_id(ctx)
    await past_order(ctx, fid, state="cancelled")
    await put_stock(ctx, shop, 0, out=True)
    await put_stock(ctx, shop, 10)
    assert await stock_events(ctx) == []
