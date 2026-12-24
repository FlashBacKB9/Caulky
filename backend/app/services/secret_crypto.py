"""Claves de IA de los usuarios: cifradas en la base y nunca de vuelta al navegador.

Se cifran con una clave derivada de SECRET_KEY, que no está en la base de datos: una copia de
la base no basta para leerlas. Solo se cifran las preferencias secretas; el resto sigue en
claro, para que una copia restaurada con otra SECRET_KEY no pierda la configuración.
"""
import base64
import hashlib

from cryptography.fernet import Fernet, InvalidToken
from sqlalchemy import select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings

_PREFIX = "enc:v1:"
# Lo que ve el navegador en lugar de la clave; si lo devuelve al guardar, no se toca nada
MASK = "__CAULKY_SECRET_KEPT__"


def is_secret_key(key: str) -> bool:
    return key.endswith(("_api_key", "_secret", "_password", "_token"))


def _fernet() -> Fernet:
    return Fernet(base64.urlsafe_b64encode(hashlib.sha256(settings.SECRET_KEY.encode()).digest()))


def stored_value(key: str, value: str) -> str:
    """Valor tal y como se guarda en la base."""
    if not value or not is_secret_key(key):
        return value
    return _PREFIX + _fernet().encrypt(value.encode()).decode()


def decrypt(value: str) -> str:
    if not value or not value.startswith(_PREFIX):
        return value
    try:
        return _fernet().decrypt(value[len(_PREFIX):].encode()).decode()
    except (InvalidToken, ValueError):
        return ""   # se cifró con otra SECRET_KEY: es como no tenerla puesta


async def encrypt_existing(db: AsyncSession) -> int:
    """Cifra las que quedaran en claro. Se llama al arrancar; si no hay ninguna, no hace nada."""
    from app.models.user_preference import UserPreference  # noqa: PLC0415 (import circular)
    table = UserPreference.__table__
    # `text` para leer el valor sin descifrar
    rows = (await db.execute(select(table.c.id, table.c.key, text("value")).select_from(table))).all()
    pending = [(i, k, v) for i, k, v in rows if v and is_secret_key(k) and not v.startswith(_PREFIX)]
    for row_id, key, value in pending:
        await db.execute(update(table).where(table.c.id == row_id).values(value=stored_value(key, value)))
    if pending:
        await db.commit()
    return len(pending)
