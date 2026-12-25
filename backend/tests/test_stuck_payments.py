"""Every accepted or paid order can reach an end, and money the shop owes is
on record for both sides (#710). RUTHU never holds or moves money."""
import asyncio
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import select

from app.models import Dispute, Order, OutboxEvent, ShopStock
from app.worker import run_timeouts
from tests.conftest import login

API = "/api/v1"


async def stock(ctx, product="p7"):
    async with ctx["maker"]() as s:
        return (await s.execute(select(ShopStock.qty).where(
            ShopStock.shop_id == "s1", ShopStock.product_id == product))).scalar()


async def edit(ctx, oid, **values):
    async with ctx["maker"]() as s:
        o = await s.get(Order, oid)
        for k, v in values.items(): setattr(o, k, v)
        await s.commit()


async def timeouts(ctx, **delta):
    async with ctx["maker"]() as s:
        return await run_timeouts(s, datetime.now(timezone.utc) + timedelta(**delta))


class Shopfloor:
    """Farmer and shop walking one pickup order through its steps."""
    def __init__(self, ctx, farmer, shop):
        self.ctx, self.c, self.farmer, self.shop = ctx, ctx["client"], farmer, shop

    async def f(self, path, **body): return await self.c.post(f"{API}/orders/{self.id}/{path}", headers=self.farmer, json=body or None)
    async def s(self, path, **body): return await self.c.post(f"{API}/orders/{self.id}/{path}", headers=self.shop, json=body or None)
    async def seen(self, who="farmer"):
        return (await self.c.get(f"{API}/orders/{self.id}", headers=getattr(self, who))).json()

    async def upto(self, state):
        r = await self.c.post(f"{API}/orders", headers=self.farmer, json={
            "shop_id": "s1", "fulfilment": "pickup", "items": [{"product_id": "p7", "qty": 2}]})
        self.id = r.json()["id"]
        for name, step in (("requested", None), ("accepted", lambda: self.s("accept")),
                           ("declared", lambda: self.f("pay", method="upi")),
                           ("paid", lambda: self.s("confirm-payment")), ("ready", lambda: self.s("ready"))):
            if step:
                r = await step()
                assert r.status_code == 200, (name, r.text)
            if name == state: return self
        raise AssertionError(state)


@pytest.fixture
def floor(ctx, farmer, shop): return Shopfloor(ctx, farmer, shop)


# ---- "I have paid" without paying ----

async def test_money_not_come_gives_a_fresh_window_then_expires_and_frees_stock(ctx, floor):
    before = await stock(ctx)
    await floor.upto("declared")
    assert await stock(ctx) == before - 2
    r = await floor.s("payment-not-received")
    assert r.status_code == 200, r.text
    seen = await floor.seen()
    assert seen["state"] == "awaiting_payment" and not seen["payment_declared"] and seen["payment_refused"]
    assert (await timeouts(ctx, minutes=50))["payment_expired"] == 0
    assert (await timeouts(ctx, minutes=61))["payment_expired"] == 1
    assert (await floor.seen())["state"] == "expired"
    assert await stock(ctx) == before


async def test_farmer_can_pay_after_money_not_come(ctx, floor):
    await floor.upto("declared")
    await floor.s("payment-not-received")
    assert (await floor.f("pay", method="upi")).status_code == 200
    r = await floor.s("confirm-payment")
    assert r.json()["state"] == "paid" and r.json()["payment_refused"] is False


async def test_shop_can_find_the_money_after_all(ctx, floor):
    await floor.upto("declared")
    await floor.s("payment-not-received")
    assert (await floor.s("confirm-payment")).json()["state"] == "paid"


async def test_money_not_come_needs_a_declared_payment_and_the_right_shop(ctx, floor, driver):
    await floor.upto("accepted")
    assert (await floor.s("payment-not-received")).status_code == 409
    assert (await floor.s("confirm-payment")).status_code == 409
    r = await floor.c.post(f"{API}/orders/{floor.id}/payment-not-received", headers=floor.farmer)
    assert r.status_code == 403


async def test_farmer_takes_back_i_have_paid(ctx, floor):
    before = await stock(ctx)
    await floor.upto("declared")
    assert (await floor.f("cancel")).status_code == 409  # unchanged without the statement
    r = await floor.f("cancel", not_paid=True)
    assert r.status_code == 200 and r.json()["state"] == "cancelled"
    assert r.json()["refund_status"] is None and r.json()["cancelled_by"] == "farmer"
    assert await stock(ctx) == before
    # Having said no money was sent, there is nothing to complain about.
    assert (await floor.f("dispute", reason="paid")).status_code == 409


async def test_farmer_cannot_cancel_a_confirmed_payment(ctx, floor):
    await floor.upto("paid")
    assert (await floor.f("cancel", not_paid=True)).status_code == 409
    await edit(ctx, floor.id, state="awaiting_driver", previous_state="paid")
    assert (await floor.f("cancel", not_paid=True)).status_code == 409


async def test_farmer_who_really_paid_can_still_complain_after_it_expired(ctx, floor):
    await floor.upto("declared")
    await floor.s("payment-not-received")
    await timeouts(ctx, minutes=61)
    assert (await floor.f("dispute", reason="money left my bank")).status_code == 200


async def test_farmer_who_paid_as_time_ran_out_can_complain(ctx, floor):
    await floor.upto("accepted")
    await timeouts(ctx, minutes=61)
    assert (await floor.f("dispute", reason="paid at the last minute")).status_code == 200


async def test_an_order_that_never_reached_payment_cannot_be_disputed(ctx, floor):
    await floor.upto("requested")
    await timeouts(ctx, days=3)
    assert (await floor.seen())["state"] == "expired"
    assert (await floor.f("dispute", reason="x")).status_code == 409


async def test_unanswered_upi_payment_goes_to_an_admin_once(ctx, floor):
    await floor.upto("declared")
    assert (await timeouts(ctx, hours=24))["payment_unchecked"] == 0
    assert (await timeouts(ctx, hours=26))["payment_unchecked"] == 1
    assert (await timeouts(ctx, hours=27))["payment_unchecked"] == 0
    assert (await floor.seen())["state"] == "disputed"
    async with ctx["maker"]() as s:
        assert [d.reason for d in (await s.execute(select(Dispute))).scalars()] == ["payment_not_checked"]


async def test_cash_at_the_counter_is_not_sent_to_an_admin(ctx, floor):
    await floor.upto("accepted")
    await floor.f("pay", method="cash")
    assert (await timeouts(ctx, days=5))["payment_unchecked"] == 0
    assert (await floor.seen())["state"] == "awaiting_payment"


async def test_pay_after_the_order_was_cancelled_is_refused(ctx, floor):
    await floor.upto("accepted")
    await floor.s("shop-cancel", reason="shop_closed")
    assert (await floor.f("pay", method="upi")).status_code == 409
    assert (await floor.seen())["payment_declared"] is False


# ---- shop cancels ----

@pytest.mark.parametrize("state", ["paid", "ready"])
async def test_shop_cancels_a_paid_order_and_owes_the_money(ctx, floor, state):
    before = await stock(ctx)
    await floor.upto(state)
    r = await floor.s("shop-cancel", reason="farmer_asked")
    assert r.status_code == 200, r.text
    for who in ("farmer", "shop"):
        seen = await floor.seen(who)
        assert seen["state"] == "cancelled" and seen["refund_status"] == "due"
        assert seen["refund_paise"] == seen["item_total_paise"] > 0
        assert seen["cancel_reason"] == "farmer_asked" and seen["cancelled_by"] == "shop"
    assert await stock(ctx) == before


async def test_shop_cancels_before_payment_and_owes_nothing(ctx, floor):
    before = await stock(ctx)
    await floor.upto("accepted")
    r = await floor.s("shop-cancel", reason="shop_closed")
    assert r.json()["state"] == "cancelled" and r.json()["refund_status"] is None
    assert await stock(ctx) == before


async def test_shop_must_say_whether_a_declared_payment_came(ctx, floor):
    await floor.upto("declared")
    assert (await floor.s("shop-cancel", reason="damaged")).status_code == 422
    assert (await floor.seen())["state"] == "awaiting_payment"
    r = await floor.s("shop-cancel", reason="shop_closed", payment_received=True)
    assert r.json()["refund_status"] == "due"


async def test_shop_says_no_money_came_and_the_farmer_can_answer(ctx, floor):
    await floor.upto("declared")
    r = await floor.s("shop-cancel", reason="payment_not_received", payment_received=False)
    assert r.json()["state"] == "cancelled" and r.json()["refund_status"] is None
    assert (await floor.f("dispute", reason="I have the UPI slip")).status_code == 200


async def test_serializer_exposes_payment_confirmed(ctx, floor):
    # #763: the shop app must know the payment was already confirmed —
    # including awaiting_driver after paid (waiting for a new driver) — so
    # its cancel card shows the refund note instead of asking about money.
    await floor.upto("declared")
    seen = await floor.seen("shop")
    assert seen["payment_declared"] is True and seen["payment_confirmed"] is False
    assert seen["paymentConfirmed"] is False
    await floor.s("confirm-payment")
    await edit(ctx, floor.id, state="awaiting_driver", previous_state="paid")
    seen = await floor.seen("shop")
    assert seen["state"] == "awaiting_driver" and seen["payment_confirmed"] is True
    assert seen["paymentConfirmed"] is True
    # And cancelling then needs no payment_received answer: refund is due.
    r = await floor.s("shop-cancel", reason="shop_closed")
    assert r.status_code == 200, r.text
    assert r.json()["refund_status"] == "due"


async def test_shop_cannot_unsay_a_confirmed_payment(ctx, floor):
    await floor.upto("paid")
    assert (await floor.s("shop-cancel", reason="x", payment_received=False)).status_code == 409


@pytest.mark.parametrize("reason,back", [("out_of_stock", 0), ("damaged", 0), ("shop_closed", 2), ("price was wrong", 2)])
async def test_missing_or_damaged_bags_do_not_go_back_on_sale(ctx, floor, reason, back):
    before = await stock(ctx)
    await floor.upto("paid")
    await floor.s("shop-cancel", reason=reason)
    assert await stock(ctx) == before - 2 + back


async def test_shop_cancel_needs_a_reason_and_its_own_order(ctx, floor):
    await floor.upto("paid")
    assert (await floor.s("shop-cancel", reason="  ")).status_code == 422
    r = await floor.c.post(f"{API}/orders/{floor.id}/shop-cancel", headers=floor.farmer, json={"reason": "x"})
    assert r.status_code == 403


async def test_shop_cannot_cancel_once_the_bags_left(ctx, floor):
    await floor.upto("ready")
    for state in ("requested", "out_for_delivery", "delivered", "collected", "returning", "disputed", "cancelled"):
        await edit(ctx, floor.id, state=state)
        assert (await floor.s("shop-cancel", reason="x")).status_code == 409, state


async def test_two_cancels_at_once_return_the_stock_once(ctx, floor):
    before = await stock(ctx)
    await floor.upto("accepted")
    rs = await asyncio.gather(floor.s("shop-cancel", reason="shop_closed"), floor.f("cancel"),
                              floor.s("shop-cancel", reason="shop_closed"))
    assert sorted(r.status_code for r in rs) == [200, 409, 409]
    assert await stock(ctx) == before


async def test_driver_is_told_when_the_trip_is_called_off(ctx, farmer, shop, driver):
    c = ctx["client"]
    o = (await c.post(f"{API}/orders", headers=farmer, json={
        "shop_id": "s1", "fulfilment": "delivery", "village_id": "v1", "address": "x",
        "items": [{"product_id": "p7", "qty": 1}]})).json()
    await c.post(f"{API}/orders/{o['id']}/accept", headers=shop)
    await c.patch(f"{API}/drivers/me", headers=driver, json={"is_online": True})
    r = await c.post(f"{API}/orders/{o['id']}/driver-accept", headers=driver)
    assert r.status_code == 200, r.text
    r = await c.post(f"{API}/orders/{o['id']}/shop-cancel", headers=shop, json={"reason": "damaged"})
    assert r.status_code == 200, r.text
    me = (await c.get(f"{API}/me", headers=driver)).json()["id"]
    async with ctx["maker"]() as s:
        ev = (await s.execute(select(OutboxEvent).where(OutboxEvent.event_type == "order.cancelled.v1"))).scalars().one()
    assert me in ev.payload
    seen = (await c.get(f"{API}/orders/{o['id']}", headers=driver)).json()
    assert seen["state"] == "cancelled"
    assert "refund_status" not in seen and "cancel_reason" not in seen  # not the driver's business


# ---- refund record ----

async def test_refund_goes_from_due_to_received(ctx, floor):
    await floor.upto("paid")
    assert (await floor.s("refund-given", method="upi")).status_code == 409  # nothing owed yet
    await floor.s("shop-cancel", reason="damaged")
    assert (await floor.f("refund-received", received=False)).status_code == 409  # shop has not claimed it
    r = await floor.s("refund-given", method="upi")
    assert r.json()["refund_status"] == "given" and r.json()["refund_method"] == "upi"
    assert (await floor.s("refund-given", method="upi")).status_code == 409
    r = await floor.f("refund-received", received=True)
    assert r.json()["refund_status"] == "received"
    assert (await floor.f("refund-received", received=False)).status_code == 409


async def test_farmer_says_the_refund_has_not_come(ctx, floor, admin):
    await floor.upto("paid")
    await floor.s("shop-cancel", reason="damaged")
    await floor.s("refund-given", method="cash")
    r = await floor.f("refund-received", received=False)
    assert r.json()["refund_status"] == "not_received"
    # The shop can try again, and the farmer can ask an admin.
    assert (await floor.f("dispute", reason="still no money")).status_code == 200
    r = await floor.s("refund-given", method="upi")
    assert r.json()["refund_status"] == "given"
    d = (await floor.c.get(f"{API}/admin/disputes", headers=admin)).json()[0]
    assert d["order_state_before"] == "cancelled"
    r = await floor.c.post(f"{API}/admin/disputes/{d['id']}/resolve", headers=admin, json={"resolution": "talked to both"})
    assert r.status_code == 200
    assert (await floor.seen())["state"] == "cancelled"


async def test_only_the_two_sides_can_record_a_refund(ctx, floor):
    await floor.upto("paid")
    await floor.s("shop-cancel", reason="damaged")
    other = await login(floor.c, "9000000021", "farmer")
    r = await floor.c.post(f"{API}/orders/{floor.id}/refund-received", headers=other, json={"received": True})
    assert r.status_code == 403
    assert (await floor.f("refund-given", method="upi")).status_code == 403
    assert (await floor.s("refund-given", method="cheque")).status_code == 422


async def test_returned_bags_after_payment_mean_money_is_due(ctx, floor):
    before = await stock(ctx)
    await floor.upto("ready")
    await edit(ctx, floor.id, state="returning")
    r = await floor.s("confirm-return")
    assert r.json()["state"] == "returned" and r.json()["refund_status"] == "due"
    assert await stock(ctx) == before


# ---- complaint outcomes ----

async def resolve(floor, admin, **body):
    d = next(x for x in (await floor.c.get(f"{API}/admin/disputes", headers=admin)).json() if x["status"] == "open")
    return await floor.c.post(f"{API}/admin/disputes/{d['id']}/resolve", headers=admin, json={"resolution": "checked", **body})


@pytest.mark.parametrize("state", ["declared", "paid", "ready"])
async def test_complaint_closed_with_a_refund_ends_the_order(ctx, floor, admin, state):
    before = await stock(ctx)
    await floor.upto(state)
    await floor.f("dispute", reason="shop has no bags")
    r = await resolve(floor, admin, outcome="refund")
    assert r.status_code == 200, r.text
    seen = await floor.seen()
    assert (seen["state"], seen["refund_status"], seen["cancelled_by"]) == ("cancelled", "due", "admin")
    assert await stock(ctx) == before


async def test_complaint_during_delivery_brings_the_bags_back_first(ctx, floor, admin):
    before = await stock(ctx)
    await floor.upto("ready")
    await edit(ctx, floor.id, state="out_for_delivery")
    await floor.f("dispute", reason="wrong bags")
    await resolve(floor, admin, outcome="refund")
    assert (await floor.seen())["state"] == "returning" and await stock(ctx) == before - 2
    r = await floor.s("confirm-return")
    assert r.json()["state"] == "returned" and r.json()["refund_status"] == "due"
    assert await stock(ctx) == before


async def test_complaint_after_delivery_keeps_the_order_and_adds_the_refund(ctx, floor, admin):
    before = await stock(ctx)
    await floor.upto("ready")
    await edit(ctx, floor.id, state="collected")
    await floor.f("dispute", reason="torn bags")
    await resolve(floor, admin, outcome="refund")
    seen = await floor.seen()
    assert seen["state"] == "collected" and seen["refund_status"] == "due"
    assert await stock(ctx) == before - 2


async def test_complaint_closed_without_refund_when_no_money_came(ctx, floor, admin):
    before = await stock(ctx)
    await floor.upto("declared")
    await floor.f("dispute", reason="shop is slow")
    await resolve(floor, admin, outcome="no_refund")
    seen = await floor.seen()
    assert seen["state"] == "cancelled" and seen["refund_status"] is None
    assert await stock(ctx) == before


@pytest.mark.parametrize("state", ["paid", "ready"])
async def test_a_paid_order_is_never_stopped_without_a_refund(ctx, floor, admin, state):
    await floor.upto(state)
    await floor.f("dispute", reason="x")
    assert (await resolve(floor, admin, outcome="no_refund")).status_code == 409
    assert (await floor.seen())["state"] == "disputed"
    # The refusal must not use up the complaint.
    assert (await resolve(floor, admin, outcome="refund")).status_code == 200


async def test_complaint_that_continues_gives_time_to_pay_again(ctx, floor, admin):
    await floor.upto("declared")
    await floor.f("dispute", reason="shop is slow")
    await edit(ctx, floor.id, payment_deadline=datetime.now(timezone.utc) - timedelta(days=3))
    assert (await resolve(floor, admin)).status_code == 200
    assert (await timeouts(ctx, minutes=1)) == {
        "shop_expired": 0, "driver_timeout": 0, "payment_expired": 0, "payment_unchecked": 0,
        "pay_reminded": 0}
    assert (await floor.seen())["state"] == "awaiting_payment"


# ---- leaving the app ----

async def test_farmer_can_delete_the_account_after_a_stuck_payment(ctx, floor):
    await floor.upto("declared")
    assert (await floor.c.delete(f"{API}/me", headers=floor.farmer)).status_code == 409
    await floor.f("cancel", not_paid=True)
    assert (await floor.c.delete(f"{API}/me", headers=floor.farmer)).status_code == 200


async def test_shop_cannot_leave_while_it_owes_money(ctx, floor):
    await floor.upto("paid")
    await floor.s("shop-cancel", reason="damaged")
    r = await floor.c.delete(f"{API}/me", headers=floor.shop)
    assert r.status_code == 409 and "money" in r.json()["detail"]
    await floor.s("refund-given", method="cash")
    assert (await floor.c.delete(f"{API}/me", headers=floor.shop)).status_code == 200
