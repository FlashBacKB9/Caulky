import asyncio
from contextlib import asynccontextmanager
from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse
from fastapi.middleware.cors import CORSMiddleware
from starlette.middleware.base import BaseHTTPMiddleware
from app.routers import income_expense_groups, movement_types, movements, stats, files, accounts, import_excel, backup, investments, admin, templates, preferences, audit_log, tickets, real_accounts, demo, api_keys, db_backups, detected, tags
from app.auth.setup import fastapi_users, auth_backend
from app.auth.schemas import UserRead, UserCreate, UserUpdate
from app.config import settings
from app.database import AsyncSessionLocal, engine, get_db
from app.models.app_setting import AppSetting
from app.models.audit_log import AuditLog
from app.auth.login_guard import LoginGuardMiddleware
from app.services.safe_response import SafeResponseMiddleware
from app.services.secret_crypto import encrypt_existing
from app.services.admin import ensure_admin, registration_open


@asynccontextmanager
async def lifespan(_app: FastAPI):
    async with engine.begin() as conn:
        await conn.run_sync(AuditLog.__table__.create, checkfirst=True)
        await conn.run_sync(AppSetting.__table__.create, checkfirst=True)
    # Instalaciones anteriores no tenían administrador: se nombra al primer usuario real
    async with AsyncSessionLocal() as db:
        await ensure_admin(db)
    # Claves de IA guardadas en claro por versiones anteriores
    async with AsyncSessionLocal() as db:
        await encrypt_existing(db)
    # Historial: los datos para deshacer se guardan 90 días
    from app.services.audit import purge_old
    try:
        async with AsyncSessionLocal() as db:
            await purge_old(db)
    except Exception as exc:  # una base sin la migración aplicada no debe impedir arrancar
        print(f"[audit] purge_old failed: {ascii(exc)}", flush=True)
    price_task = asyncio.create_task(_pending_prices_loop())
    yield
    price_task.cancel()


async def _pending_prices_loop():
    """Precio estimado de Yahoo para las compras de fondos pendientes: al arrancar y cada 12 h.
    Las compras confirmadas con el bróker no se tocan."""
    from app.routers.investments import fill_pending_prices
    await asyncio.sleep(30)
    while True:
        try:
            async with AsyncSessionLocal() as db:
                n = await fill_pending_prices(db)
            if n:
                print(f"[investments] {n} compra(s) pendiente(s) con precio estimado", flush=True)
        except Exception as exc:
            print(f"[investments] fill_pending_prices failed: {ascii(exc)}", flush=True)
        await asyncio.sleep(12 * 3600)


async def require_registration_open(db=Depends(get_db)):
    if not await registration_open(db):
        raise HTTPException(status_code=403, detail="El registro de cuentas nuevas está cerrado")


# Docs bajo /api: es lo único que el proxy (nginx / Vite) manda al backend, y /docs es una ruta de la SPA
app = FastAPI(title="Caulky API", version="2.0.0", lifespan=lifespan,
              docs_url="/api/docs", redoc_url=None, openapi_url="/api/openapi.json")


class NoCacheMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next):
        response = await call_next(request)
        if request.method == "GET":
            response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate"
        return response


class ApiKeyScopeMiddleware(BaseHTTPMiddleware):
    """Una clave API no puede tocar la cuenta de usuario (contraseña, email, login).

    Esos routers vienen de fastapi-users y aceptan cualquier backend, así que el
    corte se hace aquí por ruta.
    """
    BLOCKED = ("/api/auth", "/api/users")

    async def dispatch(self, request: Request, call_next):
        if (request.headers.get("authorization", "").lower().startswith("bearer ")
                and request.url.path.startswith(self.BLOCKED)):
            return JSONResponse({"detail": "Not allowed with an API key"}, status_code=403)
        return await call_next(request)


app.add_middleware(NoCacheMiddleware)
app.add_middleware(SafeResponseMiddleware)
app.add_middleware(ApiKeyScopeMiddleware)
app.add_middleware(LoginGuardMiddleware)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins_list,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# ── Auth routes ────────────────────────────────────────────────────────────────
app.include_router(
    fastapi_users.get_auth_router(auth_backend),
    prefix="/api/auth",
    tags=["auth"],
)
app.include_router(
    fastapi_users.get_register_router(UserRead, UserCreate),
    prefix="/api/auth",
    tags=["auth"],
    dependencies=[Depends(require_registration_open)],
)
app.include_router(
    fastapi_users.get_users_router(UserRead, UserUpdate),
    prefix="/api/users",
    tags=["users"],
)

# ── Data routes ────────────────────────────────────────────────────────────────
app.include_router(income_expense_groups.router, prefix="/api")
app.include_router(movement_types.router, prefix="/api")
app.include_router(movements.router, prefix="/api")
app.include_router(stats.router, prefix="/api")
app.include_router(files.router, prefix="/api")
app.include_router(accounts.router, prefix="/api")
app.include_router(import_excel.router, prefix="/api")
app.include_router(backup.router, prefix="/api")
app.include_router(investments.router, prefix="/api")
app.include_router(admin.router, prefix="/api")
app.include_router(templates.router, prefix="/api")
app.include_router(preferences.router, prefix="/api")
app.include_router(audit_log.router, prefix="/api")
app.include_router(tickets.router, prefix="/api")
app.include_router(real_accounts.router, prefix="/api")
app.include_router(demo.router, prefix="/api")
app.include_router(api_keys.router, prefix="/api")
app.include_router(db_backups.router, prefix="/api")
app.include_router(detected.router, prefix="/api")
app.include_router(tags.router, prefix="/api")


@app.get("/health")
async def health():
    return {"status": "ok"}
