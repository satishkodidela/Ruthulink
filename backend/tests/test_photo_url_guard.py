"""Bill photo / shop document URLs must be our own signed upload links
(#231) — same own_file_url guard as handover/loading/report/licence photos.
Arbitrary external URLs would be loaded by the farmer's app (bill) or by
admin during licence approval (document), bypassing upload checks."""
import pytest
from pydantic import ValidationError

from app.schemas import ReadyIn, ShopClaim, ShopRegister
from tests.test_shop_claim import CLAIM, add_directory_shop, new_shop_user

EVIL = "https://evil.example/x.png"
OWN = "/api/v1/files/abc-123?token=deadbeef"


def test_bill_and_document_urls_must_be_our_uploads():
    with pytest.raises(ValidationError):
        ReadyIn(bill_photo_url=EVIL)
    with pytest.raises(ValidationError):
        ShopRegister(name="Shop", document_url=EVIL)
    with pytest.raises(ValidationError):
        ShopClaim(**CLAIM, document_url=EVIL)
    # Legitimate signed upload URLs and omitted/empty values still work.
    assert ReadyIn(bill_photo_url=OWN).bill_photo_url == OWN
    assert ShopRegister(name="Shop", document_url=OWN).document_url == OWN
    assert ShopClaim(**CLAIM, document_url="").document_url is None
    assert ReadyIn().bill_photo_url is None


async def test_claim_with_external_document_url_422(ctx):
    c = ctx["client"]
    sid = await add_directory_shop(ctx, "rl-test-doc")
    h = await new_shop_user(c, "9876500099")
    r = await c.post(f"/api/v1/shops/{sid}/claim", headers=h,
                     json={**CLAIM, "document_url": EVIL})
    assert r.status_code == 422, r.text
