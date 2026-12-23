"""Regression tests for the 2026-12-17 backend audit fixes."""
import asyncio
from datetime import datetime, timedelta, timezone

import jwt as pyjwt
import pytest
from sqlalchemy import select

from tests.conftest import login, image_bytes
from app import routes
from app.config import Settings, settings
from app.google_auth import GoogleAuthError
from app.models import Order, OutboxEvent, Shop, ShopStock
from app.services import shop_deadline
from app.worker import run_timeouts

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


# ---- MRP-null (55/57 live products) must not 500 ----
async def test_stock_put_and_order_with_null_mrp(ctx, farmer, shop, admin):
    c = ctx["client"]
    r = await c.post("/api/v1/admin/products", headers=admin, json={
        "name": "MRP TBC Fert", "weight_kg": 50, "mrp_paise": None})
    assert r.status_code == 201, r.text
    pid = r.json()["id"]
    assert r.json()["mrp_paise"] is None
    r = await c.put(f"/api/v1/shops/me/stock/{pid}", headers=shop,
                    json={"qty": 10, "price_paise": 50000, "out_of_stock": False})
    assert r.status_code == 200, r.text
    o = await make_order(c, farmer, product=pid)
    assert o["item_total_paise"] == 50000


# ---- Code/privacy redaction per viewer ----
async def test_order_codes_redacted_per_viewer(ctx, farmer, shop, driver):
    c = ctx["client"]
    o = await make_order(c, farmer, "delivery")
    assert o["pickup_code"] and o["delivery_otp"]  # farmer sees both
    assert o["pickup_code"] != o["delivery_otp"]
    r = await c.post(f"/api/v1/orders/{o['id']}/accept", headers=shop)
    body = r.json()
    assert body["pickup_code"] == "" and body["delivery_otp"] == ""  # shop verifies, never reads
    offers = (await c.get("/api/v1/driver/offers", headers=driver)).json()
    offer = next(x for x in offers if x["id"] == o["id"])
    assert offer["pickup_code"] == "" and offer["delivery_otp"] == ""
    assert offer["farmer_phone"] == "" and offer["farmer_name"] == ""
    assert offer["address"] is None and offer["shop_upi_id"] == ""
    r = await c.post(f"/api/v1/orders/{o['id']}/driver-accept", headers=driver)
    assert r.json()["delivery_otp"] == "" and r.json()["pickup_code"] == ""  # not paid yet
    assert r.json()["farmer_phone"]  # assigned driver can call farmer
    await c.post(f"/api/v1/orders/{o['id']}/pay", headers=farmer, json={"method": "upi"})
    await c.post(f"/api/v1/orders/{o['id']}/confirm-payment", headers=shop)
    got = (await c.get(f"/api/v1/orders/{o['id']}", headers=driver)).json()
    assert got["pickup_code"] == o["pickup_code"]  # driver shows it at shop
    assert got["delivery_otp"] == ""               # but never the farmer OTP


async def test_driver_idor_on_non_offer_order(ctx, farmer, driver):
    c = ctx["client"]
    o = await make_order(c, farmer, "pickup")  # requested, not an offer
    r = await c.get(f"/api/v1/orders/{o['id']}", headers=driver)
    assert r.status_code == 403


async def test_farmer_idor(ctx, farmer):
    c = ctx["client"]
    o = await make_order(c, farmer)
    other = await login(c, "9000000029", "farmer")
    assert (await c.get(f"/api/v1/orders/{o['id']}", headers=other)).status_code == 403
    assert (await c.post(f"/api/v1/orders/{o['id']}/cancel", headers=other)).status_code == 403


# ---- Pagination / validation bounds / error shape ----
async def test_pagination_bounds_and_error_shape(ctx):
    c = ctx["client"]
    for path in ("/api/v1/products?limit=-1", "/api/v1/products?limit=99999",
                 "/api/v1/villages?offset=-5", "/api/v1/shops/directory?limit=0"):
        r = await c.get(path)
        assert r.status_code == 422, (path, r.text)
        assert isinstance(r.json()["detail"], str)


async def test_schema_bounds(ctx, farmer, shop, admin):
    c = ctx["client"]
    r = await c.post("/api/v1/orders", headers=farmer, json={
        "shop_id": "s1", "fulfilment": "pickup", "village_id": "v1",
        "items": [{"product_id": "p7", "qty": 100000}]})
    assert r.status_code == 422
    r = await c.post("/api/v1/orders", headers=farmer, json={
        "shop_id": "s1", "fulfilment": "pickup", "village_id": "v1",
        "items": [{"product_id": "p7", "qty": 1}] * 51})
    assert r.status_code == 422
    r = await c.post("/api/v1/auth/register", json={
        "name": "X", "phone": "9876543299", "password": "x" * 500, "role": "farmer"})
    assert r.status_code == 422
    r = await c.post("/api/v1/admin/fee-rules", headers=admin,
                     json={"base_paise": 10000, "per_km_paise": 2000, "round_to_paise": 0})
    assert r.status_code == 422  # was ZeroDivisionError in fee calc
    r = await c.patch("/api/v1/drivers/me", headers=await login(c, "9000000011", "driver"),
                      json={"capacity_kg": -5})
    assert r.status_code == 422


# ---- Admin contract: partial PATCH, fee-rule PUT aliases, bodyless resolve ----
async def test_admin_partial_product_patch(ctx, admin):
    c = ctx["client"]
    before = (await c.get("/api/v1/products/p7")).json()
    r = await c.patch("/api/v1/admin/products/p7", headers=admin, json={"mrp_paise": 123400})
    assert r.status_code == 200, r.text
    assert r.json()["mrp_paise"] == 123400
    assert r.json()["name"] == before["name"] and r.json()["name_te"] == before["name_te"]


async def test_admin_fee_rule_put_aliases(ctx, admin, farmer):
    c = ctx["client"]
    r = await c.put("/api/v1/admin/fee-rules", headers=admin, json={
        "base_fee_paise": 12000, "per_km_paise": 2500, "rounding_paise": 500})
    assert r.status_code == 200, r.text
    assert r.json()["base_paise"] == 12000 and r.json()["round_to_paise"] == 500
    rules = (await c.get("/api/v1/admin/fee-rules", headers=admin)).json()
    assert sum(1 for x in rules if x["active"]) == 1
    quote = await c.post("/api/v1/delivery-fee/quote", headers=farmer,
                         json={"shop_id": "s1", "village_id": "v1"})
    assert quote.json()["fee_paise"] >= 12000


async def test_admin_approve_guards(ctx, admin):
    c = ctx["client"]
    # s2 is an unclaimed (ownerless) listing: must never become orderable.
    r = await c.post("/api/v1/admin/shops/s2/approve", headers=admin)
    assert r.status_code == 409
    # Suspended shops disappear from the public directory.
    await c.post("/api/v1/admin/shops/s3/suspend", headers=admin)
    directory = (await c.get("/api/v1/shops/directory")).json()
    assert "s3" not in [s["id"] for s in directory]


async def test_admin_delete_referenced_409(ctx, admin):
    c = ctx["client"]
    assert (await c.delete("/api/v1/admin/products/p7", headers=admin)).status_code == 409
    assert (await c.delete("/api/v1/admin/villages/v1", headers=admin)).status_code == 409


# ---- Orderability: closed / unclaimed / out-of-stock ----
async def test_closed_and_unclaimed_shops_unorderable(ctx, farmer, shop):
    c = ctx["client"]
    r = await c.post("/api/v1/orders", headers=farmer, json={
        "shop_id": "s2", "fulfilment": "pickup", "village_id": "v1",
        "items": [{"product_id": "p7", "qty": 1}]})
    assert r.status_code == 404  # approved in seed but no owner
    await c.patch("/api/v1/shops/me", headers=shop, json={"is_open": False})
    r = await c.post("/api/v1/orders", headers=farmer, json={
        "shop_id": "s1", "fulfilment": "pickup", "village_id": "v1",
        "items": [{"product_id": "p7", "qty": 1}]})
    assert r.status_code == 404


async def test_out_of_stock_and_duplicate_items(ctx, farmer, shop):
    c = ctx["client"]
    r = await c.post("/api/v1/orders", headers=farmer, json={
        "shop_id": "s1", "fulfilment": "pickup", "village_id": "v1",
        "items": [{"product_id": "p7", "qty": 1}, {"product_id": "p7", "qty": 2}]})
    assert r.status_code == 201, r.text
    assert len(r.json()["items"]) == 1 and r.json()["items"][0]["qty"] == 3
    await c.put("/api/v1/shops/me/stock/p7", headers=shop,
                json={"qty": 10, "price_paise": 88000, "out_of_stock": True})
    r = await c.post("/api/v1/orders", headers=farmer, json={
        "shop_id": "s1", "fulfilment": "pickup", "village_id": "v1",
        "items": [{"product_id": "p7", "qty": 1}]})
    assert r.status_code == 422


async def test_delivery_needs_village_or_address(ctx):
    c = ctx["client"]
    r = await c.post("/api/v1/auth/register", json={
        "name": "No Village", "phone": "9876543288", "password": "secret6", "role": "farmer"})
    h = {"Authorization": f"Bearer {r.json()['access_token']}"}
    r = await c.post("/api/v1/orders", headers=h, json={
        "shop_id": "s1", "fulfilment": "delivery",
        "items": [{"product_id": "p7", "qty": 1}]})
    assert r.status_code == 422


# ---- Payment state guards ----
async def test_pay_redeclare_and_cancel_after_declared(ctx, farmer, shop, admin):
    c = ctx["client"]
    o = await make_order(c, farmer, "pickup")
    await c.post(f"/api/v1/orders/{o['id']}/accept", headers=shop)
    assert (await c.post(f"/api/v1/orders/{o['id']}/pay", headers=farmer,
                         json={"method": "upi"})).status_code == 200
    assert (await c.post(f"/api/v1/orders/{o['id']}/pay", headers=farmer,
                         json={"method": "cash"})).status_code == 409
    assert (await c.post(f"/api/v1/orders/{o['id']}/cancel", headers=farmer)).status_code == 409
    # Shop never confirms: farmer can dispute from awaiting_payment.
    r = await c.post(f"/api/v1/orders/{o['id']}/dispute", headers=farmer,
                     json={"reason": "paid, shop silent"})
    assert r.json()["state"] == "disputed"
    disputes = (await c.get("/api/v1/admin/disputes", headers=admin)).json()
    # Admin app resolves with no body.
    r = await c.post(f"/api/v1/admin/disputes/{disputes[0]['id']}/resolve", headers=admin)
    assert r.status_code == 200, r.text
    r = await c.post(f"/api/v1/admin/disputes/{disputes[0]['id']}/resolve", headers=admin, json={})
    assert r.status_code == 409


async def test_dispute_resolve_notifies_and_clears_previous_state(ctx, farmer, shop, admin):
    # #239: resolution used to flip state silently — no event/notification,
    # previous_state left set. It must go through the transition path.
    import json as _json
    c = ctx["client"]
    o = await make_order(c, farmer, "pickup")
    await c.post(f"/api/v1/orders/{o['id']}/accept", headers=shop)
    await c.post(f"/api/v1/orders/{o['id']}/pay", headers=farmer, json={"method": "upi"})
    r = await c.post(f"/api/v1/orders/{o['id']}/dispute", headers=farmer,
                     json={"reason": "paid, shop silent"})
    assert r.json()["state"] == "disputed"
    disputes = (await c.get("/api/v1/admin/disputes", headers=admin)).json()
    r = await c.post(f"/api/v1/admin/disputes/{disputes[0]['id']}/resolve",
                     headers=admin, json={"resolution": "shop confirmed payment"})
    assert r.status_code == 200, r.text
    body = (await c.get(f"/api/v1/orders/{o['id']}", headers=farmer)).json()
    assert body["state"] == "awaiting_payment"
    async with ctx["maker"]() as s:
        order = await s.get(Order, o["id"])
        assert order.previous_state is None
        ev = (await s.execute(select(OutboxEvent).where(
            OutboxEvent.event_type == "order.dispute_resolved.v1",
            OutboxEvent.aggregate_id == o["id"]))).scalars().first()
        assert ev is not None, "resolve must emit order.dispute_resolved.v1"
        notes = _json.loads(ev.payload).get("notifications", [])
        assert any(n["user_id"] == order.farmer_id for n in notes)


# ---- Code brute-force cap ----
async def test_collect_code_attempt_limit(ctx, farmer, shop):
    c = ctx["client"]
    o = await make_order(c, farmer, "pickup")
    await c.post(f"/api/v1/orders/{o['id']}/accept", headers=shop)
    await c.post(f"/api/v1/orders/{o['id']}/pay", headers=farmer, json={"method": "cash"})
    await c.post(f"/api/v1/orders/{o['id']}/confirm-payment", headers=shop)
    await c.post(f"/api/v1/orders/{o['id']}/ready", headers=shop, json={})
    for _ in range(5):
        r = await c.post(f"/api/v1/orders/{o['id']}/collect", headers=shop, json={"code": "0000"})
        assert r.status_code == 422
    r = await c.post(f"/api/v1/orders/{o['id']}/collect", headers=shop,
                     json={"code": o["pickup_code"]})
    assert r.status_code == 429


# ---- Races: double accept / two drivers ----
async def test_double_accept_reserves_once(ctx, farmer, shop):
    c = ctx["client"]
    before = await stock_qty(ctx)
    o = await make_order(c, farmer, "pickup", qty=2)
    results = await asyncio.gather(
        c.post(f"/api/v1/orders/{o['id']}/accept", headers=shop),
        c.post(f"/api/v1/orders/{o['id']}/accept", headers=shop))
    assert sorted(r.status_code for r in results) == [200, 409]
    assert await stock_qty(ctx) == before - 2


async def test_two_drivers_one_trip(ctx, farmer, shop, driver):
    c = ctx["client"]
    driver2 = await login(c, "9000000012", "driver")
    o = await make_order(c, farmer, "delivery")
    await c.post(f"/api/v1/orders/{o['id']}/accept", headers=shop)
    results = await asyncio.gather(
        c.post(f"/api/v1/orders/{o['id']}/driver-accept", headers=driver),
        c.post(f"/api/v1/orders/{o['id']}/driver-accept", headers=driver2))
    assert sorted(r.status_code for r in results) == [200, 409]


# ---- Worker timeout semantics ----
async def test_worker_declared_payment_not_expired(ctx, farmer, shop):
    c = ctx["client"]
    o = await make_order(c, farmer, "pickup", qty=1)
    await c.post(f"/api/v1/orders/{o['id']}/accept", headers=shop)
    await c.post(f"/api/v1/orders/{o['id']}/pay", headers=farmer, json={"method": "upi"})
    async with ctx["maker"]() as s:
        counts = await run_timeouts(s, datetime.now(timezone.utc) + timedelta(hours=2))
    assert counts["payment_expired"] == 0
    got = (await c.get(f"/api/v1/orders/{o['id']}", headers=farmer)).json()
    assert got["state"] == "awaiting_payment"


async def test_worker_driver_offer_expires_after_day(ctx, farmer, shop):
    c = ctx["client"]
    before = await stock_qty(ctx)
    o = await make_order(c, farmer, "delivery", qty=1)
    await c.post(f"/api/v1/orders/{o['id']}/accept", headers=shop)
    assert await stock_qty(ctx) == before - 1
    async with ctx["maker"]() as s:
        await run_timeouts(s, datetime.now(timezone.utc) + timedelta(minutes=31))
    async with ctx["maker"]() as s:
        await run_timeouts(s, datetime.now(timezone.utc) + timedelta(hours=25))
    got = (await c.get(f"/api/v1/orders/{o['id']}", headers=farmer)).json()
    assert got["state"] == "expired"
    assert await stock_qty(ctx) == before


async def test_shop_deadline_ist():
    # 02:00 UTC = 07:30 IST, before 08:00 opening: 30 opening-minutes from
    # 08:00 IST -> 08:30 IST = 03:00 UTC (was 08:30 UTC before the fix).
    created = datetime(2026, 1, 1, 2, 0, tzinfo=timezone.utc)
    assert shop_deadline(created, 8, 20) == datetime(2026, 1, 1, 3, 0, tzinfo=timezone.utc)


async def test_shop_deadline_close_at_midnight():
    # close_hour=24 is allowed by the schemas (le=24) but replace(hour=24)
    # raised ValueError, 500'ing every order against such a shop (#187).
    # Mid-day: 10:00 UTC = 15:30 IST -> +30 min = 16:00 IST = 10:30 UTC.
    assert shop_deadline(datetime(2026, 1, 1, 10, 0, tzinfo=timezone.utc), 8, 24) \
        == datetime(2026, 1, 1, 10, 30, tzinfo=timezone.utc)
    # Before opening: 02:00 UTC = 07:30 IST -> 08:30 IST = 03:00 UTC.
    assert shop_deadline(datetime(2026, 1, 1, 2, 0, tzinfo=timezone.utc), 8, 24) \
        == datetime(2026, 1, 1, 3, 0, tzinfo=timezone.utc)
    # 23:50 IST (18:20 UTC): only 10 opening-minutes left today, remaining
    # 20 roll to next opening 08:00 IST -> 08:20 IST = 02:50 UTC next day.
    assert shop_deadline(datetime(2026, 1, 1, 18, 20, tzinfo=timezone.utc), 8, 24) \
        == datetime(2026, 1, 2, 2, 50, tzinfo=timezone.utc)


# ---- Auth hardening ----
async def test_register_admin_escalation_blocked(ctx):
    c = ctx["client"]
    r = await c.post("/api/v1/auth/register", json={
        "name": "Evil", "phone": "9876543277", "password": "secret6", "role": "admin"})
    assert r.status_code == 403
    r = await c.post("/api/v1/auth/register", json={
        "name": "Evil", "phone": "9876543277", "password": "secret6", "role": "farmer",
        "village_id": "no-such-village"})
    assert r.status_code == 422  # was FK 500 in production


async def test_jwt_has_no_phone_claim(ctx):
    c = ctx["client"]
    r = await c.post("/api/v1/auth/register", json={
        "name": "Tok", "phone": "9876543266", "password": "secret6", "role": "farmer"})
    payload = pyjwt.decode(r.json()["access_token"], options={"verify_signature": False})
    assert "phone" not in payload and payload["sub"]


async def test_shop_patch_cannot_self_approve(ctx):
    c = ctx["client"]
    h = await login(c, "9000000031", "shop")
    r = await c.post("/api/v1/shops/register", headers=h, json={
        "name": "New Shop", "authorisation_no": "X-1",
        "authorisation_expiry": "2027-03-31", "upi_id": "new@okbank"})
    assert r.status_code == 201 and r.json()["status"] == "pending"
    r = await c.patch("/api/v1/shops/me", headers=h, json={"status": "approved", "is_open": True})
    assert r.json()["status"] == "pending"  # mass-assignment ignored


async def test_shop_register_bad_expiry_and_google_phone_null(ctx, monkeypatch):
    c = ctx["client"]
    h = await login(c, "9000000032", "shop")
    r = await c.post("/api/v1/shops/register", headers=h, json={
        "name": "Bad Date", "authorisation_expiry": "31-03-2027"})
    assert r.status_code == 422  # was ValueError 500
    # Google-only shop user has phone=None: register must not 500 on NOT NULL.
    monkeypatch.setattr(settings, "google_client_ids", "test-client-id")
    claims = {"sub": "g-shop-1", "email": "shop@example.com",
              "email_verified": "true", "name": "Google Shop", "aud": "test-client-id"}
    async def fake_verify(token):
        return claims
    monkeypatch.setattr(routes, "verify_google_id_token", fake_verify)
    r = await c.post("/api/v1/auth/google", json={"id_token": "t", "role": "shop"})
    gh = {"Authorization": f"Bearer {r.json()['access_token']}"}
    r = await c.post("/api/v1/shops/register", headers=gh, json={
        "name": "Google Shop", "authorisation_no": "G-1",
        "authorisation_expiry": "2027-03-31", "upi_id": "googleshop@okbank"})
    assert r.status_code == 201, r.text
    assert r.json()["phone"] == ""


async def test_deleted_google_account_not_resurrected(ctx, monkeypatch):
    c = ctx["client"]
    monkeypatch.setattr(settings, "google_client_ids", "test-client-id")
    claims = {"sub": "g-del-1", "email": "del@example.com",
              "email_verified": "true", "name": "Del", "aud": "test-client-id"}
    async def fake_verify(token):
        if token != "good":
            raise GoogleAuthError("bad")
        return claims
    monkeypatch.setattr(routes, "verify_google_id_token", fake_verify)
    r = await c.post("/api/v1/auth/google", json={"id_token": "good", "role": "farmer"})
    h = {"Authorization": f"Bearer {r.json()['access_token']}"}
    assert (await c.delete("/api/v1/me", headers=h)).status_code == 200
    r2 = await c.post("/api/v1/auth/google", json={"id_token": "good", "role": "farmer"})
    # Fresh account (identities were cleared), not the deleted one revived.
    assert r2.status_code == 200
    assert r2.json()["user"]["id"] != r.json()["user"]["id"]


async def test_otp_sms_failure_leaves_no_live_code(ctx, monkeypatch):
    c = ctx["client"]
    monkeypatch.setattr(settings, "app_env", "production")  # SMS unconfigured
    r = await c.post("/api/v1/auth/otp/request", json={"phone": "9876543255"})
    assert r.status_code == 502
    r = await c.post("/api/v1/auth/otp/verify", json={
        "phone": "9876543255", "code": "123456", "role": "farmer"})
    assert r.status_code == 401 and "No OTP" in r.text


async def test_render_dev_mode_refused(monkeypatch):
    monkeypatch.setenv("RENDER", "true")
    with pytest.raises(RuntimeError):
        Settings(app_env="development").validate()


# ---- Uploads ----
async def test_upload_type_and_token_purpose(ctx, farmer):
    c = ctx["client"]
    r = await c.post("/api/v1/uploads", headers=farmer,
                     json={"filename": "x.html", "content_type": "text/html"})
    assert r.status_code == 422
    r = await c.post("/api/v1/uploads", headers=farmer,
                     json={"filename": "bill.jpg", "content_type": "image/jpeg"})
    up = r.json()
    # Download token must not work as an upload (overwrite) token.
    dl_token = up["file_url"].split("token=")[1]
    r = await c.put(up["upload_url"].split("?")[0] + f"?token={dl_token}", content=b"x")
    assert r.status_code == 403
    assert (await c.put(up["upload_url"], content=b"")).status_code == 422
    assert (await c.put(up["upload_url"], content=image_bytes())).status_code == 200
    got = await c.get(up["file_url"])
    assert got.status_code == 200
    assert "attachment" in got.headers.get("content-disposition", "")


async def test_upload_download_filename_header_is_safe(ctx, farmer):
    """#211: raw filename in Content-Disposition 500s on non-Latin names
    (headers are latin-1) and lets quotes/newlines/paths into the header."""
    from urllib.parse import quote
    c = ctx["client"]
    cases = [
        ("లైసెన్స్.jpg", "filename*=UTF-8''" + quote("లైసెన్స్.jpg", safe="")),
        ('a"b\nc.jpg', None),
        ("../../etc/passwd.jpg", None),
        ("bill.jpg", 'filename="bill.jpg"'),
    ]
    for filename, expect in cases:
        r = await c.post("/api/v1/uploads", headers=farmer,
                         json={"filename": filename, "content_type": "image/jpeg"})
        assert r.status_code == 200, (filename, r.text)
        up = r.json()
        assert (await c.put(up["upload_url"], content=image_bytes())).status_code == 200
        got = await c.get(up["file_url"])
        assert got.status_code == 200, (filename, got.status_code)
        disp = got.headers.get("content-disposition", "")
        assert disp.startswith("attachment;"), (filename, disp)
        assert "\n" not in disp and ".." not in disp, (filename, disp)
        # The quoted ASCII fallback must be a single well-formed token.
        fallback = disp.split('filename="', 1)[1].split('"', 1)[0]
        assert fallback and all(32 < ord(ch) < 127 for ch in fallback), (filename, disp)
        if expect:
            assert expect in disp, (filename, disp)


# ---- Rating aggregate ----
async def test_rate_updates_shop_rating(ctx, farmer, shop):
    c = ctx["client"]
    o = await make_order(c, farmer, "pickup")
    await c.post(f"/api/v1/orders/{o['id']}/accept", headers=shop)
    await c.post(f"/api/v1/orders/{o['id']}/pay", headers=farmer, json={"method": "cash"})
    await c.post(f"/api/v1/orders/{o['id']}/confirm-payment", headers=shop)
    await c.post(f"/api/v1/orders/{o['id']}/ready", headers=shop, json={})
    await c.post(f"/api/v1/orders/{o['id']}/collect", headers=shop, json={"code": o["pickup_code"]})
    await c.post(f"/api/v1/orders/{o['id']}/rate", headers=farmer, json={"stars": 2})
    shop_row = (await c.get("/api/v1/shops/s1")).json()
    assert shop_row["rating"] == 2.0


async def test_upload_type_aliases_are_normalised(ctx, farmer):
    # #31: pickers may report image/heif or image/jpg; store the canonical type.
    c = ctx["client"]
    payloads = {"image/heic": b"\x00\x00\x00\x18ftypheicbytes",
                "image/jpeg": image_bytes("JPEG"),
                "image/png": image_bytes("PNG")}
    for reported, stored in (("image/heif", "image/heic"), ("image/jpg", "image/jpeg"), ("IMAGE/PNG", "image/png")):
        r = await c.post("/api/v1/uploads", headers=farmer,
                         json={"filename": "licence", "content_type": reported})
        assert r.status_code == 200, (reported, r.text)
        up = r.json()
        assert (await c.put(up["upload_url"], content=payloads[stored])).status_code == 200
        got = await c.get(up["file_url"])
        assert got.headers["content-type"].startswith(stored)
    r = await c.post("/api/v1/uploads", headers=farmer,
                     json={"filename": "x.svg", "content_type": "image/svg+xml"})
    assert r.status_code == 422


async def test_upload_bytes_must_match_declared_type(ctx, farmer):
    # #177: declared type is a client claim; bytes must prove it.
    c = ctx["client"]
    good = {"image/jpeg": image_bytes("JPEG"), "image/png": image_bytes("PNG"),
            "image/webp": image_bytes("WEBP"),
            "image/heic": b"\x00\x00\x00\x18ftypmif1x",
            "application/pdf": b"%PDF-1.7 x"}
    for ctype, payload in good.items():
        r = await c.post("/api/v1/uploads", headers=farmer,
                         json={"filename": "doc", "content_type": ctype})
        up = r.json()
        # HTML labelled as this type is rejected and nothing is stored.
        bad = await c.put(up["upload_url"], content=b"<html><script>1</script>")
        assert bad.status_code == 422, (ctype, bad.text)
        assert (await c.get(up["file_url"])).status_code == 404
        # A different allowed type's bytes are also a mismatch.
        other = next(p for t, p in good.items() if t != ctype)
        assert (await c.put(up["upload_url"], content=other)).status_code == 422
        # Too-short content cannot prove the type.
        assert (await c.put(up["upload_url"], content=payload[:2])).status_code == 422
        assert (await c.put(up["upload_url"], content=payload)).status_code == 200
        assert (await c.get(up["file_url"])).content == payload


async def test_unrated_shops_show_no_rating(ctx, farmer, shop):
    """#105: no shop starts with a rating no farmer gave."""
    import importlib.util, pathlib
    from sqlalchemy import text
    from app.models import Shop
    c = ctx["client"]
    h = await login(c, "9000000035", "shop")
    r = await c.post("/api/v1/shops/register", headers=h, json={
        "name": "Fresh Shop", "authorisation_no": "X-9",
        "authorisation_expiry": "2027-03-31", "upi_id": "fresh@okbank"})
    assert r.status_code == 201 and r.json()["rating"] == 0
    assert (await c.get("/api/v1/shops/s1")).json()["rating"] == 0
    # The data migration resets old 4.5 defaults but keeps real averages.
    o = await make_order(c, farmer, "pickup")
    await c.post(f"/api/v1/orders/{o['id']}/accept", headers=shop)
    await c.post(f"/api/v1/orders/{o['id']}/pay", headers=farmer, json={"method": "cash"})
    await c.post(f"/api/v1/orders/{o['id']}/confirm-payment", headers=shop)
    await c.post(f"/api/v1/orders/{o['id']}/ready", headers=shop, json={})
    await c.post(f"/api/v1/orders/{o['id']}/collect", headers=shop, json={"code": o["pickup_code"]})
    await c.post(f"/api/v1/orders/{o['id']}/rate", headers=farmer, json={"stars": 3})
    path = pathlib.Path(__file__).parents[1] / "alembic" / "versions" / "0014_shop_rating_unrated_zero.py"
    spec = importlib.util.spec_from_file_location("m0014", path); mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    async with ctx["maker"]() as s:
        fresh = (await s.execute(select(Shop).where(Shop.name == "Fresh Shop"))).scalar_one()
        fresh.rating = 4.5  # as an older registration would have it
        fresh_id = fresh.id
        await s.commit()
        await s.execute(text(mod.RESET_UNRATED)); await s.commit()
        s.expire_all()
        assert (await s.get(Shop, fresh_id)).rating == 0
        assert (await s.get(Shop, "s1")).rating == 3.0


async def test_admin_product_patch_explicit_nulls(ctx, admin):
    # Only mrp_paise is nullable (null = MRP TBC); explicit nulls for the
    # NOT NULL fields must be ignored, not setattr -> IntegrityError 500.
    c = ctx["client"]
    before = (await c.get("/api/v1/products/p7")).json()
    r = await c.patch("/api/v1/admin/products/p7", headers=admin, json={
        "weight_kg": None, "subsidised": None, "category": None,
        "availability_only": None, "mrp_paise": None})
    assert r.status_code == 200, r.text
    assert r.json()["mrp_paise"] is None  # clearing MRP to TBC still works
    assert r.json()["weight_kg"] == before["weight_kg"]
    assert r.json()["subsidised"] == before["subsidised"]
    assert r.json()["category"] == before["category"]
    assert r.json()["availability_only"] == before["availability_only"]


@pytest.mark.asyncio
async def test_reject_reason_stripped(ctx, farmer, shop):
    """#217: whitespace-only reject reason must not reach the farmer as a
    truthy-but-blank explanation; a real reason is stored stripped."""
    c = ctx["client"]
    o = await make_order(c, farmer, "pickup")
    r = await c.post(f"/api/v1/orders/{o['id']}/reject", headers=shop,
                     json={"reason": "   "})
    assert r.status_code == 200, r.text
    assert r.json()["state"] == "rejected"
    assert r.json()["reject_reason"] == ""
    o2 = await make_order(c, farmer, "pickup")
    r = await c.post(f"/api/v1/orders/{o2['id']}/reject", headers=shop,
                     json={"reason": "  out of stock today  "})
    assert r.status_code == 200, r.text
    assert r.json()["reject_reason"] == "out of stock today"
