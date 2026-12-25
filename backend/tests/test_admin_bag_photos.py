"""The team can see every bag photo and take one away from farmers (#812)."""
from sqlalchemy import event, select

from app import models as m
from .test_bag_photo_offers import offer, set_price
from .test_bag_photos import API, photo, save, second_shop, upload

ADMIN = f"{API}/admin/bag-photos"


async def take(c, who, seed=1, **over):
    r = await save(c, who, (await upload(c, who, photo(seed)))[0], **over)
    assert r.status_code == 201, r.text
    return r.json()


async def hide(c, who, photo_id, **body):
    return await c.post(f"{ADMIN}/{photo_id}/hide", headers=who, json=body or {"reason": "unreadable"})


async def show(c, who, photo_id): return await c.post(f"{ADMIN}/{photo_id}/show", headers=who)


async def test_only_an_admin(ctx, shop, farmer, driver):
    c = ctx["client"]; b = await take(c, shop)
    for who in (shop, farmer, driver, {}):
        want = (401, 403)
        assert (await c.get(ADMIN, headers=who)).status_code in want
        assert (await hide(c, who, b["id"])).status_code in want
        assert (await show(c, who, b["id"])).status_code in want
    assert (await offer(c))["stock"]["bagPhoto"]["id"] == b["id"]


async def test_hiding_takes_it_from_farmers_and_tells_the_shop_why(ctx, shop, admin):
    c = ctx["client"]; b = await take(c, shop)
    assert (await hide(c, admin, b["id"], reason="ugly")).status_code == 422
    assert (await hide(c, admin, b["id"], reason="other", note="  ")).status_code == 422
    assert (await c.post(f"{ADMIN}/{b['id']}/hide", headers=admin, json={})).status_code == 422
    done = await hide(c, admin, b["id"])
    assert (done.json()["state"], done.json()["hideReason"]) == ("hidden", "unreadable")
    assert (await offer(c))["stock"]["bagPhoto"] is None
    assert (await c.get(b["frontUrl"])).status_code == 404
    mine = (await c.get(f"{API}/shops/me/bag-photos", headers=shop)).json()[0]
    assert (mine["state"], mine["hideReason"]) == ("hidden", "unreadable")
    async with ctx["maker"]() as s:
        log = (await s.execute(select(m.AuditLog).where(m.AuditLog.action == "admin.bag_photo_hide"))).scalars().one()
        assert log.entity_id == b["id"] and "unreadable" in log.detail and log.actor_id
        ev = (await s.execute(select(m.OutboxEvent).where(m.OutboxEvent.event_type == "bag_photo.hidden.v1"))).scalars().one()
        assert "shop_bag_hidden" in str(ev.payload)  # sent in the shop's language
    assert (await hide(c, admin, b["id"])).status_code == 409
    assert (await hide(c, admin, "nope")).status_code == 404


async def test_own_words_reach_the_shop(ctx, shop, admin):
    c = ctx["client"]; b = await take(c, shop)
    r = await hide(c, admin, b["id"], reason="other", note=" A person  is in the photo ")
    assert r.json()["hideReason"] == "A person is in the photo"


async def test_list_has_what_helps_to_judge(ctx, shop, admin):
    c = ctx["client"]; b = await take(c, shop, 2); other = await second_shop(ctx)
    held = await take(c, other, 2)
    rows = (await c.get(ADMIN, headers=admin)).json()
    assert [r["id"] for r in rows] == [held["id"], b["id"]] and rows[0]["state"] == "held"
    first = rows[1]
    assert first["shopName"] and first["productName"] and first["shopPricePaise"] > 0 and first["printedPricePaise"] == 180000
    assert rows[0]["sameAsShops"] == [first["shopName"]] and first["sameAsShops"] == [rows[0]["shopName"]]
    for r in rows: assert (await c.get(r["frontUrl"])).status_code == 200  # held ones too
    assert [r["id"] for r in (await c.get(f"{ADMIN}?check=true", headers=admin)).json()] == [held["id"]]
    assert [r["id"] for r in (await c.get(f"{ADMIN}?limit=1&offset=1", headers=admin)).json()] == [b["id"]]


async def test_queries_do_not_grow_with_the_list(ctx, shop, admin):
    c = ctx["client"]; seen = []
    engine = ctx["maker"].kw["bind"].sync_engine
    def count(conn, cur, sql, *a): seen.append(sql)
    async def cost():
        seen.clear(); event.listen(engine, "before_cursor_execute", count)
        try: await c.get(ADMIN, headers=admin)
        finally: event.remove(engine, "before_cursor_execute", count)
        return len(seen)
    await take(c, shop, 1); one = await cost()
    for seed in (2, 3, 4): await take(c, shop, seed)
    assert await cost() == one


async def test_a_held_photo_can_be_shown_and_replaces_the_live_one(ctx, shop, admin):
    c = ctx["client"]; await take(c, shop, 1); other = await second_shop(ctx)
    old = await take(c, other, 7); held = await take(c, other, 1)
    assert held["state"] == "held" and (await offer(c, "s2"))["stock"]["bagPhoto"]["id"] == old["id"]
    assert (await show(c, admin, old["id"])).status_code == 409  # already live
    r = await show(c, admin, held["id"])
    assert r.status_code == 200 and r.json()["state"] == "live"
    assert (await offer(c, "s2"))["stock"]["bagPhoto"]["id"] == held["id"]
    async with ctx["maker"]() as s: assert (await s.get(m.BagPhoto, old["id"])).state == "replaced"


async def test_an_old_or_too_cheap_photo_cannot_come_back(ctx, shop, admin):
    c = ctx["client"]; b = await take(c, shop, 1)
    await hide(c, admin, b["id"])
    # With no live photo the shop may set any price; the hidden bag says 1,800.
    async with ctx["maker"]() as s:
        p = await s.get(m.Product, "p7"); p.mrp_paise = None; await s.commit()
    assert (await set_price(c, shop, 190000)).status_code == 200
    r = await show(c, admin, b["id"])
    assert r.status_code == 409 and "printed" in r.json()["detail"]
    assert (await set_price(c, shop, 170000)).status_code == 200
    assert (await show(c, admin, b["id"])).json()["hideReason"] is None  # hidden by mistake
    await hide(c, admin, b["id"]); await take(c, shop, 2)
    r = await show(c, admin, b["id"])
    assert r.status_code == 409 and "newer" in r.json()["detail"]
