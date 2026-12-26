"""/health/ready notices a database that does not answer (#841)."""
import asyncio

import pytest

from app import main
from app.db import get_session, make_engine

pytestmark = pytest.mark.asyncio


class Broken:
    def __init__(self, wait=0): self.wait = wait
    async def execute(self, *_):
        await asyncio.sleep(self.wait)
        raise OSError("connection refused to db.example")


async def test_ok_when_the_database_answers(ctx):
    r = await ctx["client"].get("/health/ready")
    assert (r.status_code, r.json()) == (200, {"status": "ok", "database": "ok"})


@pytest.mark.parametrize("wait", [0, 30])
async def test_503_when_it_is_down_or_hangs(ctx, monkeypatch, wait):
    monkeypatch.setattr(main, "READY_TIMEOUT_SECONDS", 0.05)
    main.app.dependency_overrides[get_session] = lambda: Broken(wait)
    r = await ctx["client"].get("/health/ready")
    assert r.status_code == 503 and "example" not in r.text  # no internals
    # Cloudflare starts the container on this one, so it must not depend on it.
    assert (await ctx["client"].get("/health")).status_code == 200


async def test_postgres_connections_are_checked_before_use():
    engine = make_engine("postgresql://u:p@localhost/x")
    assert engine.sync_engine.pool._pre_ping is True
    await engine.dispose()
