"""#233: a stored upload must not be overwritable.

The signed upload token lives 30 days; without a guard the owner could
PUT different bytes after the file was referenced as a licence document
(checked at admin approval), bill photo, or loading/handover proof,
silently swapping the evidence under an unchanged file URL. The app
client always creates a fresh upload and PUTs once, so rejecting a
second PUT breaks no legitimate flow.
"""
from tests.conftest import image_bytes


async def test_stored_upload_cannot_be_overwritten(ctx, farmer):
    c = ctx["client"]
    r = await c.post("/api/v1/uploads", headers=farmer,
                     json={"filename": "licence.jpg", "content_type": "image/jpeg"})
    assert r.status_code == 200, r.text
    up = r.json()
    assert (await c.put(up["upload_url"], content=image_bytes())).status_code == 200
    # Second PUT with different bytes: refused, stored file untouched.
    r2 = await c.put(up["upload_url"], content=b"swapped-licence")
    assert r2.status_code == 409, r2.text
    got = await c.get(up["file_url"])
    assert got.status_code == 200 and got.content == image_bytes()
