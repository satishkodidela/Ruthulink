import asyncio, logging, os, time
from collections import defaultdict, deque
from contextlib import asynccontextmanager
from fastapi import Depends, FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession
from .config import settings
from .db import get_session, init_db, SessionLocal
from .routes import router

log = logging.getLogger("rythulink")
_hits = defaultdict(deque)

def client_ip(request: Request) -> str:
    """Behind Render's proxy every request would otherwise share one
    rate-limit bucket (the LB's IP). The proxy appends the real client IP
    last in X-Forwarded-For; earlier entries are client-supplied. Only
    trust it in production / on Render, never for direct local traffic."""
    if not settings.is_dev or os.getenv("RENDER"):
        xff = request.headers.get("x-forwarded-for", "")
        if xff:
            return xff.split(",")[-1].strip() or "unknown"
    return request.client.host if request.client else "unknown"

async def _timeout_loop():
    # No separate worker service is deployed (render.yaml has only the web
    # service), so order deadlines are enforced from here. Single free-tier
    # instance; run_timeouts is idempotent if this ever scales out, but
    # stock release + state change should then move to the worker/Redis.
    from .worker import run_timeouts
    while True:
        await asyncio.sleep(60)
        try:
            async with SessionLocal() as session:
                counts = await run_timeouts(session)
            if any(counts.values()):
                log.info("Timeouts: %s", counts)
        except asyncio.CancelledError:
            raise
        except Exception:
            log.exception("timeout loop failed; retrying in 60s")

@asynccontextmanager
async def lifespan(app):
    settings.validate()
    await init_db()
    from .events import relay_loop
    tasks = [asyncio.create_task(_timeout_loop()),
             asyncio.create_task(relay_loop(SessionLocal))]
    try:
        yield
    finally:
        for task in tasks: task.cancel()

# Interactive docs/OpenAPI are a free endpoint map in production; dev only.
_docs = {} if settings.is_dev else {"openapi_url": None, "docs_url": None, "redoc_url": None}
app = FastAPI(title="RythuLink API", version="1.0.0", lifespan=lifespan, **_docs)
# Farmers are on low-cost phones and slow 3G (#14): JSON lists shrink ~10x
# (shop directory 167 KB -> 13 KB, products 56 KB -> 5 KB). Small bodies are
# left alone.
app.add_middleware(GZipMiddleware, minimum_size=1000)
app.add_middleware(CORSMiddleware,
                   allow_origins=[o.strip() for o in settings.cors_origins.split(",") if o.strip()],
                   allow_credentials=True, allow_methods=["*"], allow_headers=["*"])

@app.exception_handler(RequestValidationError)
async def validation_error(request: Request, exc: RequestValidationError):
    # Consistent error shape: {"detail": "<string>"} everywhere. FastAPI's
    # default detail is a list, which the app client renders as garbage.
    errors = exc.errors()
    first = errors[0] if errors else {}
    loc = ".".join(str(x) for x in first.get("loc", []) if x != "body")
    msg = first.get("msg", "Invalid request")
    return JSONResponse({"detail": f"{loc}: {msg}" if loc else msg}, status_code=422)

def with_security_headers(response: JSONResponse, path: str) -> JSONResponse:
    # API responses carry order codes, phone numbers and live price/stock:
    # never let a browser/intermediary cache store them, never let a
    # response be sniffed as another type or framed. setdefault keeps
    # explicit per-route headers (e.g. upload downloads) authoritative.
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("Referrer-Policy", "no-referrer")
    response.headers.setdefault("X-Frame-Options", "DENY")
    if path.startswith("/api/"):
        response.headers.setdefault("Cache-Control", "no-store")
    return response

@app.exception_handler(Exception)
async def unhandled_error(request: Request, exc: Exception):
    # This handler runs in ServerErrorMiddleware, outside all user
    # middleware (#149), so it must add the headers itself.
    log.exception("Unhandled error on %s %s", request.method, request.url.path)
    return with_security_headers(
        JSONResponse({"detail": "Internal server error"}, status_code=500),
        request.url.path)

@app.middleware("http")
async def rate_limit(request: Request, call_next):
    # Simple in-process rate limiting (per IP, sliding minute).
    ip = client_ip(request)
    now = time.time(); q = _hits[ip]
    while q and q[0] < now - 60: q.popleft()
    if len(q) >= max(settings.rate_limit_per_minute, 10):
        return JSONResponse({"detail": "Rate limit exceeded"}, status_code=429)
    q.append(now)
    if len(_hits) > 10_000:  # bound memory: drop idle buckets
        for k in [k for k, v in _hits.items() if not v or v[-1] < now - 60]:
            del _hits[k]
    return await call_next(request)

# Registered last so it runs outermost (#149): the rate limiter's 429
# response passes through here and gets the headers too.
@app.middleware("http")
async def security_headers(request: Request, call_next):
    return with_security_headers(await call_next(request), request.url.path)

@app.get("/health")
async def health(): return {"status": "ok"}

@app.get("/api/v1/health")
async def health_v1(): return {"status": "ok"}

READY_TIMEOUT_SECONDS = 5

@app.get("/health/ready")
async def ready(session: AsyncSession = Depends(get_session)):
    """For an uptime monitor (#841): 503 when the database does not answer.
    /health must stay a plain "the process is up", because Cloudflare pings
    it to start the container and a slow database must not stop that."""
    try:
        await asyncio.wait_for(session.execute(text("SELECT 1")), READY_TIMEOUT_SECONDS)
    except Exception as e:
        log.error("readiness: database did not answer (%s)", type(e).__name__)
        return JSONResponse({"status": "unavailable", "database": "down"}, status_code=503)
    return {"status": "ok", "database": "ok"}

app.include_router(router)
