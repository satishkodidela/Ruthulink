"""The bag photo beside the price, and the cap it puts on that price (#798)."""
from sqlalchemy import event, select, update

from app import models as m
from .test_bag_photos import API, photo, save, second_shop, upload


async def set_price(c, who, paise, product="p7"):
    return await c.put(f"{API}/shops/me/stock/{product}", headers=who, json={"qty": 9, "price_paise": paise})


async def offer(c, shop_id="s1", product="p7"):
    rows = (await c.get(f"{API}/products/{product}/shops")).json()
    return next((r for r in rows if r["shop"]["id"] == shop_id), None)


async def shelf(c, shop_id="s1", product="p7"):
    rows = (await c.get(f"{API}/shops/{shop_id}/stock")).json()
    return next((r for r in rows if r["product"]["id"] == product), None)


async def test_guest_sees_the_live_photo_with_the_price(ctx, shop):
    c = ctx["client"]
    assert (await offer(c))["stock"]["bagPhoto"] is None
    assert (await shelf(c))["stock"]["bagPhoto"] is None
    saved = (await save(c, shop, (await upload(c, shop, photo(1)))[0])).json()
    for row in (await offer(c), await shelf(c)):
        bag = row["stock"]["bagPhoto"]
        assert (bag["id"], bag["company"], bag["batchNo"], bag["printedPricePaise"]) == (
            saved["id"], "Coromandel International", "B-1042", 180000)
        assert (await c.get(bag["thumbUrl"])).status_code == 200
        # What only the shop should see stays out.
        assert not {"state", "hideReason", "unclear", "created_by"} & set(bag)
        # Fields the released apps read are untouched.
        assert row["stock"]["price_paise"] == row["stock"]["pricePaise"] > 0 and "qty" in row["stock"]
    mine = (await c.get(f"{API}/shops/me/stock", headers=shop)).json()
    assert next(r for r in mine if r["product_id"] == "p7")["bagPhoto"]["id"] == saved["id"]
    assert (await set_price(c, shop, 85000)).json()["bagPhoto"]["id"] == saved["id"]


async def test_replaced_held_and_hidden_photos_are_not_offered(ctx, shop):
    c = ctx["client"]
    await save(c, shop, (await upload(c, shop, photo(1)))[0])
    new = (await save(c, shop, (await upload(c, shop, photo(2)))[0], batch_no="B-2")).json()
    assert (await offer(c))["stock"]["bagPhoto"]["id"] == new["id"]
    other = await second_shop(ctx)
    assert (await save(c, other, (await upload(c, other, photo(2)))[0])).json()["state"] == "held"
    assert (await offer(c, "s2"))["stock"]["bagPhoto"] is None  # and not shop 1's photo either
    async with ctx["maker"]() as s:
        await s.execute(update(m.BagPhoto).where(m.BagPhoto.id == new["id"]).values(state="hidden")); await s.commit()
    assert (await offer(c))["stock"]["bagPhoto"] is None


async def test_shops_that_cannot_sell_show_nothing(ctx, shop):
    c = ctx["client"]
    await save(c, shop, (await upload(c, shop, photo()))[0])
    from datetime import date
    for change in ({"status": "suspended"}, {"status": "pending"},
                   {"status": "approved", "authorisation_expiry": date(2020, 1, 1)}):
        async with ctx["maker"]() as s:
            await s.execute(update(m.Shop).where(m.Shop.id == "s1").values(**change)); await s.commit()
        assert await offer(c) is None and await shelf(c) is None


async def test_price_cannot_pass_the_printed_price_from_either_side(ctx, shop):
    c = ctx["client"]
    async with ctx["maker"]() as s:
        # No catalogue MRP, like 83 of the 92 real products: only the bag can stop it.
        await s.execute(update(m.Product).where(m.Product.id == "p7").values(mrp_paise=None)); await s.commit()
    assert (await set_price(c, shop, 180001)).status_code == 200
    up, _ = await upload(c, shop, photo())
    r = await save(c, shop, up)  # bag says 180000
    assert r.status_code == 422 and "printed on the bag" in r.json()["detail"]
    assert (await set_price(c, shop, 180000)).status_code == 200
    assert (await save(c, shop, up)).status_code == 201
    r = await set_price(c, shop, 180001)
    assert r.status_code == 422 and "printed on the bag" in r.json()["detail"]
    assert (await set_price(c, shop, 175000)).status_code == 200
    # Another shop's bag doesn't cap this one, nor the other way round.
    other = await second_shop(ctx)
    assert (await set_price(c, other, 190000)).status_code == 200


async def test_known_mrp_still_wins(ctx, shop):
    c = ctx["client"]
    async with ctx["maker"]() as s:
        await s.execute(update(m.Product).where(m.Product.id == "p7").values(mrp_paise=150000)); await s.commit()
    assert (await set_price(c, shop, 150000)).status_code == 200
    assert (await save(c, shop, (await upload(c, shop, photo()))[0])).status_code == 201  # bag says 180000
    assert "MRP" in (await set_price(c, shop, 160000)).json()["detail"]


async def test_query_count_does_not_grow_with_the_list(ctx, shop):
    c = ctx["client"]
    await save(c, shop, (await upload(c, shop, photo()))[0])
    count = [0]
    event.listen(ctx["engine"].sync_engine, "before_cursor_execute", lambda *a: count.__setitem__(0, count[0] + 1))

    async def queries(url):
        count[0] = 0
        assert (await c.get(url)).status_code == 200
        return count[0]

    urls = (f"{API}/products/p7/shops", f"{API}/shops/s1/stock")
    before = [await queries(u) for u in urls]
    from datetime import date
    async with ctx["maker"]() as s:
        owner = (await s.execute(select(m.User.id).where(m.User.role == "shop"))).scalars().first()
        up = (await s.execute(select(m.Upload))).scalars().first()
        for n in range(12):
            s.add(m.Shop(id=f"sx{n}", name=f"Shop {n}", status="approved", authorisation_expiry=date(2099, 1, 1)))
            s.add(m.Product(id=f"px{n}", name=f"Product {n}"))
            await s.flush()
            for sid, pid in ((f"sx{n}", "p7"), ("s1", f"px{n}")):
                extra = m.Upload(owner_id=owner, filename="x.jpg", stored_path=up.stored_path)
                s.add_all([extra, m.ShopStock(shop_id=sid, product_id=pid, qty=1, price_paise=100)]); await s.flush()
                s.add(m.BagPhoto(shop_id=sid, product_id=pid, created_by=owner, front_upload_id=extra.id,
                                 thumb_path="x", source_sha256=f"{sid}{pid}", company="X", printed_price_paise=100))
        await s.commit()
    assert len((await c.get(urls[0])).json()) >= 13
    assert [await queries(u) for u in urls] == before
