"""Object storage (#2): SigV4 signing, S3-configured upload/download, and the
unconfigured local fallback."""
import datetime as dt
import hashlib

import httpx
import pytest

from app import storage
from tests.conftest import image_bytes
from app.storage import S3Config, sigv4_headers


S3_ENV = {
    "S3_BUCKET": "rythulink-docs",
    "S3_ACCESS_KEY_ID": "test-key-id",
    "S3_SECRET_ACCESS_KEY": "test-secret",
    "S3_ENDPOINT_URL": "https://acct.r2.cloudflarestorage.com",
    "S3_REGION": "auto",
}


def test_sigv4_matches_aws_documented_example():
    # "GET Object" example from the AWS S3 SigV4 docs (header-based auth).
    headers = sigv4_headers(
        "GET", "https://examplebucket.s3.amazonaws.com/test.txt",
        access_key_id="AKIAIOSFODNN7EXAMPLE",
        secret_access_key="wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
        region="us-east-1", payload_sha256=storage.EMPTY_SHA256,
        headers={"range": "bytes=0-9"},
        now=dt.datetime(2013, 5, 24, tzinfo=dt.timezone.utc),
    )
    assert headers["Authorization"] == (
        "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, "
        "SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, "
        "Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41")
    assert headers["x-amz-date"] == "20130524T000000Z"
    assert "host" not in headers


def test_config_needs_bucket_and_both_keys(monkeypatch):
    for k in S3_ENV: monkeypatch.delenv(k, raising=False)
    assert S3Config.from_env() is None
    monkeypatch.setenv("S3_BUCKET", "b"); monkeypatch.setenv("S3_ACCESS_KEY_ID", "k")
    assert S3Config.from_env() is None  # secret missing -> still local
    monkeypatch.setenv("S3_SECRET_ACCESS_KEY", "s")
    cfg = S3Config.from_env()
    # No endpoint = AWS: never the non-existent s3.auto host (#67).
    assert cfg and cfg.region == "us-east-1" and cfg.endpoint_url == "https://s3.us-east-1.amazonaws.com"
    monkeypatch.setenv("S3_REGION", "auto")
    assert S3Config.from_env().endpoint_url == "https://s3.us-east-1.amazonaws.com"
    monkeypatch.setenv("S3_REGION", "ap-south-1")
    assert S3Config.from_env().endpoint_url == "https://s3.ap-south-1.amazonaws.com"
    monkeypatch.setenv("S3_ENDPOINT_URL", "https://acct.r2.cloudflarestorage.com/")
    monkeypatch.delenv("S3_REGION")
    cfg = S3Config.from_env()
    assert cfg.region == "auto"  # R2 default when an endpoint is set
    assert cfg.object_url("uploads/x/a b.jpg") == \
        "https://acct.r2.cloudflarestorage.com/b/uploads/x/a%20b.jpg"


class FakeBucket:
    def __init__(self, fail=False):
        self.objects: dict[str, tuple[bytes, str]] = {}
        self.requests: list[httpx.Request] = []
        self.fail = fail

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if self.fail:
            return httpx.Response(500)
        assert request.headers["authorization"].startswith("AWS4-HMAC-SHA256 Credential=test-key-id/")
        key = request.url.path
        if request.method == "PUT":
            body = request.content
            assert request.headers["x-amz-content-sha256"] == hashlib.sha256(body).hexdigest()
            self.objects[key] = (body, request.headers.get("content-type", ""))
            return httpx.Response(200)
        if request.method == "GET":
            if key not in self.objects: return httpx.Response(404)
            return httpx.Response(200, content=self.objects[key][0])
        return httpx.Response(405)


@pytest.fixture
def bucket(monkeypatch):
    for k, v in S3_ENV.items(): monkeypatch.setenv(k, v)
    fake = FakeBucket()
    monkeypatch.setattr(storage, "_transport", httpx.MockTransport(fake))
    return fake


@pytest.mark.asyncio
async def test_upload_and_download_go_through_s3(ctx, farmer, bucket, tmp_path, monkeypatch):
    monkeypatch.setattr(storage.settings, "upload_dir", str(tmp_path / "local"))
    c = ctx["client"]
    r = await c.post("/api/v1/uploads", headers=farmer,
                     json={"filename": "licence photo.jpg", "content_type": "image/jpeg"})
    assert r.status_code == 200, r.text
    up = r.json()
    assert up["storage"] == "s3"
    payload = image_bytes()
    r = await c.put(up["upload_url"], content=payload)
    assert r.status_code == 200, r.text
    # Stored in the bucket under uploads/<id>/<safe name>, not on local disk.
    key = f"/rythulink-docs/uploads/{up['id']}/licencephoto.jpg"
    assert bucket.objects[key] == (payload, "image/jpeg")
    assert not (tmp_path / "local").exists()
    r = await c.get(up["file_url"])
    assert r.status_code == 200
    assert r.content == payload
    assert r.headers["content-type"].startswith("image/jpeg")
    assert r.headers["content-disposition"].startswith("attachment")
    assert r.headers["x-content-type-options"] == "nosniff"
    # Token checks still apply before the bucket is touched.
    n = len(bucket.requests)
    assert (await c.get(up["file_url"].split("?")[0] + "?token=bad")).status_code == 403
    assert len(bucket.requests) == n


@pytest.mark.asyncio
async def test_missing_object_is_404_and_outage_is_503(ctx, farmer, bucket, monkeypatch):
    c = ctx["client"]
    up = (await c.post("/api/v1/uploads", headers=farmer,
                       json={"filename": "bill.pdf", "content_type": "application/pdf"})).json()
    assert (await c.put(up["upload_url"], content=b"%PDF-1.7")).status_code == 200
    bucket.objects.clear()
    assert (await c.get(up["file_url"])).status_code == 404
    bucket.fail = True
    assert (await c.get(up["file_url"])).status_code == 503
    up2 = (await c.post("/api/v1/uploads", headers=farmer,
                        json={"filename": "bill2.pdf", "content_type": "application/pdf"})).json()
    r = await c.put(up2["upload_url"], content=b"%PDF-1.7")
    assert r.status_code == 503
    assert "try again" in r.json()["detail"].lower()


@pytest.mark.asyncio
async def test_unconfigured_falls_back_to_local_disk(ctx, farmer, tmp_path, monkeypatch):
    for k in S3_ENV: monkeypatch.delenv(k, raising=False)
    monkeypatch.setattr(storage, "_transport", httpx.MockTransport(
        lambda req: pytest.fail("bucket must not be called when S3 is unset")))
    monkeypatch.setattr(storage.settings, "upload_dir", str(tmp_path / "local"))
    c = ctx["client"]
    up = (await c.post("/api/v1/uploads", headers=farmer,
                       json={"filename": "bill.jpg", "content_type": "image/jpeg"})).json()
    assert up["storage"] == "local-mock"
    payload = image_bytes()
    assert (await c.put(up["upload_url"], content=payload)).status_code == 200
    assert (tmp_path / "local" / f"{up['id']}_bill.jpg").read_bytes() == payload
    r = await c.get(up["file_url"])
    assert r.status_code == 200 and r.content == payload
