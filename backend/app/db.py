from sqlalchemy import event
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine, AsyncSession
from sqlalchemy.orm import DeclarativeBase
from .config import settings

class Base(DeclarativeBase):
    pass

def make_engine(url=None):
    url = url or settings.database_url
    # Hosts (Render/Railway/Heroku) hand out postgres:// sync URLs.
    if url.startswith("postgres://"):
        url = "postgresql+asyncpg://" + url[len("postgres://"):]
    elif url.startswith("postgresql://"):
        url = "postgresql+asyncpg://" + url[len("postgresql://"):]
    # Neon URLs carry channel_binding/sslmode params asyncpg rejects.
    if "asyncpg" in url and "?" in url:
        from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit
        parts = urlsplit(url)
        q = [(k, v) for k, v in parse_qsl(parts.query)
             if k not in ("channel_binding", "sslmode")]
        url = urlunsplit(parts._replace(query=urlencode(q)))
    kwargs = {}
    if "asyncpg" in url:
        kwargs["connect_args"] = {"ssl": True}
        # Neon closes idle connections and restarts for maintenance. Check a
        # pooled connection before using it, so the next request does not
        # fail on a dead one (#841).
        kwargs["pool_pre_ping"] = True
    if url.startswith("sqlite"):
        kwargs["connect_args"] = {"timeout": 30}
    engine = create_async_engine(url, **kwargs)
    if url.startswith("sqlite"):
        @event.listens_for(engine.sync_engine, "connect")
        def _pragma(dbapi_conn, _):
            cur = dbapi_conn.cursor()
            cur.execute("PRAGMA journal_mode=WAL")
            cur.execute("PRAGMA busy_timeout=30000")
            cur.execute("PRAGMA foreign_keys=ON")
            cur.close()
    return engine

engine = make_engine()
SessionLocal = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)

async def get_session():
    async with SessionLocal() as s:
        yield s

async def init_db(eng=None):
    from . import models  # noqa
    async with (eng or engine).begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
