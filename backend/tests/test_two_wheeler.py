"""#53 two-wheeler trips: capacity cap + light-order fee rule."""
import pytest
from app.models import FeeRule
from app.services import delivery_fee_paise, vehicle_capacity_error
from tests.conftest import login


def test_capacity_cap():
    assert vehicle_capacity_error("Two-wheeler", 40) is None
    assert vehicle_capacity_error("Two-wheeler", 41)
    assert vehicle_capacity_error("Mini truck", 5000) is None
    assert vehicle_capacity_error("", 5000) is None


def test_light_fee_only_when_admin_set_and_within_limit():
    rule = FeeRule(base_paise=10000, per_km_paise=2000, round_to_paise=1000,
                   light_base_paise=None, light_max_kg=40)
    assert delivery_fee_paise(0, rule, weight_kg=5) == 10000  # unset = no discount
    rule.light_base_paise = 4000
    assert delivery_fee_paise(0, rule, weight_kg=5) == 4000
    assert delivery_fee_paise(0, rule, weight_kg=40) == 4000
    assert delivery_fee_paise(0, rule, weight_kg=41) == 10000
    assert delivery_fee_paise(0, rule) == 10000  # unknown weight = standard
    assert delivery_fee_paise(5, rule, weight_kg=5) == 14000  # per-km still applies


@pytest.mark.asyncio
async def test_driver_register_and_patch_enforce_cap(ctx):
    c = ctx["client"]
    h = await login(c, "9000000091", "driver")
    villages = (await c.get("/api/v1/villages")).json()
    body = {"name": "Bike Driver", "vehicle_type": "Two-wheeler", "capacity_kg": 500,
            "village_id": villages[0]["id"], "vehicle_number": "TS29AB1234",
            "licence_number": "TS2920200001234", "licence_expiry": "2030-03-31",
            "licence_photo_url": "/api/v1/files/0b7c6e2e-1111-4a2b-9c3d-123456789abc?token=1798000000.abcdef0123456789abcdef0123456789"}
    r = await c.post("/api/v1/drivers/register", json=body, headers=h)
    assert r.status_code == 422 and "40kg" in r.text, r.text
    body["capacity_kg"] = 40
    r = await c.post("/api/v1/drivers/register", json=body, headers=h)
    assert r.status_code in (200, 201), r.text
    r = await c.patch("/api/v1/drivers/me", json={"capacity_kg": 100}, headers=h)
    assert r.status_code == 422, r.text
    r = await c.patch("/api/v1/drivers/me",
                      json={"vehicle_type": "Mini truck", "capacity_kg": 100}, headers=h)
    assert r.status_code in (200, 201), r.text


@pytest.mark.asyncio
async def test_admin_light_fee_rule_roundtrip_and_quote(ctx, admin):
    c = ctx["client"]
    r = await c.put("/api/v1/admin/fee-rules", headers=admin, json={
        "base_paise": 10000, "per_km_paise": 2000, "round_to_paise": 1000,
        "light_base_paise": 4000, "light_max_kg": 40})
    assert r.status_code in (200, 201), r.text
    assert r.json()["light_base_paise"] == 4000
    shops = (await c.get("/api/v1/shops/directory?limit=1")).json()
    shop_id = shops[0]["id"]
    light = await c.post("/api/v1/delivery-fee/quote",
                         json={"shop_id": shop_id, "weight_kg": 5})
    heavy = await c.post("/api/v1/delivery-fee/quote",
                         json={"shop_id": shop_id, "weight_kg": 100})
    assert light.json()["fee_paise"] == 4000  # same shop = 0 km
    assert heavy.json()["fee_paise"] == 10000
    # Clearing back to null removes the discount.
    rule_id = r.json()["id"]
    r = await c.patch(f"/api/v1/admin/fee-rules/{rule_id}", headers=admin,
                      json={"light_base_paise": None})
    assert r.status_code == 200 and r.json()["light_base_paise"] is None
    light = await c.post("/api/v1/delivery-fee/quote",
                         json={"shop_id": shop_id, "weight_kg": 5})
    assert light.json()["fee_paise"] == 10000


@pytest.mark.asyncio
async def test_driver_patch_cannot_zero_capacity_or_blank_name(ctx):
    """#197: PATCH must not drop an approved driver below the approval bar
    (admin approve refuses capacity_kg <= 0; register falls back to the
    account name, so a blank PATCH name would show farmers nobody)."""
    c = ctx["client"]
    h = await login(c, "9000000092", "driver")
    villages = (await c.get("/api/v1/villages")).json()
    body = {"name": "Patch Driver", "vehicle_type": "Mini truck", "capacity_kg": 500,
            "village_id": villages[0]["id"], "vehicle_number": "TS29AB5678",
            "licence_number": "TS2920200005678", "licence_expiry": "2030-03-31",
            "licence_photo_url": "/api/v1/files/0b7c6e2e-1111-4a2b-9c3d-123456789abc?token=x"}
    r = await c.post("/api/v1/drivers/register", json=body, headers=h)
    assert r.status_code in (200, 201), r.text
    for bad in ({"capacity_kg": 0}, {"name": ""}, {"name": "   "}):
        r = await c.patch("/api/v1/drivers/me", json=bad, headers=h)
        assert r.status_code == 422, (bad, r.text)
    me = (await c.get("/api/v1/drivers/me", headers=h)).json()
    assert me["capacity_kg"] == 500 and me["name"] == "Patch Driver", me
    # Valid patches still work, and the name is stored stripped.
    r = await c.patch("/api/v1/drivers/me",
                      json={"name": "  Renamed Driver  ", "capacity_kg": 600,
                            "is_online": True}, headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["name"] == "Renamed Driver" and r.json()["capacity_kg"] == 600


def test_capacity_cap_matches_spelling_variants():
    # #193: free-text vehicle_type let spelling variants bypass the cap.
    for variant in ("two-wheeler", "Two Wheeler", " TWO-WHEELER ", "two  wheeler"):
        assert vehicle_capacity_error(variant, 41), variant
        assert vehicle_capacity_error(variant, 40) is None, variant


@pytest.mark.asyncio
async def test_driver_register_and_patch_reject_unknown_vehicle_type(ctx):
    c = ctx["client"]
    h = await login(c, "9000000092", "driver")
    villages = (await c.get("/api/v1/villages")).json()
    body = {"name": "Variant Driver", "vehicle_type": "Bike", "capacity_kg": 5000,
            "village_id": villages[0]["id"], "vehicle_number": "TS29AB1234",
            "licence_number": "TS2920200001234", "licence_expiry": "2030-03-31",
            "licence_photo_url": "/api/v1/files/0b7c6e2e-1111-4a2b-9c3d-123456789abc?token=tok"}
    for bad in ("Bike", "", "two-wheeler"):
        body["vehicle_type"] = bad
        r = await c.post("/api/v1/drivers/register", json=body, headers=h)
        assert r.status_code == 422, (bad, r.text)
    # Variant spelling is normalised to canonical and capped.
    body["vehicle_type"] = "two wheeler"; body["capacity_kg"] = 40
    r = await c.post("/api/v1/drivers/register", json=body, headers=h)
    assert r.status_code in (200, 201), r.text
    assert r.json()["vehicle_type"] == "Two-wheeler"
    r = await c.patch("/api/v1/drivers/me", json={"vehicle_type": "Bike", "capacity_kg": 5000}, headers=h)
    assert r.status_code == 422, r.text
    r = await c.patch("/api/v1/drivers/me", json={"vehicle_type": "MINI TRUCK", "capacity_kg": 500}, headers=h)
    assert r.status_code in (200, 201), r.text
    assert r.json()["vehicle_type"] == "Mini truck"


def test_sanity_caps_for_every_vehicle_type():
    # #775: generous product sanity bounds (not legal limits), mirrored
    # in the delivery app. Inclusive at the cap, rejected above it.
    caps = {"Tractor trolley": 10000, "Mini truck": 5000,
            "Auto rickshaw": 1000, "Pickup van": 2500, "Two-wheeler": 40}
    for vehicle, cap in caps.items():
        assert vehicle_capacity_error(vehicle, cap) is None, vehicle
        assert vehicle_capacity_error(vehicle, cap + 1), vehicle


@pytest.mark.asyncio
async def test_driver_register_rejects_implausible_capacity(ctx):
    # #775: an auto rickshaw declaring 50,000 kg (extra-zero typo) is
    # refused at register, not trusted by trip matching.
    c = ctx["client"]
    h = await login(c, "9000000093", "driver")
    villages = (await c.get("/api/v1/villages")).json()
    body = {"name": "Auto Driver", "vehicle_type": "Auto rickshaw",
            "capacity_kg": 50000, "village_id": villages[0]["id"],
            "vehicle_number": "TS29AB9012",
            "licence_number": "TS2920200009012", "licence_expiry": "2030-03-31",
            "licence_photo_url": "/api/v1/files/0b7c6e2e-1111-4a2b-9c3d-123456789abc?token=1798000000.abcdef0123456789abcdef0123456789"}
    r = await c.post("/api/v1/drivers/register", json=body, headers=h)
    assert r.status_code == 422 and "1000kg" in r.text, r.text
    body["capacity_kg"] = 500
    r = await c.post("/api/v1/drivers/register", json=body, headers=h)
    assert r.status_code in (200, 201), r.text
    r = await c.patch("/api/v1/drivers/me", json={"capacity_kg": 5000}, headers=h)
    assert r.status_code == 422, r.text
