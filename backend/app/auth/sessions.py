"""Sesiones guardadas en el servidor.

La cookie lleva un token al azar y la base solo su huella. A diferencia de un JWT, se puede
anular: cerrar sesión borra esa fila (una copia de la cookie deja de valer) y cambiar la
contraseña borra las demás. Caduca a los 7 días sin usarse y, en todo caso, a los 30.
"""
import hashlib
import secrets
from datetime import datetime, timedelta, timezone

from fastapi import Depends
from sqlalchemy import delete, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.models.auth_session import AuthSession
from app.models.user import User

IDLE = timedelta(days=7)
MAX_AGE = timedelta(days=30)
# El último uso se apunta como mucho una vez por hora: no hace falta una escritura por petición
TOUCH_EVERY = timedelta(hours=1)


def _now() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


class SessionStrategy:
    def __init__(self, db: AsyncSession):
        self.db = db

    async def read_token(self, token: str | None, user_manager) -> User | None:
        if not token:
            return None
        row = (await self.db.execute(
            select(AuthSession).where(AuthSession.token_hash == hash_token(token))
        )).scalar_one_or_none()
        now = _now()
        if row is None or row.last_used_at <= now - IDLE or row.created_at <= now - MAX_AGE:
            return None
        user = await self.db.get(User, row.user_id)
        if user is not None and row.last_used_at <= now - TOUCH_EVERY:
            await self.db.execute(
                update(AuthSession).where(AuthSession.id == row.id).values(last_used_at=now)
            )
            await self.db.commit()
        return user

    async def write_token(self, user: User) -> str:
        now = _now()
        await self.db.execute(delete(AuthSession).where(
            or_(AuthSession.last_used_at <= now - IDLE, AuthSession.created_at <= now - MAX_AGE)
        ))
        token = secrets.token_urlsafe(32)
        self.db.add(AuthSession(user_id=user.id, token_hash=hash_token(token),
                                created_at=now, last_used_at=now))
        await self.db.commit()
        return token

    async def destroy_token(self, token: str, user: User) -> None:
        await self.db.execute(delete(AuthSession).where(AuthSession.token_hash == hash_token(token)))
        await self.db.commit()


async def close_sessions(db: AsyncSession, user_id, keep_token: str | None = None) -> None:
    """Cierra las sesiones de un usuario, menos la de `keep_token`."""
    q = delete(AuthSession).where(AuthSession.user_id == user_id)
    if keep_token:
        q = q.where(AuthSession.token_hash != hash_token(keep_token))
    await db.execute(q)
    await db.commit()


def get_session_strategy(db: AsyncSession = Depends(get_db)) -> SessionStrategy:
    return SessionStrategy(db)
