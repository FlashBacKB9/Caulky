"""Sesiones anulables, contraseña mínima, claves de IA cifradas y ficheros que no se ejecutan."""
import itertools
import uuid
from contextlib import asynccontextmanager

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy import text, update

from app.auth import sessions
from app.database import get_db
from app.main import app
from app.models.auth_session import AuthSession
from app.models.user_preference import UserPreference
from app.routers import files as files_router
from app.services.safe_response import is_inline_safe
from app.services.secret_crypto import MASK, encrypt_existing

_ips = itertools.count(1)


def _anon():
    return AsyncClient(transport=ASGITransport(app=app), base_url="http://test",
                       headers={"X-Real-IP": f"10.9.0.{next(_ips)}"})


async def _login(c, creds):
    r = await c.post("/api/auth/login", data={"username": creds["email"], "password": creds["password"]})
    assert r.status_code == 204, r.text


@pytest.fixture
def session_db(db):
    @asynccontextmanager
    async def _same():
        yield db
    return _same


@pytest_asyncio.fixture
async def users(db):
    async def _get_db():
        yield db
    app.dependency_overrides[get_db] = _get_db
    creds = {"email": f"{uuid.uuid4().hex}@example.com", "password": "una-clave-larga"}
    async with _anon() as c:
        r = await c.post("/api/auth/register", json={**creds, "password": "corta"})
        assert r.status_code == 400
        assert (await c.post("/api/auth/register", json=creds)).status_code == 201
        await _login(c, creds)
        yield c, creds
    app.dependency_overrides.clear()


def _cookie(c):
    return {name: value for name, value in c.cookies.items()}


async def test_logout_kills_a_copied_cookie(users):
    c, _ = users
    copy = _cookie(c)
    async with _anon() as thief:
        assert (await thief.get("/api/users/me", cookies=copy)).status_code == 200
        assert (await c.post("/api/auth/logout")).status_code == 204
        assert (await thief.get("/api/users/me", cookies=copy)).status_code == 401


async def test_changing_password_needs_the_current_one_and_closes_other_sessions(users):
    c, creds = users
    async with _anon() as other:
        await _login(other, creds)
        r = await c.patch("/api/users/me", json={"password": "otra-clave-larga"})
        assert r.status_code == 400
        r = await c.patch("/api/users/me", json={"email": "robado@example.com"})
        assert r.status_code == 400
        r = await c.patch("/api/users/me", json={"password": "corta", "current_password": creds["password"]})
        assert r.status_code == 400
        assert (await other.get("/api/users/me")).status_code == 200
        r = await c.patch("/api/users/me", json={"password": "otra-clave-larga",
                                                 "current_password": creds["password"]})
        assert r.status_code == 200, r.text
        assert (await c.get("/api/users/me")).status_code == 200      # la que cambia sigue
        assert (await other.get("/api/users/me")).status_code == 401  # las demás, fuera


async def test_session_expires_unused_and_by_age(users, session_db):
    c, _ = users
    now = sessions._now()
    # Solo esta sesión: la base de los tests puede tener las de otros
    mine = update(AuthSession).where(AuthSession.token_hash == sessions.hash_token(next(iter(_cookie(c).values()))))
    for values in ({"last_used_at": now - sessions.IDLE}, {"last_used_at": now, "created_at": now - sessions.MAX_AGE}):
        async with session_db() as db:
            await db.execute(mine.values(last_used_at=now, created_at=now))
            await db.commit()
        assert (await c.get("/api/users/me")).status_code == 200
        async with session_db() as db:
            await db.execute(mine.values(**values))
            await db.commit()
        assert (await c.get("/api/users/me")).status_code == 401


def test_empty_secret_key_is_generated(monkeypatch, tmp_path):
    from app import config
    monkeypatch.setattr(config, "_SECRET_FILE", tmp_path / ".secret_key")
    first = config.Settings(SECRET_KEY="").SECRET_KEY
    assert len(first) == 64
    assert config.Settings(SECRET_KEY="").SECRET_KEY == first


def test_only_known_types_are_shown_inline():
    for ok in ("image/png", "application/pdf", "video/mp4", "text/plain; charset=utf-8", "application/json"):
        assert is_inline_safe(ok)
    for bad in ("text/html", "TEXT/HTML; charset=utf-8", "image/svg+xml", "application/xhtml+xml", "text/xml", "image/png,text/html"):
        assert not is_inline_safe(bad)


async def test_demo_stays_open_to_everyone(users):
    async with _anon() as anon:
        r = await anon.post("/api/demo/setup")
        assert r.status_code == 200, r.text
        await _login(anon, r.json())
        assert (await anon.get("/api/users/me")).status_code == 200


async def test_ai_keys_are_encrypted_and_never_returned(users, db):
    c, _ = users
    r = await c.put("/api/preferences/gemini_api_key", json={"value": "clave-falsa"})
    assert r.json()["value"] == MASK
    assert (await c.get("/api/preferences")).json()["gemini_api_key"] == MASK
    raw = (await db.execute(text("SELECT value FROM user_preferences WHERE key = 'gemini_api_key'"))).scalar_one()
    assert raw.startswith("enc:v1:") and "clave-falsa" not in raw
    # Reenviar la máscara no pisa la clave, y el servidor la sigue leyendo
    await c.put("/api/preferences/gemini_api_key", json={"value": MASK})
    db.expire_all()
    pref = (await db.execute(UserPreference.__table__.select())).mappings().one()
    assert pref["value"] == "clave-falsa"


async def test_backup_leaves_ai_keys_out_and_restoring_keeps_them(users, db):
    c, _ = users
    await c.put("/api/preferences/gemini_api_key", json={"value": "clave-falsa"})
    await c.put("/api/preferences/theme", json={"value": "dark"})
    copy = (await c.get("/api/backup/export")).json()
    assert copy["db"]["preferences"] == {"theme": "dark"}
    r = await c.post("/api/backup/restore", json={**copy, "restore_groups": False, "restore_accounts": False,
                     "restore_types": False, "restore_movements": False, "restore_investments": False,
                     "restore_templates": False, "restore_preferences": True})
    assert r.status_code == 204, r.text
    assert (await c.get("/api/preferences")).json() == {"theme": "dark", "gemini_api_key": MASK}


async def test_keys_saved_by_old_versions_get_encrypted(db, user):
    await db.execute(UserPreference.__table__.insert().values(user_id=user.id, key="mistral_api_key", value="vieja"))
    await db.execute(UserPreference.__table__.insert().values(user_id=user.id, key="theme", value="dark"))
    await db.commit()
    assert await encrypt_existing(db) == 1
    assert await encrypt_existing(db) == 0
    raw = dict((await db.execute(text("SELECT key, value FROM user_preferences"))).all())
    assert raw["mistral_api_key"].startswith("enc:v1:") and raw["theme"] == "dark"


async def test_uploaded_html_ticket_is_downloaded_and_size_is_limited(users, monkeypatch):
    c, _ = users
    r = await c.post("/api/tickets/analyze", files={"file": ("x.html", b"<script>1</script>", "text/html")})
    r = await c.get(f"/api/tickets/{r.json()['id']}/file")
    assert r.headers["content-disposition"].startswith("attachment")
    assert "sandbox" in r.headers["content-security-policy"]
    monkeypatch.setattr(files_router, "MAX_FILE_BYTES", 3)
    r = await c.post("/api/tickets/analyze", files={"file": ("x.jpg", b"1234", "image/jpeg")})
    assert r.status_code == 413
