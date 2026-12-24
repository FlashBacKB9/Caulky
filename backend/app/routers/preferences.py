from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from app.database import get_db
from app.models.user_preference import UserPreference
from app.auth.setup import current_active_user
from app.models.user import User
from app.services.secret_crypto import MASK, is_secret_key, stored_value

router = APIRouter(prefix="/preferences", tags=["preferences"])


class PrefValue(BaseModel):
    value: str = Field(max_length=100_000)


@router.get("")
async def get_preferences(
    db: AsyncSession = Depends(get_db),
    user: User = Depends(current_active_user),
):
    result = await db.execute(
        select(UserPreference).where(UserPreference.user_id == user.id)
    )
    prefs = result.scalars().all()
    # Las claves de IA no viajan al navegador: solo que están puestas
    return {p.key: (MASK if is_secret_key(p.key) and p.value else p.value) for p in prefs}


@router.put("/{key}")
async def set_preference(
    key: str,
    body: PrefValue,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(current_active_user),
):
    if is_secret_key(key) and body.value == MASK:
        return {"key": key, "value": MASK}
    value = stored_value(key, body.value)
    result = await db.execute(
        select(UserPreference).where(
            UserPreference.user_id == user.id,
            UserPreference.key == key,
        )
    )
    pref = result.scalar_one_or_none()
    if pref is None:
        pref = UserPreference(user_id=user.id, key=key, value=value)
        db.add(pref)
    else:
        pref.value = value
    await db.commit()
    return {"key": key, "value": MASK if is_secret_key(key) and body.value else body.value}


@router.post("/once/{key}")
async def claim_once(
    key: str,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(current_active_user),
):
    """Algo que se enseña una sola vez por usuario (p. ej. las novedades tras actualizar).

    La primera llamada lo apunta y devuelve `first: true`; las siguientes, desde cualquier
    navegador o móvil, `first: false`. Se apunta al pedirlo, no al cerrarlo, para que otro
    dispositivo abierto después ya no lo enseñe."""
    pref_key = f"once:{key}"[:200]
    exists = (await db.execute(
        select(UserPreference.id).where(UserPreference.user_id == user.id, UserPreference.key == pref_key)
    )).first()
    if exists:
        return {"first": False}
    db.add(UserPreference(user_id=user.id, key=pref_key, value="1"))
    await db.commit()
    return {"first": True}
