import io
import pytest, pytest_asyncio
import httpx
from sqlalchemy.ext.asyncio import create_async_engine, async_sessionmaker, AsyncSession
from app.db import Base, get_session
from app.main import app
from app.seed import seed
from app import models  # noqa

@pytest_asyncio.fixture
async def ctx(tmp_path):
    # In-process rate limiters are module globals: reset them per test so
    # the suite's total logins never trip the per-IP OTP limit.
    from app import main as app_main, routes
    routes._buckets.clear(); routes._code_failures.clear(); routes._login_failures.clear()
    app_main._hits.clear()  # per-IP requests-per-minute middleware
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path}/test.db",
                                 connect_args={"timeout": 30})
    from sqlalchemy import event
    @event.listens_for(engine.sync_engine, "connect")
    def _p(dbapi_conn, _):
        cur = dbapi_conn.cursor(); cur.execute("PRAGMA journal_mode=WAL")
        cur.execute("PRAGMA busy_timeout=30000"); cur.close()
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    maker = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)
    async with maker() as s:
        await seed(s)
    async def override():
        async with maker() as s:
            yield s
    app.dependency_overrides[get_session] = override
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        yield {"client": client, "maker": maker, "engine": engine}
    app.dependency_overrides.clear()
    await engine.dispose()

async def login(client, phone, role):
    r = await client.post("/api/v1/auth/otp/request", json={"phone": phone})
    assert r.status_code == 200, r.text
    code = r.json().get("mock_otp", "123456")
    r = await client.post("/api/v1/auth/otp/verify", json={"phone": phone, "code": code, "role": role})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}"}

@pytest_asyncio.fixture
async def farmer(ctx): return await login(ctx["client"], "9000000020", "farmer")
@pytest_asyncio.fixture
async def shop(ctx): return await login(ctx["client"], "9000000000", "shop")
@pytest_asyncio.fixture
async def driver(ctx): return await login(ctx["client"], "9000000011", "driver")
@pytest_asyncio.fixture
async def admin(ctx): return await login(ctx["client"], "9000000099", "admin")


def image_bytes(fmt="JPEG", size=(800, 600), seed=0):
    """A real decodable image (#656: fake magic bytes no longer store).

    Sharp checkerboard so quality verification passes; ``seed`` shifts the
    pattern so separate uploads are not exact duplicates of each other.
    """
    from PIL import Image, ImageDraw
    img = Image.new("RGB", size, (255, 255, 255))
    d = ImageDraw.Draw(img)
    cell = 20
    for y in range(0, size[1], cell):
        for x in range(0, size[0], cell):
            if (x // cell + y // cell + seed) % 2:
                d.rectangle([x, y, x + cell - 1, y + cell - 1], fill=(0, 0, 0))
    buf = io.BytesIO()
    img.save(buf, fmt)
    return buf.getvalue()
