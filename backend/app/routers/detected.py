from datetime import date

from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.setup import current_active_user
from app.database import get_db
from app.models.account import Account
from app.models.detected import DetectedNotice, DetectionRule
from app.models.movement_type import MovementType
from app.models.user import User
from app.services.detected import (
    _save_draft, app_label, apply_rules, build_pattern, create_draft, draft_from_rule, match_rule, notice_text,
)

router = APIRouter(prefix="/detected", tags=["detected"])


class DetectedNotification(BaseModel):
    """Aviso de pago tal cual lo recogió el móvil."""
    ref: str = Field(min_length=1, max_length=200)
    app: str = Field(max_length=200)
    channel: str = Field("", max_length=200)
    title: str = Field("", max_length=500)
    text: str = Field("", max_length=2000)
    # Fecha del aviso en el móvil (su zona horaria)
    date: date


class DetectedResult(BaseModel):
    status: str  # draft | exists | unknown
    movement_id: int | None = None
    notice_id: int | None = None
    name: str | None = None
    money: float | None = None


@router.post("", response_model=DetectedResult)
async def post_detected(body: DetectedNotification, db: AsyncSession = Depends(get_db), user: User = Depends(current_active_user)):
    status, mv = await create_draft(db, user.id, body.ref, body.app, body.channel, body.title, body.text, body.date)
    await db.commit()
    if isinstance(mv, DetectedNotice):
        return DetectedResult(status="unknown", notice_id=mv.id, name=mv.title or app_label(mv.app),
                              money=float(mv.amount) if mv.amount is not None else None)
    return DetectedResult(status=status, movement_id=mv.id, name=mv.name, money=float(mv.money))


# ── avisos sin reconocer ──────────────────────────────────────────────────────

class NoticeRead(BaseModel):
    id: int
    app: str
    app_label: str
    title: str
    text: str
    day: date
    amount: float | None
    # Lo que se marca para enseñar una regla: «título\ntexto», tal cual lo lee el servidor
    full: str


@router.get("/notices", response_model=list[NoticeRead])
async def list_notices(db: AsyncSession = Depends(get_db), user: User = Depends(current_active_user)):
    rows = (await db.execute(
        select(DetectedNotice).where(DetectedNotice.user_id == user.id, DetectedNotice.status == "pending")
        .order_by(DetectedNotice.day.desc(), DetectedNotice.id.desc())
    )).scalars().all()
    return [NoticeRead(id=n.id, app=n.app, app_label=app_label(n.app), title=n.title, text=n.text, day=n.day,
                       amount=float(n.amount) if n.amount is not None else None,
                       full=notice_text(n.title, n.text)) for n in rows]


async def _notice(db: AsyncSession, user: User, notice_id: int) -> DetectedNotice:
    n = await db.get(DetectedNotice, notice_id)
    if not n or n.user_id != user.id:
        raise HTTPException(404, "Aviso no encontrado")
    return n


class Piece(BaseModel):
    text: str = Field(max_length=2600)
    kind: Literal["text", "amount", "name", "any"]


class AssignBody(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    amount: float = Field(gt=0)
    date: date
    account_id: int | None = None
    movement_type_id: int | None = None
    # Para aprender: el aviso en trozos (deben dar justo «título\ntexto»)
    learn: bool = False
    pieces: list[Piece] = []


class AssignResult(BaseModel):
    movement_id: int
    rule_id: int | None = None
    # Otros avisos pendientes que la regla nueva ya ha sabido leer
    also: int = 0


@router.post("/notices/{notice_id}/assign", response_model=AssignResult)
async def assign_notice(notice_id: int, body: AssignBody, db: AsyncSession = Depends(get_db),
                        user: User = Depends(current_active_user)):
    n = await _notice(db, user, notice_id)
    if n.status != "pending":
        raise HTTPException(409, "Este aviso ya está resuelto")
    if body.account_id is not None:
        acc = await db.get(Account, body.account_id)
        if not acc or acc.user_id != user.id:
            raise HTTPException(422, "Cuenta no válida")
    if body.movement_type_id is not None:
        mt = await db.get(MovementType, body.movement_type_id)
        if not mt or mt.user_id != user.id:
            raise HTTPException(422, "Tipo no válido")

    rule = None
    if body.learn:
        pieces = [(p.text, p.kind) for p in body.pieces]
        if "".join(t for t, _ in pieces) != notice_text(n.title, n.text):
            raise HTTPException(422, "Los trozos marcados no coinciden con el aviso")
        try:
            pattern = build_pattern(pieces)
        except ValueError as e:
            raise HTTPException(422, str(e))
        if not match_rule(pattern, n.title, n.text):
            raise HTTPException(422, "No he sabido sacar una regla de lo marcado")
        has_name = any(k == "name" for _, k in pieces)
        rule = DetectionRule(app=n.app, pattern=pattern, sample=notice_text(n.title, n.text),
                             name=None if has_name else body.name.strip(), account_id=body.account_id,
                             movement_type_id=body.movement_type_id, user_id=user.id)
        db.add(rule)
        await db.flush()

    mv = await _save_draft(db, user.id, n.ref, body.name.strip(), round(body.amount, 2), body.date,
                           body.account_id, body.movement_type_id,
                           [f"Aviso de {app_label(n.app)} asignado a mano"])
    n.status, n.movement_id = "done", mv.id

    also = 0
    if rule is not None:
        others = (await db.execute(
            select(DetectedNotice).where(DetectedNotice.user_id == user.id, DetectedNotice.status == "pending",
                                         DetectedNotice.app == n.app, DetectedNotice.id != n.id)
        )).scalars().all()
        for o in others:
            got = await apply_rules(db, user.id, o.app, o.title, o.text)
            if got:
                r, name, amount = got
                m = await draft_from_rule(db, user.id, o.ref, o.app, r, name, amount, o.day)
                o.status, o.movement_id = "done", m.id
                also += 1
    await db.commit()
    return AssignResult(movement_id=mv.id, rule_id=rule.id if rule else None, also=also)


@router.post("/notices/{notice_id}/dismiss", status_code=204)
async def dismiss_notice(notice_id: int, db: AsyncSession = Depends(get_db), user: User = Depends(current_active_user)):
    n = await _notice(db, user, notice_id)
    n.status = "dismissed"
    await db.commit()


# ── reglas aprendidas ─────────────────────────────────────────────────────────

class RuleRead(BaseModel):
    id: int
    app: str
    app_label: str
    sample: str
    name: str | None
    account_id: int | None
    movement_type_id: int | None


@router.get("/rules", response_model=list[RuleRead])
async def list_rules(db: AsyncSession = Depends(get_db), user: User = Depends(current_active_user)):
    rows = (await db.execute(
        select(DetectionRule).where(DetectionRule.user_id == user.id).order_by(DetectionRule.id.desc())
    )).scalars().all()
    return [RuleRead(id=r.id, app=r.app, app_label=app_label(r.app), sample=r.sample, name=r.name,
                     account_id=r.account_id, movement_type_id=r.movement_type_id) for r in rows]


@router.delete("/rules/{rule_id}", status_code=204)
async def delete_rule(rule_id: int, db: AsyncSession = Depends(get_db), user: User = Depends(current_active_user)):
    r = await db.get(DetectionRule, rule_id)
    if not r or r.user_id != user.id:
        raise HTTPException(404, "Regla no encontrada")
    await db.delete(r)
    await db.commit()
