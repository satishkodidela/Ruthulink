"""With REQUIRE_BAG_COMPANY on, a plain name can't be ordered until the shop
has shown which company its bag is (#814)."""
import pytest
from sqlalchemy import update

from app import models as m
from app.config import Settings, settings
from .test_bag_photo_offers import offer, set_price, shelf
from .test_bag_photos import API, photo, save, upload


@pytest.fixture
async def plain(ctx):
    async with ctx["maker"]() as s:
        await s.execute(update(m.Product).where(m.Product.id == "p7").values(manufacturer="")); await s.commit()


@pytest.fixture
def rule(monkeypatch): monkeypatch.setattr(settings, "require_bag_company", True)


async def buy(c, who):
    return await c.post(f"{API}/orders", headers=who, json={
        "shop_id": "s1", "fulfilment": "pickup", "items": [{"product_id": "p7", "qty": 1}]})


async def best(c):
    return next(p for p in (await c.get(f"{API}/products?limit=200")).json() if p["id"] == "p7")["bestPriceShopId"]


def test_off_unless_set(monkeypatch):
    monkeypatch.delenv("REQUIRE_BAG_COMPANY", raising=False)
    assert Settings().require_bag_company is False
    monkeypatch.setenv("REQUIRE_BAG_COMPANY", "1")
    assert Settings().require_bag_company is True


async def test_off_changes_nothing(ctx, farmer, plain):
    c = ctx["client"]
    assert (await offer(c))["stock"]["companyUnknown"] is False
    assert await best(c)
    assert (await buy(c, farmer)).status_code == 201


async def test_on_stops_the_order_until_the_shop_shows_its_bag(ctx, farmer, shop, plain, rule):
    c = ctx["client"]
    for row in (await offer(c), await shelf(c)): assert row["stock"]["companyUnknown"] is True
    mine = (await c.get(f"{API}/shops/me/stock", headers=shop)).json()
    assert next(r for r in mine if r["product_id"] == "p7")["companyUnknown"] is True
    assert (await set_price(c, shop, 85000)).json()["companyUnknown"] is True
    r = await buy(c, farmer)
    assert r.status_code == 422 and "which company" in r.json()["detail"]
    assert await best(c) != "s1"
    b = (await save(c, shop, (await upload(c, shop, photo(1)))[0])).json()
    assert (await offer(c))["stock"]["companyUnknown"] is False
    assert (await buy(c, farmer)).status_code == 201
    async with ctx["maker"]() as s:  # an admin hides it: the company is unknown again
        await s.execute(update(m.BagPhoto).where(m.BagPhoto.id == b["id"]).values(state="hidden")); await s.commit()
    assert (await buy(c, farmer)).status_code == 422


async def test_a_product_with_a_maker_is_never_stopped(ctx, farmer, rule):
    c = ctx["client"]
    async with ctx["maker"]() as s:
        await s.execute(update(m.Product).where(m.Product.id == "p7").values(manufacturer="Coromandel")); await s.commit()
    assert (await offer(c))["stock"]["companyUnknown"] is False
    assert (await buy(c, farmer)).status_code == 201
