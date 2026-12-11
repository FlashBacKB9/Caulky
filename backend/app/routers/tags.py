"""Etiquetas: agrupar movimientos sueltos («Seguro coche», «Cumple David 2026») y ver su
balance: lo gastado, lo que ha vuelto (devoluciones, Bizum) y lo que falta por llegar."""
from datetime import date

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.auth.setup import current_active_user
from app.database import get_db
from app.models.movement import Movement
from app.models.movement_type import MovementType
from app.models.tag import MovementTag, Tag
from app.models.user import User
from app.routers.movements import _enrich
from app.schemas.movement import MovementRead
from app.schemas.tag import TagApply, TagCreate, TagRead, TagUpdate
from app.services.audit import write_log
from app.services.tags import current_tag_ids, owned_tag_ids, set_tags

router = APIRouter(prefix="/tags", tags=["tags"])


def _snap(t: Tag) -> dict:
    return {"name": t.name, "color": t.color}


def _plural(n: int, word: str) -> str:
    return f"{n} {word}" + ("" if n == 1 else "s")


async def _get(db: AsyncSession, user_id, tag_id: int) -> Tag:
    t = (await db.execute(select(Tag).where(Tag.id == tag_id, Tag.user_id == user_id))).scalar_one_or_none()
    if not t:
        raise HTTPException(404, "Etiqueta no encontrada")
    return t


async def _name_taken(db: AsyncSession, user_id, name: str, except_id: int | None = None) -> bool:
    q = select(Tag.id).where(Tag.user_id == user_id, func.lower(Tag.name) == name.lower())
    if except_id is not None:
        q = q.where(Tag.id != except_id)
    return (await db.execute(q)).first() is not None


async def _stats(db: AsyncSession, tags: list[Tag]) -> list[TagRead]:
    out = {t.id: TagRead(id=t.id, name=t.name, color=t.color) for t in tags}
    if not out:
        return []
    today = date.today()
    res = await db.execute(
        select(Movement).where(Movement.id.in_(
            select(MovementTag.movement_id).where(MovementTag.tag_id.in_(list(out)))
        ))
        .options(selectinload(Movement.movement_type).selectinload(MovementType.income_expense_group))
    )
    for mv in res.scalars().all():
        if mv.draft:
            continue
        data = _enrich(mv)
        share = {s.tag_id: s.fraction for s in data.tag_shares}
        pending = mv.no_count or not mv.paid
        day = str(mv.date)
        dist = abs((mv.date - today).days)
        for tid in data.tag_ids:
            r = out.get(tid)
            if r is None:
                continue
            # Con varias etiquetas, solo la parte que le toca a esta
            d = round(data.dinero * share.get(tid, 1.0), 2)
            r.count += 1
            r.first_date = min(r.first_date or day, day)
            r.last_date = max(r.last_date or day, day)
            if r.nearest_days is None or dist < r.nearest_days or (dist == r.nearest_days and day > (r.nearest_date or "")):
                r.nearest_days, r.nearest_date = dist, day
            if pending:
                r.pending += d
                r.pending_count += 1
                continue
            if d < 0:
                r.spent += d
            else:
                r.received += d
            r.total += d
    for r in out.values():
        r.spent, r.received = round(r.spent, 2), round(r.received, 2)
        r.total, r.pending = round(r.total, 2), round(r.pending, 2)
    return [out[t.id] for t in tags]


@router.get("", response_model=list[TagRead])
async def list_tags(db: AsyncSession = Depends(get_db), user: User = Depends(current_active_user)):
    tags = (await db.execute(
        select(Tag).where(Tag.user_id == user.id).order_by(func.lower(Tag.name))
    )).scalars().all()
    return await _stats(db, list(tags))


@router.post("", response_model=TagRead, status_code=201)
async def create_tag(body: TagCreate, db: AsyncSession = Depends(get_db), user: User = Depends(current_active_user)):
    if await _name_taken(db, user.id, body.name):
        raise HTTPException(409, f"Ya hay una etiqueta «{body.name}»")
    t = Tag(name=body.name, color=body.color, user_id=user.id)
    db.add(t)
    await db.flush()
    await write_log(user.id, "tag", t.id, "create", f"Etiqueta creada: {t.name}", after=_snap(t))
    await db.commit()
    return TagRead(id=t.id, name=t.name, color=t.color)


@router.put("/{tag_id}", response_model=TagRead)
async def update_tag(tag_id: int, body: TagUpdate, db: AsyncSession = Depends(get_db), user: User = Depends(current_active_user)):
    t = await _get(db, user.id, tag_id)
    changes = body.model_dump(exclude_unset=True)
    if changes.get("name") is None:
        changes.pop("name", None)
    elif await _name_taken(db, user.id, changes["name"], except_id=t.id):
        raise HTTPException(409, f"Ya hay una etiqueta «{changes['name']}»")
    before = _snap(t)
    for k, v in changes.items():
        setattr(t, k, v)
    await write_log(user.id, "tag", t.id, "update", f"Etiqueta editada: {t.name}", before=before, after=_snap(t))
    await db.commit()
    return (await _stats(db, [t]))[0]


@router.delete("/{tag_id}", status_code=204)
async def delete_tag(tag_id: int, db: AsyncSession = Depends(get_db), user: User = Depends(current_active_user)):
    t = (await db.execute(
        select(Tag).where(Tag.id == tag_id, Tag.user_id == user.id).options(selectinload(Tag.links))
    )).scalar_one_or_none()
    if not t:
        raise HTTPException(404, "Etiqueta no encontrada")
    n = len(t.links)
    await write_log(user.id, "tag", t.id, "delete",
                    f"Etiqueta eliminada: {t.name} (estaba en {_plural(n, 'movimiento')})",
                    before=_snap(t))
    await db.delete(t)
    await db.commit()


@router.post("/apply", response_model=list[MovementRead])
async def apply_tags_bulk(body: TagApply, db: AsyncSession = Depends(get_db), user: User = Depends(current_active_user)):
    """Pone (`add`) y quita (`remove`) etiquetas a varios movimientos de una vez."""
    add = await owned_tag_ids(db, user.id, body.add)
    remove = set(await owned_tag_ids(db, user.id, body.remove))
    ids = list(dict.fromkeys(body.movement_ids))
    opts = selectinload(Movement.movement_type).selectinload(MovementType.income_expense_group)
    res = await db.execute(select(Movement).where(Movement.id.in_(ids), Movement.user_id == user.id).options(opts))
    mvs = {mv.id: mv for mv in res.scalars().all()}
    if len(mvs) != len(ids):
        raise HTTPException(400, "Movimiento no válido")
    changed = 0
    for mv in mvs.values():
        before = current_tag_ids(mv)
        after = [t for t in before if t not in remove] + [t for t in add if t not in before and t not in remove]
        if after != before:
            set_tags(mv, after)
            changed += 1
    if changed:
        names = {t.id: t.name for t in (await db.execute(
            select(Tag).where(Tag.id.in_(list(add) + list(remove)))
        )).scalars().all()}
        parts = []
        if add:
            parts.append("puestas " + ", ".join(f"«{names[t]}»" for t in add))
        if remove:
            parts.append("quitadas " + ", ".join(f"«{names[t]}»" for t in remove))
        await write_log(user.id, "tag", None, "update",
                        f"Etiquetas {' y '.join(parts)} en {_plural(changed, 'movimiento')}")
    await db.commit()
    res = await db.execute(
        select(Movement).where(Movement.id.in_(ids)).options(opts)
        .execution_options(populate_existing=True)
    )
    by_id = {mv.id: mv for mv in res.scalars().all()}
    return [_enrich(by_id[i]) for i in ids]
