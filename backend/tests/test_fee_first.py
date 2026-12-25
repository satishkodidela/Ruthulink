"""Fee first, bags at the door: the driver is paid before the trip, the shop
at the door, and the three rules about who bears the fee hold."""
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import select

from app import farmer_alerts, trade_alerts
from app.events import relay_once
from app.models import Driver, Notification, User
from tests.test_stuck_payments import edit, resolve, stock, timeouts

API = "/api/v1"


class Trip:
    """Farmer, shop and driver walking one fee-first delivery."""
    def __init__(self, ctx, farmer, shop, driver):
        self.ctx, self.c = ctx, ctx["client"]
        self.farmer, self.shop, self.driver = farmer, shop, driver

    async def go(self, who, path, **body):
        return await self.c.post(f"{API}/orders/{self.id}/{path}", headers=getattr(self, who), json=body or None)

    async def ok(self, who, path, **body):
        r = await self.go(who, path, **body)
        assert r.status_code == 200, (path, r.text)
        return r.json()

    async def seen(self, who="farmer"):
        return (await self.c.get(f"{API}/orders/{self.id}", headers=getattr(self, who))).json()

    async def upto(self, state):
        r = await self.c.patch(f"{API}/drivers/me", headers=self.driver, json={"is_online": True, "upi_id": "ravi@okbank"})
        assert r.status_code == 200, r.text
        r = await self.c.post(f"{API}/orders", headers=self.farmer, json={
            "shop_id": "s1", "fulfilment": "delivery", "village_id": "v1", "address": "x", "pay_plan": "fee_first",
            "items": [{"product_id": "p7", "qty": 2}]})
        assert r.status_code == 201, r.text
        self.id, self.fee, self.bags = r.json()["id"], r.json()["delivery_fee_paise"], r.json()["item_total_paise"]
        async def collect(): await self.ok("shop", "collect", code=(await self.seen())["pickup_code"])
        for name, step in (("requested", None), ("accepted", lambda: self.ok("shop", "accept")),
                           ("driver", lambda: self.ok("driver", "driver-accept")),
                           ("fee_sent", lambda: self.ok("farmer", "pay", method="upi")),
                           ("fee", lambda: self.ok("driver", "confirm-fee")),
                           ("ready", lambda: self.ok("shop", "ready")), ("door", collect),
                           ("bags_sent", lambda: self.ok("farmer", "pay", method="upi")),
                           ("bags", lambda: self.ok("shop", "confirm-payment"))):
            if step: await step()
            if name == state: return self
        raise AssertionError(state)


@pytest.fixture
def trip(ctx, farmer, shop, driver): return Trip(ctx, farmer, shop, driver)


async def told(ctx, role):
    await relay_once(ctx["maker"])
    async with ctx["maker"]() as s:
        return (await s.execute(select(Notification.title).join(User, User.id == Notification.user_id)
                                .where(User.role == role).order_by(Notification.created_at))).scalars().all()


def farmer_title(key): return farmer_alerts.TEXT[key]["en"][0]
def trade_title(key): return trade_alerts.TEXT[key]["en"][0]


# ---- the whole trip ----

async def test_fee_to_the_driver_then_bags_to_the_shop(ctx, trip):
    await trip.upto("driver")
    seen = await trip.seen()
    assert seen["state"] == "awaiting_payment" and seen["driver_upi_id"] == "ravi@okbank" and seen["payment_deadline"]
    assert (await trip.go("farmer", "pay", method="cash")).status_code == 422
    await trip.ok("farmer", "pay", method="upi")
    assert (await trip.go("shop", "confirm-payment")).status_code == 409  # not the shop's money
    done = await trip.ok("driver", "confirm-fee")
    assert done["state"] == "paid" and done["fee_received"] and done["fee_method"] == "upi" and not done["payment_declared"]
    assert (await trip.seen())["driver_upi_id"] == ""
    await trip.ok("shop", "ready"); await trip.ok("shop", "collect", code=(await trip.seen())["pickup_code"])
    await trip.ok("farmer", "pay", method="upi")
    assert (await trip.go("farmer", "pay", method="upi")).status_code == 409
    paid = await trip.ok("shop", "confirm-payment")
    assert paid["state"] == "out_for_delivery" and paid["bags_paid_at"] and paid["delivery_otp"] == ""
    otp = (await trip.seen())["delivery_otp"]
    assert otp
    end = await trip.ok("driver", "deliver", otp=otp)
    assert end["state"] == "delivered" and end["fee_received"] is True
    assert (await trip.seen())["refund_status"] is None
    assert await told(ctx, "farmer") == [farmer_title(k) for k in (
        "finding_driver", "fee_confirmed", "on_the_way_door", "bags_paid", "delivered")]
    assert await told(ctx, "shop") == [trade_title(k) for k in (
        "shop_new_delivery", "shop_driver_found_door", "shop_pack_now", "shop_paid_door", "shop_delivered")]
    mine = await told(ctx, "driver")
    assert [t for t in mine if t in (trade_title("driver_fee_sent"), trade_title("driver_bags_paid"))] == [
        trade_title("driver_fee_sent"), trade_title("driver_bags_paid")]


async def test_the_farmer_is_asked_for_the_fee_not_the_bag_price(ctx, trip):
    await trip.upto("driver"); await relay_once(ctx["maker"])
    async with ctx["maker"]() as s:
        n = (await s.execute(select(Notification).where(Notification.title == farmer_title("driver_found_fee")))).scalars().one()
    assert f"₹{farmer_alerts.rupees(trip.fee)} " in n.body and trip.fee != trip.bags


# ---- rule 3: no code before the money ----

async def test_no_code_and_no_handover_until_the_shop_has_the_money(ctx, trip, admin):
    await trip.upto("bags_sent")
    assert (await trip.seen())["delivery_otp"] == ""
    assert (await trip.c.get(f"{API}/orders/{trip.id}", headers=trip.driver)).json()["delivery_otp"] == ""
    r = await trip.c.post(f"{API}/admin/orders/{trip.id}/delivery-code", headers=admin, json={"reason": "phone off"})
    code = r.json()["code"]
    assert (await trip.go("driver", "deliver", otp=code)).status_code == 409  # a support code is no way round
    await trip.ok("shop", "payment-not-received")
    assert (await trip.go("driver", "deliver", otp=code)).status_code == 409
    await trip.ok("farmer", "pay", method="upi"); await trip.ok("shop", "confirm-payment")
    assert (await trip.ok("driver", "deliver", otp=(await trip.seen())["delivery_otp"]))["state"] == "delivered"


async def test_shop_finds_the_bag_money_after_all(ctx, trip):
    await trip.upto("bags_sent"); await trip.ok("shop", "payment-not-received")
    assert (await trip.ok("shop", "confirm-payment"))["bags_paid_at"]


# ---- rule 1: the driver keeps the fee ----

async def test_farmer_changes_their_mind(ctx, trip):
    before = await stock(ctx)
    await trip.upto("door")
    assert (await trip.ok("farmer", "refuse", reason="changed_mind"))["state"] == "returning"
    done = await trip.ok("shop", "confirm-return")
    assert done["state"] == "returned" and done["refund_status"] is None and done["fee_received"]
    assert await stock(ctx) == before
    earned = (await trip.c.get(f"{API}/drivers/me/earnings", headers=trip.driver)).json()["totals"]
    assert (earned["trips"], earned["received_paise"], earned["upi_paise"]) == (1, trip.fee, trip.fee)


async def test_farmer_not_home(ctx, trip):
    await trip.upto("door"); await trip.ok("driver", "report", kind="farmer_unavailable")
    await edit(ctx, trip.id, report_at=datetime.now(timezone.utc) - timedelta(hours=2))
    await trip.ok("driver", "return-start")
    assert (await trip.ok("shop", "confirm-return"))["refund_status"] is None


async def test_bags_said_to_be_paid_are_not_driven_away(ctx, trip):
    await trip.upto("bags_sent"); await trip.ok("driver", "report", kind="farmer_unavailable")
    await edit(ctx, trip.id, report_at=datetime.now(timezone.utc) - timedelta(hours=2))
    assert (await trip.go("driver", "return-start")).status_code == 409
    assert (await trip.go("farmer", "refuse", reason="damaged")).status_code == 409


async def test_paid_bags_that_come_back_are_owed_without_the_fee(ctx, trip):
    await trip.upto("bags"); await trip.ok("driver", "report", kind="farmer_unavailable")
    await edit(ctx, trip.id, report_at=datetime.now(timezone.utc) - timedelta(hours=2))
    await trip.ok("driver", "return-start"); done = await trip.ok("shop", "confirm-return")
    assert (done["refund_status"], done["refund_paise"]) == ("due", trip.bags)


# ---- rule 2: the shop pays the fee back for a bad bag ----

@pytest.mark.parametrize("reason", ["damaged", "wrong_item", "expired"])
async def test_bad_bag_means_the_shop_owes_the_fee(ctx, trip, reason):
    await trip.upto("door"); await trip.ok("farmer", "refuse", reason=reason, note="torn")
    assert (await trip.seen("shop"))["refuse_note"] == "torn"
    done = await trip.ok("shop", "confirm-return")
    assert (done["refund_status"], done["refund_paise"], done["fee_received"]) == ("due", trip.fee, True)
    await trip.ok("shop", "refund-given", method="upi")
    assert (await trip.ok("farmer", "refund-received", received=True))["refund_status"] == "received"


async def test_shop_calls_it_off_after_the_fee(ctx, trip):
    await trip.upto("fee")
    done = await trip.ok("shop", "shop-cancel", reason="out_of_stock")
    assert (done["state"], done["refund_status"], done["refund_paise"]) == ("cancelled", "due", trip.fee)


async def test_shop_calls_it_off_before_the_fee(ctx, trip):
    await trip.upto("driver")
    assert (await trip.ok("shop", "shop-cancel", reason="out_of_stock"))["refund_status"] is None


async def test_refuse_only_at_the_door_and_only_by_the_farmer(ctx, trip):
    await trip.upto("ready")
    assert (await trip.go("farmer", "refuse", reason="damaged")).status_code == 409
    await trip.ok("shop", "collect", code=(await trip.seen())["pickup_code"])
    assert (await trip.go("shop", "refuse", reason="damaged")).status_code == 403
    assert (await trip.go("farmer", "refuse", reason="because")).status_code == 422


# ---- the fee does not come, or the driver leaves ----

async def test_fee_not_come_gives_a_fresh_hour_then_expires(ctx, trip):
    before = await stock(ctx)
    await trip.upto("fee_sent")
    assert (await trip.go("shop", "payment-not-received")).status_code == 409
    seen = await trip.ok("driver", "fee-not-received")
    assert seen["state"] == "awaiting_payment" and not seen["payment_declared"]
    assert (await timeouts(ctx, minutes=61))["payment_expired"] == 1
    assert await stock(ctx) == before
    assert (await trip.go("farmer", "dispute", reason="money left my bank")).status_code == 200


async def test_an_unanswered_fee_goes_to_an_admin_who_cannot_bill_the_shop(ctx, trip, admin):
    await trip.upto("fee_sent")
    assert (await timeouts(ctx, hours=26))["payment_unchecked"] == 1
    assert (await told(ctx, "driver"))[-1] == trade_title("driver_fee_unchecked")
    async def answer(outcome):
        d = [x for x in (await trip.c.get(f"{API}/admin/disputes", headers=admin)).json() if x["order_id"] == trip.id][0]
        return await trip.c.post(f"{API}/admin/disputes/{d['id']}/resolve", headers=admin, json={"outcome": outcome, "resolution": "x"})
    assert (await answer("refund")).status_code == 409
    assert (await answer("continue")).status_code == 200


async def test_driver_who_has_the_fee_sends_it_back_before_leaving(ctx, trip):
    await trip.upto("fee")
    assert (await trip.go("driver", "driver-release", reason="tyre")).status_code == 409
    await trip.ok("driver", "driver-release", reason="tyre", fee_returned=True)
    seen = await trip.seen()
    assert seen["state"] == "awaiting_driver" and not seen["fee_received"] and seen["fee_back_at"]
    assert farmer_title("driver_left_fee") in await told(ctx, "farmer")
    await trip.ok("driver", "driver-accept")
    assert (await trip.seen())["state"] == "awaiting_payment"  # the new driver's fee is paid afresh
    await trip.ok("farmer", "pay", method="upi"); await trip.ok("driver", "confirm-fee")


async def test_farmer_can_complain_that_the_fee_never_came_back(ctx, trip, admin):
    await trip.upto("fee"); await trip.ok("driver", "driver-release", reason="tyre", fee_returned=True)
    await trip.ok("farmer", "dispute", reason="no money")
    await resolve(trip, admin, outcome="continue")
    assert (await trip.seen())["state"] == "awaiting_driver"


async def test_switching_to_pickup_drops_the_plan(ctx, trip):
    await trip.upto("accepted"); done = await trip.ok("farmer", "switch-to-pickup")
    assert (done["state"], done["pay_plan"], done["delivery_fee_paise"]) == ("awaiting_payment", None, 0)
    await trip.ok("farmer", "pay", method="cash")
    assert (await trip.ok("shop", "confirm-payment"))["state"] == "paid"


# ---- who can use it ----

async def test_driver_needs_a_upi_id(ctx, trip):
    await trip.upto("accepted")
    async with ctx["maker"]() as s:
        for d in (await s.execute(select(Driver))).scalars(): d.upi_id = None
        await s.commit()
    r = await trip.go("driver", "driver-accept")
    assert r.status_code == 409 and "UPI" in r.text
    assert (await trip.c.patch(f"{API}/drivers/me", headers=trip.driver, json={"upi_id": "not a upi"})).status_code == 422


async def test_pickup_cannot_ask_for_it_and_older_apps_are_unchanged(ctx, trip):
    body = {"shop_id": "s1", "fulfilment": "pickup", "items": [{"product_id": "p7", "qty": 1}]}
    assert (await trip.c.post(f"{API}/orders", headers=trip.farmer, json={**body, "pay_plan": "fee_first"})).status_code == 422
    assert (await trip.c.post(f"{API}/orders", headers=trip.farmer, json=body)).json()["pay_plan"] is None


async def test_admin_refund_at_the_door_covers_fee_and_paid_bags(ctx, trip, admin):
    await trip.upto("bags"); await trip.ok("farmer", "dispute", reason="fake bag")
    await resolve(trip, admin, outcome="refund")
    done = await trip.ok("shop", "confirm-return")
    assert done["refund_paise"] == trip.bags + trip.fee
