import datetime
import decimal
import logging
import uuid
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select, delete as sa_delete, text
from sqlalchemy.ext.asyncio import AsyncSession
from pydantic import BaseModel

log = logging.getLogger(__name__)

from app.config import settings
from app.database import get_db
from app.models.account import Account
from app.models.income_expense_group import IncomeExpenseGroup
from app.models.investment import InvestmentFund, InvestmentPurchase
from app.models.movement import Movement
from app.models.movement_file import MovementFile
from app.models.movement_split import MovementSplit
from app.models.movement_hucha import MovementHucha
from app.models.hucha_move import HuchaMove
from app.models.tag import MovementTag, Tag
from app.models.movement_type import MovementType
from app.models.real_account import RealAccount, real_account_accounts
from app.models.template import MovementTemplate as TemplateModel
from app.models.user_preference import UserPreference
from app.services.secret_crypto import MASK, is_secret_key, stored_value
from app.auth.setup import current_active_user, current_session_user
from app.models.user import User

router = APIRouter(prefix="/backup", tags=["backup"])

_is_sqlite = settings.DATABASE_URL.startswith("sqlite")


def _clean(obj) -> dict[str, Any]:
    result = {}
    for k, v in obj.__dict__.items():
        if k.startswith("_") or k in ("splits", "huchas", "tag_links"):
            continue
        if isinstance(v, datetime.datetime):
            result[k] = v.isoformat()
        elif isinstance(v, datetime.date):
            result[k] = v.isoformat()
        elif isinstance(v, decimal.Decimal):
            result[k] = float(v)
        elif isinstance(v, uuid.UUID):
            result[k] = str(v)
        else:
            result[k] = v
    return result


def _parse_date(v) -> datetime.date | None:
    if v is None:
        return None
    if isinstance(v, datetime.date):
        return v
    return datetime.date.fromisoformat(v)


class _Remapper:
    """IDs de un backup → IDs de esta base de datos.

    Si la fila se acaba de restaurar, su ID nuevo; si no, el mismo ID solo cuando ya es del
    usuario (restaurar movimientos sin sus tipos, por ejemplo). Cualquier otro ID se descarta:
    un backup manipulado no puede apuntar a filas de otro usuario.
    """
    def __init__(self, db: AsyncSession, uid):
        self.db, self.uid = db, uid
        self._owned: dict[type, set[int]] = {}

    async def __call__(self, model, mapping: dict[int, int], old_id):
        if old_id is None:
            return None
        if old_id in mapping:
            return mapping[old_id]
        if model not in self._owned:
            res = await self.db.execute(select(model.id).where(model.user_id == self.uid))
            self._owned[model] = {r[0] for r in res.all()}
        return old_id if old_id in self._owned[model] else None


async def _fix_sequences(db: AsyncSession) -> None:
    for table, col in [
        ("income_expense_groups", "id"),
        ("accounts", "id"),
        ("movement_types", "id"),
        ("movements", "id"),
        ("investment_funds", "id"),
        ("investment_purchases", "id"),
        ("movement_templates", "id"),
        ("real_accounts", "id"),
    ]:
        await db.execute(text(
            f"SELECT setval(pg_get_serial_sequence('{table}', '{col}'), "  # nosec B608 - tablas y columnas de la lista fija de arriba
            f"GREATEST(1, COALESCE((SELECT MAX({col}) FROM {table}), 1)))"
        ))


@router.get("/export")
async def export_backup(db: AsyncSession = Depends(get_db), user: User = Depends(current_active_user)):
    uid = user.id
    groups    = (await db.execute(select(IncomeExpenseGroup).where(IncomeExpenseGroup.user_id == uid).order_by(IncomeExpenseGroup.id))).scalars().all()
    accounts  = (await db.execute(select(Account).where(Account.user_id == uid).order_by(Account.id))).scalars().all()
    types     = (await db.execute(select(MovementType).where(MovementType.user_id == uid).order_by(MovementType.id))).scalars().all()
    movements = (await db.execute(select(Movement).where(Movement.user_id == uid).order_by(Movement.id))).scalars().all()
    tpls      = (await db.execute(select(TemplateModel).where(TemplateModel.user_id == uid).order_by(TemplateModel.id))).scalars().all()

    mv_ids = [m.id for m in movements]
    inv_funds = (await db.execute(select(InvestmentFund).where(InvestmentFund.user_id == uid).order_by(InvestmentFund.id))).scalars().all()
    inv_purchases = []
    if mv_ids:
        inv_purchases = (await db.execute(
            select(InvestmentPurchase).where(InvestmentPurchase.movement_id.in_(mv_ids)).order_by(InvestmentPurchase.id)
        )).scalars().all()
    prefs = (await db.execute(select(UserPreference).where(UserPreference.user_id == uid))).scalars().all()
    real_accs = (await db.execute(select(RealAccount).where(RealAccount.user_id == uid).order_by(RealAccount.id))).scalars().all()
    hucha_moves = (await db.execute(select(HuchaMove).where(HuchaMove.user_id == uid).order_by(HuchaMove.id))).scalars().all()
    tags = (await db.execute(select(Tag).where(Tag.user_id == uid).order_by(Tag.id))).scalars().all()

    return {
        "version": "2",
        "created_at": datetime.datetime.now().isoformat(),
        "db": {
            "groups":               [_clean(g) for g in groups],
            "accounts":             [_clean(a) for a in accounts],
            "types":                [_clean(t) for t in types],
            "movements": [
                {**_clean(m), "splits": [{"movement_type_id": s.movement_type_id, "money": float(s.money)} for s in m.splits],
                 "huchas": [{"account_id": h.account_id, "money": float(h.money)} for h in m.huchas],
                 "tags": [link.tag_id for link in m.tag_links],
                 # Reparto elegido a mano entre etiquetas (las que se reparten solas no salen)
                 "tag_shares": [
                     {"tag_id": link.tag_id, "movement_type_id": link.movement_type_id,
                      "percent": float(link.percent) if link.percent is not None else None,
                      "amount": float(link.amount) if link.amount is not None else None}
                     for link in m.tag_links
                     if link.percent is not None or link.amount is not None or link.movement_type_id is not None
                 ]}
                for m in movements
            ],
            "investment_funds":     [_clean(f) for f in inv_funds],
            "investment_purchases": [_clean(p) for p in inv_purchases],
            "templates":            [_clean(t) for t in tpls],
            "preferences":          {p.key: p.value for p in prefs if not is_secret_key(p.key)},
            "real_accounts": [
                {"name": r.name, "entity_name": r.entity_name, "account_number": r.account_number,
                 "color": r.color, "linked_account_ids": [a.id for a in r.linked_accounts]}
                for r in real_accs
            ],
            "hucha_moves": [
                {"date": str(h.date), "from_account_id": h.from_account_id, "to_account_id": h.to_account_id,
                 "money": float(h.money), "note": h.note}
                for h in hucha_moves
            ],
            # Las etiquetas van con los movimientos (se restauran con ellos)
            "tags": [{"id": t.id, "name": t.name, "color": t.color} for t in tags],
        },
    }


class RestorePayload(BaseModel):
    version: str
    db: dict[str, Any]
    restore_groups: bool = False
    restore_accounts: bool = False
    restore_types: bool = False
    restore_movements: bool = False
    restore_investments: bool = False
    restore_templates: bool = False
    restore_preferences: bool = False


@router.post("/restore", status_code=204)
async def restore_backup(payload: RestorePayload, db: AsyncSession = Depends(get_db), user: User = Depends(current_active_user)):  # noqa: C901
    uid = user.id
    rg = payload.restore_groups
    ra = payload.restore_accounts
    rt = payload.restore_types
    rm = payload.restore_movements
    ri = payload.restore_investments
    rtp = payload.restore_templates

    try:
        # ── 1. Delete current user's data in FK order ──────────────────────────
        if ri or rm or rt or ra or rg:
            mv_ids_res = await db.execute(select(Movement.id).where(Movement.user_id == uid))
            mv_ids = [r[0] for r in mv_ids_res.all()]
            if mv_ids:
                await db.execute(sa_delete(InvestmentPurchase).where(InvestmentPurchase.movement_id.in_(mv_ids)))
        if ri:
            await db.execute(sa_delete(InvestmentFund).where(InvestmentFund.user_id == uid))
        if rm or rt or ra or rg:
            mv_ids_res2 = await db.execute(select(Movement.id).where(Movement.user_id == uid))
            mv_ids2 = [r[0] for r in mv_ids_res2.all()]
            if mv_ids2:
                await db.execute(sa_delete(MovementFile).where(MovementFile.movement_id.in_(mv_ids2)))
                await db.execute(sa_delete(MovementSplit).where(MovementSplit.movement_id.in_(mv_ids2)))
                await db.execute(sa_delete(MovementHucha).where(MovementHucha.movement_id.in_(mv_ids2)))
                await db.execute(sa_delete(MovementTag).where(MovementTag.movement_id.in_(mv_ids2)))
            await db.execute(sa_delete(Movement).where(Movement.user_id == uid))
        if rm:
            await db.execute(sa_delete(MovementTag).where(MovementTag.tag_id.in_(select(Tag.id).where(Tag.user_id == uid))))
            await db.execute(sa_delete(Tag).where(Tag.user_id == uid))
        if rt or ra or rg:
            await db.execute(sa_delete(MovementType).where(MovementType.user_id == uid))
        if ra or rg:
            # Las cuentas reales cuelgan de las ficticias; SQLite no borra los vínculos en cascada
            ra_ids = select(RealAccount.id).where(RealAccount.user_id == uid)
            await db.execute(sa_delete(real_account_accounts).where(real_account_accounts.c.real_account_id.in_(ra_ids)))
            await db.execute(sa_delete(RealAccount).where(RealAccount.user_id == uid))
            await db.execute(sa_delete(HuchaMove).where(HuchaMove.user_id == uid))
            await db.execute(sa_delete(Account).where(Account.user_id == uid))
        if rg:
            await db.execute(sa_delete(IncomeExpenseGroup).where(IncomeExpenseGroup.user_id == uid))
        await db.flush()

        # ── 2. Insert without original IDs; build old→new maps for FK remapping ─
        # IDs from the backup belong to another DB / user, so we never reuse them.
        # After each batch flush SQLAlchemy populates obj.id with the new PK.

        remap = _Remapper(db, uid)
        group_id_map: dict[int, int] = {}
        account_id_map: dict[int, int] = {}
        type_id_map: dict[int, int] = {}
        movement_id_map: dict[int, int] = {}

        if rg:
            pending = []
            for g in payload.db.get("groups", []):
                obj = IncomeExpenseGroup(**{k: v for k, v in g.items() if k not in ("user_id", "id")}, user_id=uid)
                db.add(obj)
                pending.append((g["id"], obj))
            await db.flush()
            group_id_map = {oid: obj.id for oid, obj in pending}

        if ra:
            pending = []
            for a in payload.db.get("accounts", []):
                d = {k: v for k, v in a.items() if k not in ("user_id", "id")}
                for k in ("value_date", "credit_last_cycle_end"):
                    if k in d:
                        d[k] = _parse_date(d[k])
                obj = Account(**d, user_id=uid)
                db.add(obj)
                pending.append((a["id"], obj))
            await db.flush()
            account_id_map = {oid: obj.id for oid, obj in pending}
            # La cuenta pagadora de una tarjeta apunta a otra cuenta del mismo backup
            for _, obj in pending:
                if obj.credit_pay_account_id is not None:
                    obj.credit_pay_account_id = await remap(Account, account_id_map, obj.credit_pay_account_id)
            # Backups anteriores no traen cuentas reales: entonces se quedan sin ninguna
            for r in payload.db.get("real_accounts") or []:
                real = RealAccount(
                    name=r["name"], entity_name=r["entity_name"], account_number=r.get("account_number"),
                    color=r.get("color") or "#6b7280", user_id=uid,
                )
                db.add(real)
                await db.flush()
                new_ids = [account_id_map[i] for i in r.get("linked_account_ids", []) if i in account_id_map]
                if new_ids:
                    await db.execute(real_account_accounts.insert(), [
                        {"real_account_id": real.id, "account_id": aid} for aid in new_ids
                    ])

        if ra:
            # Dinero movido entre huchas (va con las cuentas, no con los movimientos)
            for h in payload.db.get("hucha_moves") or []:
                src = await remap(Account, account_id_map, h.get("from_account_id"))
                dst = await remap(Account, account_id_map, h.get("to_account_id"))
                if src is not None and dst is not None:
                    db.add(HuchaMove(user_id=uid, date=_parse_date(h.get("date")), from_account_id=src,
                                     to_account_id=dst, money=h["money"], note=h.get("note")))
            await db.flush()

        if rt:
            pending = []
            for t in payload.db.get("types", []):
                d = {k: v for k, v in t.items() if k not in ("user_id", "id")}
                if d.get("income_expense_group_id") is not None:
                    d["income_expense_group_id"] = await remap(IncomeExpenseGroup, group_id_map, d["income_expense_group_id"])
                if d.get("linked_account_id") is not None:
                    d["linked_account_id"] = await remap(Account, account_id_map, d["linked_account_id"])
                obj = MovementType(**d, user_id=uid)
                db.add(obj)
                pending.append((t["id"], obj))
            await db.flush()
            type_id_map = {oid: obj.id for oid, obj in pending}

        if rm:
            # Copias anteriores no traen etiquetas: entonces no queda ninguna
            tag_id_map: dict[int, int] = {}
            for t in payload.db.get("tags") or []:
                tag = Tag(name=str(t["name"])[:80], color=t.get("color"), user_id=uid)
                db.add(tag)
                await db.flush()
                tag_id_map[t["id"]] = tag.id
            pending = []
            _mv_skip = {"user_id", "files", "id", "splits", "huchas", "tags", "tag_links", "tag_shares"}
            for m in payload.db.get("movements", []):
                d = {k: v for k, v in m.items() if k not in _mv_skip}
                split_types = [await remap(MovementType, type_id_map, s["movement_type_id"]) for s in m.get("splits") or []]
                d["splits"] = [
                    MovementSplit(movement_type_id=tid, money=s["money"])
                    for tid, s in zip(split_types, m.get("splits") or []) if tid is not None
                ]
                d["huchas"] = []
                for h in m.get("huchas") or []:
                    hid = await remap(Account, account_id_map, h["account_id"])
                    if hid is not None:
                        d["huchas"].append(MovementHucha(account_id=hid, money=h["money"]))
                shares = {sh["tag_id"]: sh for sh in m.get("tag_shares") or []}
                d["tag_links"] = []
                for tid in dict.fromkeys(m.get("tags") or []):
                    if tid not in tag_id_map:
                        continue
                    sh = shares.get(tid) or {}
                    share_type = sh.get("movement_type_id")
                    if share_type is not None:
                        share_type = await remap(MovementType, type_id_map, share_type)
                    d["tag_links"].append(MovementTag(
                        tag_id=tag_id_map[tid], percent=sh.get("percent"), amount=sh.get("amount"),
                        movement_type_id=share_type,
                    ))
                d["date"]      = _parse_date(d.get("date"))
                d["bank_date"] = _parse_date(d.get("bank_date"))
                for k in ("credit_cycle_end", "credit_cycle_start"):
                    if k in d:
                        d[k] = _parse_date(d[k])
                if d.get("movement_type_id") is not None:
                    d["movement_type_id"] = await remap(MovementType, type_id_map, d["movement_type_id"])
                if d.get("account_id") is not None:
                    d["account_id"] = await remap(Account, account_id_map, d["account_id"])
                if d.get("from_account_id") is not None:
                    d["from_account_id"] = await remap(Account, account_id_map, d["from_account_id"])
                obj = Movement(**d, user_id=uid)
                db.add(obj)
                pending.append((m["id"], obj))
            await db.flush()
            movement_id_map = {oid: obj.id for oid, obj in pending}

        if ri:
            for f in payload.db.get("investment_funds", []):
                d = {k: v for k, v in f.items() if k not in ("user_id", "id")}
                if d.get("movement_type_id") is not None:
                    d["movement_type_id"] = await remap(MovementType, type_id_map, d["movement_type_id"])
                db.add(InvestmentFund(**d, user_id=uid))
            await db.flush()
            for p in payload.db.get("investment_purchases", []):
                d = {k: v for k, v in p.items() if k != "id"}
                d["movement_id"] = await remap(Movement, movement_id_map, d.get("movement_id"))
                if d["movement_id"] is None:
                    continue   # su movimiento no está en el backup ni es del usuario
                db.add(InvestmentPurchase(**d))
            await db.flush()

        if rtp:
            await db.execute(sa_delete(TemplateModel).where(TemplateModel.user_id == uid))
            await db.flush()
            for t in payload.db.get("templates", []):
                d = {k: v for k, v in t.items() if k not in ("user_id", "id")}
                if d.get("movement_type_id") is not None:
                    d["movement_type_id"] = await remap(MovementType, type_id_map, d["movement_type_id"])
                if d.get("account_id") is not None:
                    d["account_id"] = await remap(Account, account_id_map, d["account_id"])
                db.add(TemplateModel(**d, user_id=uid))
            await db.flush()

        if payload.restore_preferences:
            incoming = {k: v for k, v in (payload.db.get("preferences") or {}).items() if v != MASK}
            current = (await db.execute(
                select(UserPreference.id, UserPreference.key).where(UserPreference.user_id == uid)
            )).all()
            # La copia no lleva las claves de IA: las que ya hay se conservan
            stale = [i for i, k in current if k in incoming or not is_secret_key(k)]
            await db.execute(sa_delete(UserPreference).where(UserPreference.id.in_(stale)))
            await db.flush()
            for key, value in incoming.items():
                db.add(UserPreference(user_id=uid, key=key, value=stored_value(key, value)))
            await db.flush()

        await db.commit()

    except Exception as exc:
        await db.rollback()
        log.exception("Restore failed")
        # El detalle queda en el log del servidor; al cliente no se le enseñan las tripas
        raise HTTPException(status_code=422, detail="No se pudo restaurar la copia: el archivo no es válido o está incompleto") from exc


async def _seed_defaults(db: AsyncSession, user_id: uuid.UUID) -> None:
    groups_data = [
        {"name": "Ingreso",       "color": "#22c55e"},
        {"name": "Ahorro",        "color": "#d97706"},
        {"name": "Vivienda",      "color": "#f97316"},
        {"name": "Alimentación",  "color": "#eab308"},
        {"name": "Transporte",    "color": "#8b5cf6"},
        {"name": "Ocio",          "color": "#ec4899"},
        {"name": "Salud",         "color": "#10b981"},
        {"name": "Otros",         "color": "#6b7280"},
    ]
    groups = {}
    for g in groups_data:
        obj = IncomeExpenseGroup(name=g["name"], color=g["color"], user_id=user_id)
        db.add(obj)
        groups[g["name"]] = obj
    await db.flush()

    main_acc    = Account(name="Cuenta principal", color="#3b82f6", icon="wallet",     initial_balance=0, sort_order=0, is_main=True,  user_id=user_id)
    savings_acc = Account(name="Ahorro",           color="#22c55e", icon="piggy-bank", initial_balance=0, sort_order=1, is_main=False, user_id=user_id)
    db.add(main_acc)
    db.add(savings_acc)
    await db.flush()

    types_data = [
        ("Nómina",              "Ingreso",     "Ingreso",      None),
        ("Freelance",           "Ingreso",     "Ingreso",      None),
        ("Otros ingresos",      "Ingreso",     "Ingreso",      None),
        ("Ahorro",              "Ahorro",      "Ahorro",       savings_acc),
        ("Alquiler / Hipoteca", "Vivienda",    "Gasto Casa",   None),
        ("Suministros",         "Vivienda",    "Gasto Casa",   None),
        ("Internet",            "Vivienda",    "Suscripciones", None),
        ("Supermercado",        "Alimentación","Vida Diaria",  None),
        ("Restaurantes",        "Alimentación","Vida Diaria",  None),
        ("Gasolina",            "Transporte",  "Transporte",   None),
        ("Transporte público",  "Transporte",  "Transporte",   None),
        ("Entretenimiento",     "Ocio",        "Entretenimiento", None),
        ("Viajes",              "Ocio",        "Vacaciones",   None),
        ("Suscripciones",       "Ocio",        "Suscripciones", None),
        ("Farmacia",            "Salud",       "Salud",        None),
        ("Médico",              "Salud",       "Salud",        None),
        ("Otros gastos",        "Otros",       "Vida Diaria",  None),
    ]
    for name, group_name, category, linked_acc in types_data:
        db.add(MovementType(
            name=name,
            category=category,
            income_expense_group_id=groups[group_name].id,
            linked_account_id=linked_acc.id if linked_acc else None,
            user_id=user_id,
        ))
    await db.flush()


@router.post("/reset", status_code=204)
async def reset_system(db: AsyncSession = Depends(get_db), user: User = Depends(current_session_user)):
    uid = user.id
    mv_ids_res = await db.execute(select(Movement.id).where(Movement.user_id == uid))
    mv_ids = [r[0] for r in mv_ids_res.all()]
    if mv_ids:
        await db.execute(sa_delete(InvestmentPurchase).where(InvestmentPurchase.movement_id.in_(mv_ids)))
        await db.execute(sa_delete(MovementFile).where(MovementFile.movement_id.in_(mv_ids)))
        await db.execute(sa_delete(MovementSplit).where(MovementSplit.movement_id.in_(mv_ids)))
        await db.execute(sa_delete(MovementHucha).where(MovementHucha.movement_id.in_(mv_ids)))
        await db.execute(sa_delete(MovementTag).where(MovementTag.movement_id.in_(mv_ids)))
    await db.execute(sa_delete(MovementTag).where(MovementTag.tag_id.in_(select(Tag.id).where(Tag.user_id == uid))))
    await db.execute(sa_delete(Tag).where(Tag.user_id == uid))
    await db.execute(sa_delete(InvestmentFund).where(InvestmentFund.user_id == uid))
    await db.execute(sa_delete(Movement).where(Movement.user_id == uid))
    await db.execute(sa_delete(MovementType).where(MovementType.user_id == uid))
    ra_ids = select(RealAccount.id).where(RealAccount.user_id == uid)
    await db.execute(sa_delete(real_account_accounts).where(real_account_accounts.c.real_account_id.in_(ra_ids)))
    await db.execute(sa_delete(RealAccount).where(RealAccount.user_id == uid))
    await db.execute(sa_delete(HuchaMove).where(HuchaMove.user_id == uid))
    await db.execute(sa_delete(Account).where(Account.user_id == uid))
    await db.execute(sa_delete(IncomeExpenseGroup).where(IncomeExpenseGroup.user_id == uid))
    await db.execute(sa_delete(TemplateModel).where(TemplateModel.user_id == uid))
    await db.flush()
    if not _is_sqlite:
        await _fix_sequences(db)
    await _seed_defaults(db, uid)
    if not _is_sqlite:
        await _fix_sequences(db)
    await db.commit()
