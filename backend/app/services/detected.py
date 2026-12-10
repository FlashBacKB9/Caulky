"""Gastos detectados en las notificaciones del móvil (APK de Android).

La APK manda tal cual los avisos de pago de Google Wallet y de la app de ING. Aquí se entienden
(importe, comercio, tarjeta o cuenta), se decide la cuenta y el tipo y se crea un movimiento en
borrador: `draft=True` y `no_count=True`, así no cuenta en ningún saldo ni estadística hasta que
el usuario lo confirma en la lista de movimientos (ver `update_movement`).
"""
import re
import unicodedata
import uuid
from dataclasses import dataclass
from datetime import date, timedelta

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.account import Account
from app.models.movement import Movement
from app.models.real_account import RealAccount
from app.services.audit import write_log
from app.services.credit import CREDIT_CATEGORY, apply_card_bank_date

WALLET_PKG = "com.google.android.apps.walletnfcrel"
ING_PKG = "www.ingdirect.nativeframe"

_AMOUNT = r"(\d{1,3}(?:\.\d{3})*,\d{2}|\d+,\d{2})"
# «12,50 € con ING Crédito ••1234»
# «8,40 € con Uso»: con el apodo que se le puso a la tarjeta en Wallet, sin dígitos
_WALLET_RE = re.compile(rf"^-?\s*{_AMOUNT}\s*(?:€|EUR)\s+con\s+(.+?)(?:\s*[•·*.]{{1,4}}\s*(\d{{4}}))?\s*$", re.I)
# «Tu recibo de PayPal Europe S.a.r.l. et Cie S.C.A por importe de 12,34 ha sido cargado en tu cuenta terminada en 5678»
_ING_RECIBO_RE = re.compile(
    rf"recibo de (.+?) por importe de {_AMOUNT}\s*(?:€|EUR)?\s+ha sido cargado en tu cuenta terminada en (\d{{4}})", re.I)
# «¡Enhorabuena! 🍾 Has recibido un Bizum de 22.00 EUR de Ana P.L. por Cumple Luis.»
# (ING escribe aquí el importe con punto decimal). El de enviados sigue el mismo patrón con «a».
_BIZUM_AMOUNT = r"(\d{1,3}(?:\.\d{3})*,\d{2}|\d+[.,]\d{2})"
_ING_BIZUM_RE = re.compile(
    rf"has (recibido|enviado) un bizum de {_BIZUM_AMOUNT}\s*(?:€|EUR)\s+(?:de|a)\s+(.+?)(?:\s+por\s+(.+?))?\s*\.?\s*$",
    re.I | re.S)


_LEGAL_SUFFIX = re.compile(r"(?:[\s,]+(?:S\.?\s?A\.?\s?U|S\.?\s?L\.?\s?U|S\.?\s?A|S\.?\s?L|S\.?\s?C\.?\s?A|S\.?\s?COOP|SARL|S\.a\.r\.l|GMBH|LTD|INC|B\.?V)\.?)+$", re.I)


@dataclass
class ParsedExpense:
    source: str          # 'wallet' | 'ing-recibo' | 'ing-bizum'
    merchant: str        # nombre del movimiento
    amount: float        # siempre positivo
    last4: str           # de la tarjeta (via 'card') o de la cuenta (via 'account'); '' en 'bank'
    via: str             # 'card' | 'account' | 'bank' (solo se sabe el banco: card_label)
    card_label: str | None = None  # «ING Crédito» / «ING»
    income: bool = False  # Bizum recibido
    detail: str | None = None  # «Bizum de Ana P.L.»


def parse_amount(s: str) -> float:
    """«1.234,56» → 1234.56; «22.00» (punto decimal) → 22.0"""
    if "," not in s and re.fullmatch(r"\d+\.\d{2}", s):
        return float(s)
    return float(s.replace(".", "").replace(",", "."))


def clean_merchant(s: str) -> str:
    """«BAR PACO'S» → «Bar Paco's»; PayPal Europe S.a.r.l… → PayPal"""
    t = re.sub(r"\s+", " ", s).strip()
    if "paypal" in t.lower():
        return "PayPal"
    # Sin la forma jurídica: «Vodafone Espana S.A.U.» → «Vodafone Espana»
    t = _LEGAL_SUFFIX.sub("", t).strip(" ,.") or t
    if t != t.upper():
        return t
    return re.sub(r"(^|[\s\-/(.])(\w)", lambda m: m.group(1) + m.group(2).upper(), t.lower())


def parse_notification(app: str, channel: str, title: str, text: str) -> ParsedExpense | None:
    """Gasto que describe la notificación, o None si no es un aviso de pago conocido."""
    text = (text or "").replace(" ", " ").strip()
    title = (title or "").strip()
    if app == WALLET_PKG:
        if not (channel or "").startswith("tapandpay.transactions"):
            return None
        m = _WALLET_RE.match(text)
        if not m or not title:
            return None
        return ParsedExpense("wallet", clean_merchant(title), parse_amount(m.group(1)), m.group(3) or "", "card",
                             m.group(2).strip())
    if app == ING_PKG:
        m = _ING_RECIBO_RE.search(text)
        if m:
            return ParsedExpense("ing-recibo", clean_merchant(m.group(1)), parse_amount(m.group(2)), m.group(3), "account")
        m = _ING_BIZUM_RE.search(text)
        if m:
            received = m.group(1).lower() == "recibido"
            who = m.group(3).strip()
            concept = (m.group(4) or "").strip(" .")
            detail = f"Bizum {'de' if received else 'a'} {who}"
            return ParsedExpense("ing-bizum", concept or detail, parse_amount(m.group(2)), "", "bank", "ING",
                                 income=received, detail=detail)
        return None
    return None


def name_key(s: str) -> str:
    """Para comparar nombres: sin tildes, mayúsculas ni signos."""
    s = unicodedata.normalize("NFD", s)
    s = "".join(c for c in s if unicodedata.category(c) != "Mn").lower()
    return re.sub(r"[^a-z0-9]+", " ", s).strip()


def _digits(s: str | None) -> str:
    return re.sub(r"\D", "", s or "")


def _card_list(acc: Account) -> list[str]:
    return [p.strip() for p in (acc.card_digits or "").split(",") if p.strip()]


async def resolve_account(db: AsyncSession, user_id: uuid.UUID, p: ParsedExpense) -> tuple[int | None, bool]:
    """(cuenta, segura). Segura = por los dígitos guardados en la cuenta o por el número de cuenta."""
    from app.routers.real_accounts import _cards_by_real_account  # evita import circular

    accounts = (await db.execute(select(Account).where(Account.user_id == user_id))).scalars().all()
    by_id = {a.id: a for a in accounts}
    reals = (await db.execute(select(RealAccount).where(RealAccount.user_id == user_id))).scalars().all()

    def pick(ids: list[int]) -> int | None:
        valid = [i for i in dict.fromkeys(ids) if i in by_id]
        if not valid:
            return None
        return next((i for i in valid if by_id[i].is_main), valid[0])

    if p.via == "account":
        ras = [r for r in reals if _digits(r.account_number).endswith(p.last4)]
        acc = pick([a.id for r in ras for a in r.linked_accounts])
        return acc, acc is not None and len(ras) == 1

    if p.last4:
        with_card = [a.id for a in accounts if p.last4 in _card_list(a)]
        if len(with_card) == 1:
            return with_card[0], True

    # Por el nombre de la cuenta: la tarjeta «Uso» de Wallet → cuenta «De Uso»
    label_key = name_key(p.card_label or "")
    if label_key:
        by_name = [a.id for a in accounts if re.search(rf"\b{re.escape(label_key)}\b", name_key(a.name))]
        if len(by_name) == 1:
            return by_name[0], False

    # Sin dígitos guardados: por el nombre de la tarjeta («ING Crédito»)
    label = (p.card_label or "").lower()

    def entity_in_label(r: RealAccount) -> bool:
        first = (r.entity_name or "").lower().split()
        return bool(first) and len(first[0]) >= 2 and re.search(rf"\b{re.escape(first[0])}\b", label) is not None

    entity = [r for r in reals if entity_in_label(r)]
    credit = [a.id for a in accounts if a.category == CREDIT_CATEGORY]
    if re.search(r"cr[eé]dito", label):
        cards = await _cards_by_real_account(db, _UserRef(user_id))
        from_entity = [i for r in entity for i in cards.get(r.id, []) if i in credit]
        ids = list(dict.fromkeys(from_entity or credit))
        return (ids[0] if len(ids) == 1 else None), False
    return pick([a.id for r in entity for a in r.linked_accounts]), False


@dataclass
class _UserRef:
    """Lo único que `_cards_by_real_account` usa del usuario."""
    id: uuid.UUID


async def suggest_type(db: AsyncSession, user_id: uuid.UUID, merchant: str) -> int | None:
    """Tipo del último movimiento (confirmado) con ese nombre."""
    key = name_key(merchant)
    rows = (await db.execute(
        select(Movement.name, Movement.movement_type_id)
        .where(Movement.user_id == user_id, Movement.draft == False, Movement.movement_type_id.is_not(None))  # noqa: E712
        .order_by(Movement.date.desc(), Movement.id.desc())
    )).all()
    return next((t for n, t in rows if name_key(n) == key), None)


async def income_type(db: AsyncSession, user_id: uuid.UUID, suggested: int | None) -> int | None:
    """Tipo de ingreso: el sugerido si es de «Ingreso»; si no, uno que diga «Bizum» o el más usado."""
    from sqlalchemy import func
    from app.models.income_expense_group import IncomeExpenseGroup
    from app.models.movement_type import MovementType

    types = (await db.execute(
        select(MovementType.id, MovementType.name)
        .join(IncomeExpenseGroup, MovementType.income_expense_group_id == IncomeExpenseGroup.id)
        .where(IncomeExpenseGroup.user_id == user_id, IncomeExpenseGroup.name == "Ingreso")
    )).all()
    ids = {t for t, _ in types}
    if suggested in ids:
        return suggested
    bizum = [t for t, n in types if "bizum" in name_key(n)]
    if bizum:
        return bizum[0]
    if not ids:
        return None
    used = (await db.execute(
        select(Movement.movement_type_id, func.count())
        .where(Movement.user_id == user_id, Movement.movement_type_id.in_(ids))
        .group_by(Movement.movement_type_id).order_by(func.count().desc())
    )).first()
    return used[0] if used else None


async def find_duplicate(db: AsyncSession, user_id: uuid.UUID, amount: float, day: date) -> Movement | None:
    """Un movimiento ya apuntado con el mismo importe y fecha cercana (±2 días)."""
    rows = (await db.execute(
        select(Movement).where(
            Movement.user_id == user_id, Movement.draft == False, Movement.is_transfer == False,  # noqa: E712
            Movement.date >= day - timedelta(days=2), Movement.date <= day + timedelta(days=2),
        )
    )).scalars().all()
    return next((m for m in rows if abs(abs(float(m.money)) - amount) < 0.005), None)


async def create_draft(db: AsyncSession, user_id: uuid.UUID, ref: str, app: str, channel: str,
                       title: str, text: str, day: date) -> tuple[str, Movement | None]:
    """
    Crea el borrador de una notificación. Devuelve ('draft', mov), ('exists', mov) si ya se
    mandó antes o ('ignored', None) si no es un aviso de pago conocido.
    """
    existing = (await db.execute(
        select(Movement).where(Movement.user_id == user_id, Movement.source_ref == ref)
    )).scalars().first()
    if existing:
        return "exists", existing

    p = parse_notification(app, channel, title, text)
    if p is None:
        return "ignored", None

    account_id, sure = await resolve_account(db, user_id, p)
    type_id = await suggest_type(db, user_id, p.merchant)
    if type_id is None and p.detail:
        type_id = await suggest_type(db, user_id, p.detail)
    if p.income:
        type_id = await income_type(db, user_id, type_id)
    dup = await find_duplicate(db, user_id, p.amount, day)

    notes = ["Detectado en un aviso de " + ("Google Wallet" if p.source == "wallet" else "ING")]
    if p.via == "card":
        notes.append(f"{p.card_label or 'Tarjeta'} ••{p.last4}" if p.last4 else f"tarjeta «{p.card_label}»")
    elif p.via == "account":
        notes.append(f"cuenta ••{p.last4}")
    if p.detail and p.detail != p.merchant:
        notes.append(p.detail)
    if p.income and type_id is None:
        notes.append("ponle un tipo de ingreso al confirmarlo")
    if account_id is None:
        notes.append("sin cuenta: elígela al confirmarlo")
    elif not sure and p.via == "card" and p.last4:
        notes.append(f"cuenta deducida: guarda ••{p.last4} en la cuenta para que sea segura")
    if dup:
        notes.append(f"¿ya apuntado? «{dup.name}» del {dup.date.strftime('%d/%m')} por el mismo importe")

    mv = Movement(
        name=p.merchant, money=p.amount, date=day, bank_date=day,
        movement_type_id=type_id, account_id=account_id,
        paid=True, no_count=True, draft=True, source_ref=ref,
        notes=" · ".join(notes), user_id=user_id, splits=[], huchas=[],
    )
    await apply_card_bank_date(db, mv)
    db.add(mv)
    await db.flush()
    await write_log(user_id, "movement", mv.id, "create",
                    f"Borrador de {'ingreso' if p.income else 'gasto'} detectado: {mv.name} {p.amount:.2f}€ ({day})")
    return "draft", mv
