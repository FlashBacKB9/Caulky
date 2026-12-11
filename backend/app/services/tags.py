"""Etiquetas de los movimientos: validar las que llegan, dejar puestas exactamente esas y
repartir el movimiento entre ellas."""
from decimal import Decimal

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.movement import Movement
from app.models.tag import MovementTag, Tag
from app.services.splits import split_parts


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


def tag_shares(mv: Movement) -> list[dict]:
    """Parte del movimiento que le toca a cada etiqueta, en orden de etiqueta.

    Cada una: `tag_id`, `fraction` (0–1, lo que cuenta en la etiqueta), `percent`, `amount` y
    `movement_type_id` (lo elegido a mano, o None) y `auto` (si la parte salió sola).

    - Con cantidad exacta, esa cantidad sobre el importe del movimiento.
    - Con porcentaje a mano, ese porcentaje.
    - Con un tipo de la categoría múltiple, lo que pesa ese tipo en el movimiento.
    - Las demás se reparten lo que queda: si quedan tantas como tipos sin usar de la categoría
      múltiple, cada una toma uno, en orden; si no, a partes iguales. Con una sola etiqueta y
      nada elegido, todo el movimiento.
    """
    links = mv.__dict__.get("tag_links", [])
    if not links:
        return []
    parts = split_parts(mv)
    total = sum(m for _, m in parts)
    type_frac: dict[int, float] = {}
    if len(parts) > 1 and total:
        for tid, m in parts:
            if tid is not None:
                type_frac[tid] = type_frac.get(tid, 0.0) + m / total

    out: dict[int, dict] = {}
    used_types: set[int] = set()
    for link in links:
        pct = float(link.percent) if link.percent is not None else None
        amt = float(link.amount) if link.amount is not None else None
        row = {"tag_id": link.tag_id, "percent": pct, "amount": amt, "movement_type_id": None,
               "fraction": None, "auto": False}
        if amt is not None:
            row["percent"] = None
            row["fraction"] = abs(amt) / abs(float(mv.money)) if float(mv.money) else 0.0
        elif pct is not None:
            row["fraction"] = pct / 100
        elif link.movement_type_id in type_frac:
            row["movement_type_id"] = link.movement_type_id
            row["fraction"] = type_frac[link.movement_type_id]
            used_types.add(link.movement_type_id)
        out[link.tag_id] = row

    rest = [r for r in out.values() if r["fraction"] is None]
    if rest:
        remaining = max(0.0, 1.0 - sum(r["fraction"] for r in out.values() if r["fraction"] is not None))
        free_types = [tid for tid in type_frac if tid not in used_types]
        if len(rest) > 1 and len(free_types) == len(rest):
            for r, tid in zip(rest, free_types):
                r["movement_type_id"], r["fraction"], r["auto"] = tid, type_frac[tid], True
        else:
            for r in rest:
                r["fraction"], r["auto"] = remaining / len(rest), True
    return [out[link.tag_id] for link in links]


def apply_tag_shares(mv: Movement, shares: list[dict]) -> None:
    """Guarda lo elegido a mano para cada etiqueta (cantidad, porcentaje o tipo); las que no vienen o
    vienen vacías pasan a repartirse solas. Llamar después de las partes del movimiento."""
    by_tag = {int(s["tag_id"]): s for s in shares}
    types = {tid for tid, _ in split_parts(mv) if tid is not None}
    fixed = 0.0
    total = abs(float(mv.money or 0))
    for link in mv.tag_links:
        s = by_tag.get(link.tag_id) or {}
        amt, pct, tid = s.get("amount"), s.get("percent"), s.get("movement_type_id")
        link.amount = None
        if amt is not None:
            amt = round(abs(float(amt)), 2)
            if amt > total + 0.001:
                raise HTTPException(400, "La cantidad de una etiqueta no puede pasar del importe del movimiento")
            link.amount, link.percent, link.movement_type_id = Decimal(str(amt)), None, None
            fixed += amt / total * 100 if total else 0
        elif pct is not None:
            pct = round(float(pct), 2)
            if not 0 <= pct <= 100:
                raise HTTPException(400, "El porcentaje de una etiqueta va de 0 a 100")
            link.percent, link.movement_type_id = Decimal(str(pct)), None
            fixed += pct
        elif tid is not None:
            if len(types) < 2 or int(tid) not in types:
                raise HTTPException(400, "Ese tipo no está en la categoría múltiple del movimiento")
            link.percent, link.movement_type_id = None, int(tid)
        else:
            link.percent, link.movement_type_id = None, None
    if fixed > 100.001:
        raise HTTPException(400, "Los porcentajes de las etiquetas suman más del 100 %")
