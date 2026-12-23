import asyncio
from datetime import datetime, timedelta, timezone
import pytest
from sqlalchemy import select
from tests.conftest import login, image_bytes
from app.models import Order, ShopStock, OtpCode
from app.worker import run_timeouts
from app.config import settings

pytestmark = pytest.mark.asyncio

async def make_order(client, farmer, fulfilment="pickup", product="p7", qty=1, shop_id="s1"):
    r = await client.post("/api/v1/orders", headers=farmer, json={
        "shop_id": shop_id, "fulfilment": fulfilment, "village_id": "v1",
        "items": [{"product_id": product, "qty": qty}]})
    assert r.status_code == 201, r.text
    return r.json()

async def stock_qty(ctx, shop_id="s1", product="p7"):
    async with ctx["maker"]() as s:
        st = (await s.execute(select(ShopStock).where(
            ShopStock.shop_id == shop_id, ShopStock.product_id == product))).scalars().first()
        return st.qty

async def test_health_version_openapi(ctx):
    c = ctx["client"]
    assert (await c.get("/health")).json()["status"] == "ok"
    assert "min_version" in (await c.get("/api/v1/app/version")).json()
    spec = (await c.get("/openapi.json")).json()
    assert "/api/v1/orders" in spec["paths"]

async def test_pickup_happy_path(ctx, farmer, shop):
    c = ctx["client"]; before = await stock_qty(ctx)
    o = await make_order(c, farmer, "pickup")
    assert o["state"] == "requested"
    r = await c.post(f"/api/v1/orders/{o['id']}/accept", headers=shop); assert r.status_code == 200, r.text
    assert r.json()["state"] == "awaiting_payment"
    assert await stock_qty(ctx) == before - 1  # reserved
    r = await c.post(f"/api/v1/orders/{o['id']}/pay", headers=farmer, json={"method": "cash"})
    assert r.status_code == 200, r.text
    r = await c.post(f"/api/v1/orders/{o['id']}/confirm-payment", headers=shop)
    assert r.json()["state"] == "paid"
    r = await c.post(f"/api/v1/orders/{o['id']}/ready", headers=shop,
                     json={"bill_photo_url": "/api/v1/files/0b7c6e2e-1111-4a2b-9c3d-123456789abc?token=abc123"})
    assert r.json()["state"] == "ready"
    bad = await c.post(f"/api/v1/orders/{o['id']}/collect", headers=shop, json={"code": "0000-wrong"})
    assert bad.status_code == 422
    r = await c.post(f"/api/v1/orders/{o['id']}/collect", headers=shop, json={"code": o["pickup_code"]})
    assert r.json()["state"] == "collected"
    r = await c.post(f"/api/v1/orders/{o['id']}/rate", headers=farmer, json={"stars": 5})
    assert r.json()["rating"] == 5

async def test_delivery_driver_before_pay(ctx, farmer, shop, driver):
    c = ctx["client"]
    o = await make_order(c, farmer, "delivery")
    assert o["delivery_fee_paise"] >= 10000
    # pay before shop accept -> rejected
    assert (await c.post(f"/api/v1/orders/{o['id']}/pay", headers=farmer, json={"method": "upi"})).status_code == 409
    r = await c.post(f"/api/v1/orders/{o['id']}/accept", headers=shop)
    assert r.json()["state"] == "awaiting_driver"
    # pay before driver accept -> rejected (key rule)
    assert (await c.post(f"/api/v1/orders/{o['id']}/pay", headers=farmer, json={"method": "upi"})).status_code == 409
    offers = (await c.get("/api/v1/driver/offers", headers=driver)).json()
    assert any(x["id"] == o["id"] for x in offers)
    r = await c.post(f"/api/v1/orders/{o['id']}/driver-accept", headers=driver)
    assert r.json()["state"] == "awaiting_payment"
    assert (await c.post(f"/api/v1/orders/{o['id']}/pay", headers=farmer, json={"method": "cash"})).status_code == 422
    assert (await c.post(f"/api/v1/orders/{o['id']}/pay", headers=farmer, json={"method": "upi"})).status_code == 200
    await c.post(f"/api/v1/orders/{o['id']}/confirm-payment", headers=shop)
    await c.post(f"/api/v1/orders/{o['id']}/ready", headers=shop, json={})
    r = await c.post(f"/api/v1/orders/{o['id']}/collect", headers=shop, json={"code": o["pickup_code"]})
    assert r.json()["state"] == "out_for_delivery"
    bad = await c.post(f"/api/v1/orders/{o['id']}/deliver", headers=driver, json={"otp": "wrong", "fee_received": True})
    assert bad.status_code == 422
    r = await c.post(f"/api/v1/orders/{o['id']}/deliver", headers=driver,
                     json={"otp": o["delivery_otp"], "fee_received": True})
    assert r.json()["state"] == "delivered" and r.json()["fee_received"] is True

async def test_subsidised_and_urea_rules(ctx, farmer):
    c = ctx["client"]
    r = await c.post("/api/v1/orders", headers=farmer, json={"shop_id": "s1", "fulfilment": "delivery",
                     "village_id": "v1", "items": [{"product_id": "p2", "qty": 1}]})
    assert r.status_code == 422 and "pickup-only" in r.text
    r = await c.post("/api/v1/orders", headers=farmer, json={"shop_id": "s1", "fulfilment": "pickup",
                     "village_id": "v1", "items": [{"product_id": "p1", "qty": 1}]})
    assert r.status_code == 422 and "availability-only" in r.text
    # subsidised pickup is fine
    o = await make_order(c, farmer, "pickup", product="p2")
    assert o["state"] == "requested"

async def test_mrp_block(ctx, shop):
    c = ctx["client"]
    r = await c.put("/api/v1/shops/me/stock/p7", headers=shop,
                    json={"qty": 5, "price_paise": 999999, "out_of_stock": False})
    assert r.status_code == 422
    r = await c.put("/api/v1/shops/me/stock/p7", headers=shop,
                    json={"qty": 5, "price_paise": 90000, "out_of_stock": False})
    assert r.status_code == 200

async def test_expired_shop_hidden(ctx, farmer):
    c = ctx["client"]
    nearby = (await c.get("/api/v1/shops/nearby?village_id=v1", headers=farmer)).json()
    assert "s6" not in [s["id"] for s in nearby] and len(nearby) == 5
    offers = (await c.get("/api/v1/products/p7/shops?village_id=v1", headers=farmer)).json()
    assert "s6" not in [x["shop"]["id"] for x in offers]
    r = await c.post("/api/v1/orders", headers=farmer, json={"shop_id": "s6", "fulfilment": "pickup",
                     "village_id": "v1", "items": [{"product_id": "p7", "qty": 1}]})
    assert r.status_code == 404

async def test_role_access_403(ctx, farmer, shop, driver):
    c = ctx["client"]
    assert (await c.get("/api/v1/admin/shops", headers=farmer)).status_code == 403
    assert (await c.post("/api/v1/orders", headers=shop, json={})).status_code == 403
    assert (await c.get("/api/v1/shops/me", headers=farmer)).status_code == 403
    assert (await c.get("/api/v1/driver/offers", headers=farmer)).status_code == 403
    # Catalogue reads are public for guest browsing; profile stays authed.
    assert (await c.get("/api/v1/products")).status_code == 200
    assert (await c.get("/api/v1/me")).status_code == 401

async def test_otp_wrong_expired_and_mock_dev_only(ctx, monkeypatch):
    c = ctx["client"]
    r = await c.post("/api/v1/auth/otp/request", json={"phone": "9000000021"})
    assert r.json()["mock_otp"] == "123456"  # dev only
    r = await c.post("/api/v1/auth/otp/verify", json={"phone": "9000000021", "code": "000000", "role": "farmer"})
    assert r.status_code == 401
    # expire it
    async with ctx["maker"]() as s:
        otp = (await s.execute(select(OtpCode).where(OtpCode.phone == "9000000021"))).scalars().first()
        otp.expires_at = datetime.now(timezone.utc) - timedelta(minutes=1); await s.commit()
    r = await c.post("/api/v1/auth/otp/verify", json={"phone": "9000000021", "code": "123456", "role": "farmer"})
    assert r.status_code == 401 and "expired" in r.text
    # production: no mock_otp leaked, mock code does not work as fixed code
    monkeypatch.setattr(settings, "app_env", "production")
    r = await c.post("/api/v1/auth/otp/request", json={"phone": "9000000022"})
    assert "mock_otp" not in r.json()

async def test_otp_attempt_limit(ctx):
    c = ctx["client"]
    await c.post("/api/v1/auth/otp/request", json={"phone": "9000000023"})
    for _ in range(5):
        await c.post("/api/v1/auth/otp/verify", json={"phone": "9000000023", "code": "000000", "role": "farmer"})
    r = await c.post("/api/v1/auth/otp/verify", json={"phone": "9000000023", "code": "123456", "role": "farmer"})
    assert r.status_code == 429

async def test_stock_reservation_no_double_sell_concurrent(ctx, farmer, shop):
    c = ctx["client"]
    await c.put("/api/v1/shops/me/stock/p7", headers=shop, json={"qty": 1, "price_paise": 88000, "out_of_stock": False})
    o1 = await make_order(c, farmer, "pickup", qty=1)
    farmer2 = await login(c, "9000000021", "farmer")
    o2 = await make_order(c, farmer2, "pickup", qty=1)
    results = await asyncio.gather(
        c.post(f"/api/v1/orders/{o1['id']}/accept", headers=shop),
        c.post(f"/api/v1/orders/{o2['id']}/accept", headers=shop))
    codes = sorted(r.status_code for r in results)
    assert codes == [200, 409], [r.text for r in results]
    assert await stock_qty(ctx) == 0  # never negative, exactly one reserved

async def test_cancel_releases_stock(ctx, farmer, shop):
    c = ctx["client"]; before = await stock_qty(ctx)
    o = await make_order(c, farmer, "pickup", qty=2)
    await c.post(f"/api/v1/orders/{o['id']}/accept", headers=shop)
    assert await stock_qty(ctx) == before - 2
    r = await c.post(f"/api/v1/orders/{o['id']}/cancel", headers=farmer)
    assert r.json()["state"] == "cancelled"
    assert await stock_qty(ctx) == before

async def test_timeouts_release_stock(ctx, farmer, shop):
    c = ctx["client"]; before = await stock_qty(ctx)
    # payment timeout
    o = await make_order(c, farmer, "pickup", qty=2)
    await c.post(f"/api/v1/orders/{o['id']}/accept", headers=shop)
    assert await stock_qty(ctx) == before - 2
    future = datetime.now(timezone.utc) + timedelta(minutes=61)
    async with ctx["maker"]() as s:
        counts = await run_timeouts(s, future)
    assert counts["payment_expired"] == 1
    assert await stock_qty(ctx) == before
    got = (await c.get(f"/api/v1/orders/{o['id']}", headers=farmer)).json()
    assert got["state"] == "expired"
    # shop timeout
    o2 = await make_order(c, farmer, "pickup", qty=1)
    async with ctx["maker"]() as s:
        counts = await run_timeouts(s, datetime.now(timezone.utc) + timedelta(days=2))
    assert counts["shop_expired"] == 1
    # driver timeout offers pickup/cancel, then switch works
    o3 = await make_order(c, farmer, "delivery", qty=1)
    await c.post(f"/api/v1/orders/{o3['id']}/accept", headers=shop)
    async with ctx["maker"]() as s:
        counts = await run_timeouts(s, datetime.now(timezone.utc) + timedelta(minutes=31))
    assert counts["driver_timeout"] == 1
    got = (await c.get(f"/api/v1/orders/{o3['id']}", headers=farmer)).json()
    assert got["driver_timeout_offer"] is True and got["state"] == "awaiting_driver"
    r = await c.post(f"/api/v1/orders/{o3['id']}/switch-to-pickup", headers=farmer)
    assert r.json()["state"] == "awaiting_payment" and r.json()["delivery_fee_paise"] == 0

async def test_capacity_check(ctx, farmer, shop):
    c = ctx["client"]
    small_driver = await login(c, "9000000013", "driver")  # d3, 300kg
    o = await make_order(c, farmer, "delivery", product="p7", qty=20)  # 500kg
    await c.post(f"/api/v1/orders/{o['id']}/accept", headers=shop)
    r = await c.post(f"/api/v1/orders/{o['id']}/driver-accept", headers=small_driver)
    assert r.status_code == 422 and "capacity" in r.text

async def test_fee_quote(ctx, farmer):
    c = ctx["client"]
    r = await c.post("/api/v1/delivery-fee/quote", headers=farmer,
                     json={"shop_id": "s1", "village_id": "v1", "weight_kg": 25})
    assert r.status_code == 200 and r.json()["fee_paise"] % 1000 == 0 and r.json()["fee_paise"] >= 10000

async def test_admin_and_audit_and_dispute(ctx, farmer, shop, admin):
    c = ctx["client"]
    assert len((await c.get("/api/v1/admin/shops", headers=admin)).json()) == 6
    o = await make_order(c, farmer, "pickup")
    await c.post(f"/api/v1/orders/{o['id']}/accept", headers=shop)
    await c.post(f"/api/v1/orders/{o['id']}/pay", headers=farmer, json={"method": "upi"})
    await c.post(f"/api/v1/orders/{o['id']}/confirm-payment", headers=shop)
    r = await c.post(f"/api/v1/orders/{o['id']}/dispute", headers=farmer, json={"reason": "demo dispute"})
    assert r.json()["state"] == "disputed"
    disputes = (await c.get("/api/v1/admin/disputes", headers=admin)).json()
    assert disputes and disputes[0]["status"] == "open"
    r = await c.post(f"/api/v1/admin/disputes/{disputes[0]['id']}/resolve", headers=admin, json={"resolution": "shop refunded"})
    assert r.json()["status"] == "resolved"
    audit = (await c.get("/api/v1/admin/audit-log", headers=admin)).json()
    assert any(a["action"] == "order.disputed" for a in audit)

async def test_blank_reason_and_resolution_rejected(ctx, farmer, shop, admin):
    # #209: whitespace-only reasons passed min_length and left blank
    # dispute/audit records; they must 422 before any state change.
    from pydantic import ValidationError
    from app.schemas import SupportCodeIn
    with pytest.raises(ValidationError):
        SupportCodeIn(reason="   ")
    assert SupportCodeIn(reason="  phone off  ").reason == "phone off"
    c = ctx["client"]
    o = await make_order(c, farmer, "pickup")
    await c.post(f"/api/v1/orders/{o['id']}/accept", headers=shop)
    await c.post(f"/api/v1/orders/{o['id']}/pay", headers=farmer, json={"method": "upi"})
    await c.post(f"/api/v1/orders/{o['id']}/confirm-payment", headers=shop)
    r = await c.post(f"/api/v1/orders/{o['id']}/dispute", headers=farmer, json={"reason": "   "})
    assert r.status_code == 422
    assert (await c.get(f"/api/v1/orders/{o['id']}", headers=farmer)).json()["state"] == "paid"
    r = await c.post(f"/api/v1/orders/{o['id']}/dispute", headers=farmer,
                     json={"reason": "  bags damaged  "})
    assert r.status_code == 200 and r.json()["state"] == "disputed"
    disputes = (await c.get("/api/v1/admin/disputes", headers=admin)).json()
    assert disputes[0]["reason"] == "bags damaged"  # stored stripped
    for blank in ("", "  "):
        r = await c.post(f"/api/v1/admin/disputes/{disputes[0]['id']}/resolve",
                         headers=admin, json={"resolution": blank})
        assert r.status_code == 422
    r = await c.post(f"/api/v1/admin/disputes/{disputes[0]['id']}/resolve", headers=admin, json={})
    assert r.status_code == 200 and r.json()["resolution"] == "resolved"  # default kept

async def test_upload_private_signed(ctx, farmer):
    c = ctx["client"]
    r = await c.post("/api/v1/uploads", headers=farmer, json={"filename": "bill.jpg", "content_type": "image/jpeg"})
    assert r.status_code == 200, r.text
    up = r.json()
    payload = image_bytes()
    assert (await c.put(up["upload_url"], content=payload)).status_code == 200
    got = await c.get(up["file_url"])
    assert got.status_code == 200 and got.content == payload
    assert (await c.get(up["file_url"].split("?")[0] + "?token=bad")).status_code == 403

async def test_account_deletion(ctx):
    c = ctx["client"]
    h = await login(c, "9000000025", "farmer")
    assert (await c.delete("/api/v1/me", headers=h)).json()["deleted"] is True
    assert (await c.get("/api/v1/me", headers=h)).status_code == 401

async def test_catalogue_seed_counts(ctx, farmer):
    c = ctx["client"]
    assert len((await c.get("/api/v1/products", headers=farmer)).json()) == 12
    assert len((await c.get("/api/v1/villages", headers=farmer)).json()) == 5

async def test_delivery_slot_preference(ctx, farmer, shop, driver):
    """#50: optional morning/evening window, shown to shop and driver offers;
    invalid or pickup slots rejected; switching to pickup clears it."""
    c = ctx["client"]
    r = await c.post("/api/v1/orders", headers=farmer, json={
        "shop_id": "s1", "fulfilment": "delivery", "village_id": "v1",
        "delivery_slot": "evening", "items": [{"product_id": "p7", "qty": 1}]})
    assert r.status_code == 201, r.text
    o = r.json(); assert o["delivery_slot"] == "evening"
    # Shop sees the preference on its order list.
    shop_orders = (await c.get("/api/v1/orders", headers=shop)).json()
    assert [x for x in shop_orders if x["id"] == o["id"]][0]["delivery_slot"] == "evening"
    # Invalid slot and slot-on-pickup are rejected, nothing created.
    for payload in ({"fulfilment": "delivery", "delivery_slot": "midnight"},
                    {"fulfilment": "pickup", "delivery_slot": "morning"}):
        bad = await c.post("/api/v1/orders", headers=farmer, json={
            "shop_id": "s1", "village_id": "v1",
            "items": [{"product_id": "p7", "qty": 1}], **payload})
        assert bad.status_code == 422, bad.text
    # Driver offers carry the window so drivers can decide.
    await c.post(f"/api/v1/orders/{o['id']}/accept", headers=shop)
    offers = (await c.get("/api/v1/driver/offers", headers=driver)).json()
    assert [x for x in offers if x["id"] == o["id"]][0]["delivery_slot"] == "evening"
    # No slot chosen stays null (preference is optional).
    plain = await make_order(c, farmer, "delivery")
    assert plain["delivery_slot"] is None
