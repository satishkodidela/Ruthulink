"""Shops and drivers read plain words, not "Order awaiting_payment"."""
import re

import pytest
from sqlalchemy import select

from app import trade_alerts
from app.events import relay_once
from app.models import Notification, User
from tests.test_stuck_payments import Shopfloor

API = "/api/v1"


def title(key, lang="en"): return trade_alerts.TEXT[key][lang][0]


async def told(ctx, role):
    """(title, body) every user of this role has been sent, oldest first."""
    await relay_once(ctx["maker"])
    async with ctx["maker"]() as s:
        rows = (await s.execute(select(Notification).join(User, User.id == Notification.user_id)
                                .where(User.role == role).order_by(Notification.created_at))).scalars().all()
    return [(n.title, n.body) for n in rows]


async def titles(ctx, role): return [t for t, _ in await told(ctx, role)]


def test_every_alert_has_both_languages_and_the_same_blanks():
    for key, text in trade_alerts.TEXT.items():
        assert set(text) == {"en", "te"}, key
        blanks = [sorted(re.findall(r"\{(\w+)\}", " ".join(text[lang]))) for lang in ("en", "te")]
        assert blanks[0] == blanks[1], key
        assert re.search(r"[\u0c00-\u0c7f]", " ".join(text["te"])), key
        for lang in ("en", "te"):
            t, b = trade_alerts.render(key, lang, {"shop": "Sri Sai", "amount": "900", "time": "5:40 PM"})
            assert t and b and "{" not in t + b and "_" not in t + b, key
            assert len(t) <= 60 and len(b) <= 160, key


@pytest.fixture
def floor(ctx, farmer, shop): return Shopfloor(ctx, farmer, shop)


async def test_pickup_order_tells_the_shop_only_what_others_did(ctx, floor):
    await floor.upto("requested")
    first = (await told(ctx, "shop"))[-1]
    amount = trade_alerts.rupees((await floor.seen())["item_total_paise"])
    assert first[0] == "New order" and amount in first[1] and re.search(r"by \d+:\d\d [AP]M", first[1])
    await floor.s("accept"); await floor.f("pay", method="cash")
    await floor.s("confirm-payment"); await floor.s("ready")
    got = await told(ctx, "shop")
    assert [t for t, _ in got] == ["New order", title("shop_pays_cash")]
    assert amount in got[-1][1]


async def test_upi_problem_and_cancel(ctx, floor):
    await floor.upto("paid"); await floor.f("dispute", reason="x")
    assert (await titles(ctx, "shop"))[-2:] == [title("shop_paid_upi"), title("shop_problem")]
    await floor.upto("requested"); await floor.f("cancel")
    assert (await titles(ctx, "shop"))[-1] == title("shop_cancelled")


async def test_the_shop_reads_telugu_once_its_app_says_so(ctx, floor, shop):
    r = await ctx["client"].post(f"{API}/me/push-token", headers=shop, json={"lang": "te"})
    assert r.status_code == 200
    await floor.upto("requested")
    assert (await titles(ctx, "shop"))[-1] == title("shop_new_pickup", "te")


async def delivery(ctx, farmer, shop, driver):
    c = ctx["client"]; f = Shopfloor(ctx, farmer, shop)
    o = (await c.post(f"{API}/orders", headers=farmer, json={
        "shop_id": "s1", "fulfilment": "delivery", "village_id": "v1", "address": "x",
        "items": [{"product_id": "p7", "qty": 1}]})).json()
    f.id = o["id"]
    async def d(path, **body):
        r = await c.post(f"{API}/orders/{o['id']}/{path}", headers=driver, json=body or None)
        assert r.status_code == 200, (path, r.text)
    await f.s("accept")
    await c.patch(f"{API}/drivers/me", headers=driver, json={"is_online": True})
    return f, o, d


async def test_delivery_steps_for_shop_and_driver(ctx, farmer, shop, driver):
    f, o, d = await delivery(ctx, farmer, shop, driver)
    await d("driver-accept"); await d("driver-release", reason="tyre"); await d("driver-accept")
    await f.f("pay", method="upi"); await f.s("confirm-payment"); await f.s("ready")
    seen = await f.seen()
    await f.s("collect", code=seen["pickup_code"]); await d("deliver", otp=o["delivery_otp"])
    shop_rows, driver_rows = await told(ctx, "shop"), await told(ctx, "driver")
    assert [t for t, _ in shop_rows] == [title(k) for k in (
        "shop_new_delivery", "shop_driver_found", "shop_driver_left", "shop_driver_found",
        "shop_paid_upi", "shop_delivered")]
    mine = [t for t, _ in driver_rows]
    assert title("driver_paid") in mine and title("driver_ready") in mine
    text = " ".join(t + " " + b for t, b in shop_rows + driver_rows)
    assert not re.search(r"Order [a-z_]+$|awaiting_|out_for_", text)
    for secret in (seen["pickup_code"], o["delivery_otp"], seen["farmer_phone"]):
        assert not secret or secret not in text


async def test_farmer_switches_to_pickup(ctx, farmer, shop, driver):
    f, _, _ = await delivery(ctx, farmer, shop, driver)
    await f.f("switch-to-pickup")
    assert (await titles(ctx, "shop"))[-1] == title("shop_now_pickup")


async def test_shop_cancel_and_problem_reach_the_driver(ctx, farmer, shop, driver, admin):
    f, _, d = await delivery(ctx, farmer, shop, driver)
    await d("driver-accept"); await f.f("pay", method="upi"); await f.s("confirm-payment")
    await f.f("dispute", reason="x")
    assert (await titles(ctx, "driver"))[-1] == title("driver_problem")
    from tests.test_stuck_payments import resolve
    await resolve(f, admin, outcome="continue")
    assert (await titles(ctx, "driver"))[-1] == title("driver_problem_answered")
    await f.s("shop-cancel", reason="damaged")
    assert (await titles(ctx, "driver"))[-1] == title("driver_cancelled")
