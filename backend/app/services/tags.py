"""Etiquetas de los movimientos: validar las que llegan y dejar puestas exactamente esas."""
from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.movement import Movement
from app.models.tag import MovementTag, Tag


async def owned_tag_ids(db: AsyncSession, user_id, tag_ids: list[int]) -> list[int]:
    """Las etiquetas pedidas, sin repetir y en orden; 400 si alguna no es del usuario."""
    wanted = list(dict.fromkeys(int(t) for t in tag_ids))
    if not wanted:
        return []
    found = set((await db.execute(
        select(Tag.id).where(Tag.id.in_(wanted), Tag.user_id == user_id)
    )).scalars().all())
    if len(found) != len(wanted):
        raise HTTPException(400, "Etiqueta no válida")
    return wanted


def current_tag_ids(mv: Movement) -> list[int]:
    # Sin tocar la relación si no está cargada (en async no se puede cargar al vuelo)
    return [link.tag_id for link in mv.__dict__.get("tag_links", [])]


def set_tags(mv: Movement, tag_ids: list[int]) -> None:
    """Deja en el movimiento exactamente estas etiquetas (ya validadas)."""
    keep = [link for link in mv.tag_links if link.tag_id in tag_ids]
    have = {link.tag_id for link in keep}
    mv.tag_links = keep + [MovementTag(tag_id=t) for t in tag_ids if t not in have]


async def apply_tags(db: AsyncSession, user_id, mv: Movement, tag_ids: list[int]) -> None:
    set_tags(mv, await owned_tag_ids(db, user_id, tag_ids))
