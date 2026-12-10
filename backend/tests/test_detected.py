"""Gastos detectados en avisos del móvil: se entienden, se crean en borrador y se confirman."""
from datetime import date

import pytest
from sqlalchemy import select

from app.models.account import Account
from app.models.income_expense_group import IncomeExpenseGroup
from app.models.movement import Movement
from app.models.movement_type import MovementType
from app.models.real_account import RealAccount, real_account_accounts
from app.routers.accounts import _compute_balances
from app.schemas.account import normalize_card_digits
from app.schemas.movement import MovementUpdate
from app.services.detected import (
    ING_PKG, WALLET_PKG, clean_merchant, create_draft, parse_amount, parse_notification,
)

WALLET_CH = "tapandpay.transactions.low"
DAY = date(2026, 12, 6)


# ── entender los avisos (mismo formato que los reales, números inventados) ─────

def test_parse_wallet():
    p = parse_notification(WALLET_PKG, WALLET_CH, "BURGER SUR", "12,50 € con ING Crédito ••1111")
    assert (p.source, p.merchant, p.amount, p.last4, p.via, p.card_label) == (
        "wallet", "Burger Sur", 12.5, "1111", "card", "ING Crédito")


def test_parse_wallet_thousands():
    p = parse_notification(WALLET_PKG, WALLET_CH, "TIENDA", "1.218,00 € con ING Crédito ••1111")
    assert p.amount == 1218.0


def test_wallet_other_channels_are_not_expenses():
    assert parse_notification(WALLET_PKG, "promotions", "Oferta", "5,00 € con ING Crédito ••1111") is None


def test_parse_ing_receipt():
    p = parse_notification(ING_PKG, "notification_channel_id_ing", "Nuevo cargo de recibo",
                           "Tu recibo de PayPal Europe S.a.r.l. et Cie S.C.A por importe de 12,34 ha sido "
                           "cargado en tu cuenta terminada en 2222")
    assert (p.merchant, p.amount, p.last4, p.via) == ("PayPal", 12.34, "2222", "account")


def test_other_notifications_are_ignored():
    assert parse_notification(ING_PKG, "x", "Bizum", "Has recibido 10,00 €") is None
    assert parse_notification("com.example.shop", WALLET_CH, "X", "8,00 € con ING Crédito ••1111") is None


def test_helpers():
    assert parse_amount("1.234,56") == 1234.56
    assert clean_merchant("JOE'S BAR") == "Joe's Bar"
    assert clean_merchant("Mercadona") == "Mercadona"
    assert clean_merchant("Vodafone Espana S.A.U.") == "Vodafone Espana"
    assert clean_merchant("ENDESA ENERGIA SA") == "Endesa Energia"
    assert clean_merchant("Zara Espana, S.L.") == "Zara Espana"
    assert clean_merchant("SASTRERIA LUNA") == "Sastreria Luna"
    assert normalize_card_digits(" 1111,2222 ;1111") == "1111, 2222"
    with pytest.raises(ValueError):
        normalize_card_digits("12345")


# ── borradores ────────────────────────────────────────────────────────────────

async def _setup(db, user, *, card_digits=None):
    main = Account(name="Corriente", color="#000", icon="wallet", initial_balance=1000,
                   sort_order=0, is_main=True, user_id=user.id)
    card = Account(name="Visa", color="#000", icon="card", initial_balance=0, sort_order=1,
                   is_main=False, category="credito", credit_cutoff_day=25, credit_charge_day=5,
                   credit_pay_account_id=None, card_digits=card_digits, user_id=user.id)
    g = IncomeExpenseGroup(name="Gastos", color="#000", user_id=user.id)
    db.add_all([main, card, g])
    await db.flush()
    card.credit_pay_account_id = main.id
    ra = RealAccount(name="Nómina", entity_name="ING Direct", account_number="ES00 0000 0000 00 0000002222",
                     color="#000", user_id=user.id)
    t = MovementType(name="Restaurantes", category="Ocio", income_expense_group_id=g.id, user_id=user.id)
    db.add_all([ra, t])
    await db.flush()
    await db.execute(real_account_accounts.insert(), [{"real_account_id": ra.id, "account_id": main.id}])
    await db.flush()
    return main, card, t


async def _wallet(db, user, ref="n1", title="BURGER SUR", text="12,50 € con ING Crédito ••1111", day=DAY):
    return await create_draft(db, user.id, ref, WALLET_PKG, WALLET_CH, title, text, day)


@pytest.mark.asyncio
async def test_wallet_draft_with_saved_card(db, user):
    main, card, t = await _setup(db, user, card_digits="1111")
    db.add(Movement(name="Burger Sur", money=9.5, date=date(2026, 11, 20), movement_type_id=t.id,
                    account_id=main.id, paid=True, no_count=False, user_id=user.id))
    await db.flush()

    status, mv = await _wallet(db, user)
    assert status == "draft"
    assert (mv.name, float(mv.money), mv.date, mv.account_id, mv.movement_type_id) == ("Burger Sur", 12.5, DAY, card.id, t.id)
    assert mv.draft and mv.no_count
    # Compra con tarjeta de crédito: sale del banco el día de cargo (corte 25, cargo 5)
    assert mv.bank_date == date(2027, 1, 5)
    assert "deducida" not in mv.notes


@pytest.mark.asyncio
async def test_same_notification_twice_is_one_draft(db, user):
    await _setup(db, user, card_digits="1111")
    s1, m1 = await _wallet(db, user)
    s2, m2 = await _wallet(db, user)
    assert (s1, s2) == ("draft", "exists") and m1.id == m2.id


@pytest.mark.asyncio
async def test_card_without_digits_is_deduced_by_name(db, user):
    _, card, _ = await _setup(db, user)
    status, mv = await _wallet(db, user)
    assert status == "draft" and mv.account_id == card.id
    assert "deducida" in mv.notes


@pytest.mark.asyncio
async def test_ing_receipt_goes_to_account_by_iban(db, user):
    main, _, _ = await _setup(db, user)
    status, mv = await create_draft(
        db, user.id, "n2", ING_PKG, "x", "Nuevo cargo de recibo",
        "Tu recibo de PayPal Europe S.a.r.l. et Cie S.C.A por importe de 7,30 ha sido cargado en tu cuenta terminada en 2222",
        DAY)
    assert status == "draft" and mv.account_id is None and "sin cuenta" not in mv.notes and mv.name == "PayPal" and mv.bank_date == DAY


@pytest.mark.asyncio
async def test_unknown_notification_creates_nothing(db, user):
    await _setup(db, user)
    status, notice = await create_draft(db, user.id, "n3", ING_PKG, "x", "Bizum", "Has recibido 10,00 €", DAY)
    assert status == "unknown" and notice.status == "pending" and float(notice.amount) == 10.0
    # El mismo aviso otra vez: el mismo, sin repetirlo
    status2, again = await create_draft(db, user.id, "n3", ING_PKG, "x", "Bizum", "Has recibido 10,00 €", DAY)
    assert status2 == "unknown" and again.id == notice.id


@pytest.mark.asyncio
async def test_possible_duplicate_is_noted(db, user):
    main, _, _ = await _setup(db, user, card_digits="1111")
    db.add(Movement(name="Hamburguesa", money=12.5, date=date(2026, 12, 5), account_id=main.id,
                    paid=True, no_count=False, user_id=user.id))
    await db.flush()
    _, mv = await _wallet(db, user)
    assert "¿ya apuntado?" in mv.notes and "Hamburguesa" in mv.notes


@pytest.mark.asyncio
async def test_draft_does_not_count_until_confirmed(db, user):
    from app.routers.movements import update_movement

    _, card, _ = await _setup(db, user, card_digits="1111")
    await db.commit()
    _, mv = await _wallet(db, user)
    await db.commit()
    balances = await _compute_balances(db, user.id)
    assert balances[card.id] == 0

    read = await update_movement(mv.id, MovementUpdate(draft=False), db=db, user=user)
    assert read.draft is False and read.no_count is False
    balances = await _compute_balances(db, user.id)
    assert balances[card.id] == -12.5


# ── Bizum de ING ──────────────────────────────────────────────────────────────

BIZUM_IN = "¡Enhorabuena! 🍾 Has recibido un Bizum de 22.00 EUR de Ana P.L. por Cumple Luis."


def test_parse_bizum_received_and_sent():
    p = parse_notification(ING_PKG, "x", "Bizum recibido", BIZUM_IN)
    assert (p.source, p.merchant, p.amount, p.income, p.detail, p.via) == (
        "ing-bizum", "Cumple Luis", 22.0, True, "Bizum de Ana P.L.", "bank")
    p = parse_notification(ING_PKG, "x", "Bizum enviado", "Has enviado un Bizum de 1.250,00 EUR a Ana P.")
    assert (p.merchant, p.amount, p.income) == ("Bizum a Ana P", 1250.0, False)
    assert parse_amount("22.00") == 22.0 and parse_amount("1.218,00") == 1218.0


@pytest.mark.asyncio
async def test_bizum_received_is_income_draft(db, user):
    main, _, _ = await _setup(db, user)
    gi = IncomeExpenseGroup(name="Ingreso", color="#000", user_id=user.id)
    db.add(gi)
    await db.flush()
    other = MovementType(name="Nómina", category="Trabajo", income_expense_group_id=gi.id, user_id=user.id)
    bizum = MovementType(name="Bizums", category="Otros", income_expense_group_id=gi.id, user_id=user.id)
    db.add_all([other, bizum])
    await db.flush()

    status, mv = await create_draft(db, user.id, "b1", ING_PKG, "x", "Bizum recibido", BIZUM_IN, DAY)
    assert status == "draft"
    assert (mv.name, float(mv.money), mv.account_id, mv.movement_type_id) == ("Cumple Luis", 22.0, None, bizum.id)
    assert "Bizum de Ana P.L." in mv.notes and mv.draft and mv.no_count


@pytest.mark.asyncio
async def test_wallet_card_nickname_without_digits(db, user):
    main, _, _ = await _setup(db, user)
    main.name = "De Uso"
    await db.flush()
    p = parse_notification(WALLET_PKG, WALLET_CH, "BAR CENTRO", "8,40 € con Uso")
    assert (p.merchant, p.amount, p.last4, p.card_label) == ("Bar Centro", 8.4, "", "Uso")
    status, mv = await _wallet(db, user, title="BAR CENTRO", text="8,40 € con Uso")
    assert status == "draft" and mv.account_id is None and "sin cuenta" not in mv.notes and "tarjeta «Uso»" in mv.notes



# ── avisos sin reconocer: el usuario marca qué es y se aprende ────────────────

SHOP_PKG = "com.example.bank"


def _pieces(title, text, marks):
    """marks: {trozo: tipo} → trozos seguidos de «título\ntexto»."""
    full = f"{title}\n{text}"
    out, pos = [], 0
    spans = sorted((full.index(f), f, k) for f, k in marks.items())
    for start, frag, kind in spans:
        if start > pos:
            out.append({"text": full[pos:start], "kind": "text"})
        out.append({"text": frag, "kind": kind})
        pos = start + len(frag)
    if pos < len(full):
        out.append({"text": full[pos:], "kind": "text"})
    return out


def test_build_pattern_learns_the_structure():
    from app.services.detected import build_pattern, match_rule
    title, text = "Compra con tarjeta", "Pago de 23,40 EUR en BAR CENTRO con la tarjeta 1234. Saldo: 1.000,00"
    pieces = [(p["text"], p["kind"]) for p in _pieces(title, text, {"23,40": "amount", "BAR CENTRO": "name",
                                                                     "1.000,00": "any"})]
    pat = build_pattern(pieces)
    assert match_rule(pat, title, text) == ("Bar Centro", 23.4)
    # Otro comercio, otro importe, otra tarjeta y otro saldo: misma estructura
    assert match_rule(pat, title, "Pago de 7,05 EUR en LA TIENDA con la tarjeta 9999. Saldo: 55,10") == ("La Tienda", 7.05)
    assert match_rule(pat, title, "Transferencia recibida de 10,00 EUR") is None
    with pytest.raises(ValueError):
        build_pattern([("sin importe", "text")])


@pytest.mark.asyncio
async def test_assign_notice_and_learn(db, user):
    from app.routers.detected import AssignBody, assign_notice, dismiss_notice, list_notices, list_rules

    main, _, t = await _setup(db, user)
    title, text = "Compra con tarjeta", "Pago de 23,40 EUR en BAR CENTRO con la tarjeta 1234"
    _, n1 = await create_draft(db, user.id, "u1", SHOP_PKG, "c", title, text, DAY)
    _, n2 = await create_draft(db, user.id, "u2", SHOP_PKG, "c", title,
                               "Pago de 5,00 EUR en KIOSKO con la tarjeta 1234", DAY)
    _, n3 = await create_draft(db, user.id, "u3", SHOP_PKG, "c", "Otra cosa", "Saldo 3,00", DAY)
    await db.commit()
    assert [n.id for n in await list_notices(db=db, user=user)] == [n3.id, n2.id, n1.id]

    res = await assign_notice(n1.id, AssignBody(
        name="Bar Centro", amount=23.4, date=DAY, account_id=main.id, movement_type_id=t.id, learn=True,
        pieces=_pieces(title, text, {"23,40": "amount", "BAR CENTRO": "name"})), db=db, user=user)
    assert res.rule_id and res.also == 1
    mv = await db.get(Movement, res.movement_id)
    assert (mv.name, float(mv.money), mv.account_id, mv.movement_type_id, mv.draft) == ("Bar Centro", 23.4, None, t.id, True)
    # El otro aviso igual ya es un borrador; el distinto sigue esperando
    assert [n.id for n in await list_notices(db=db, user=user)] == [n3.id]
    kiosko = (await db.execute(select(Movement).where(Movement.source_ref == "u2"))).scalar_one()
    assert (kiosko.name, float(kiosko.money), kiosko.account_id, kiosko.movement_type_id) == ("Kiosko", 5.0, None, t.id)

    # Los siguientes ya entran solos
    status, mv4 = await create_draft(db, user.id, "u4", SHOP_PKG, "c", title,
                                     "Pago de 12,00 EUR en FRUTERIA con la tarjeta 5678", DAY)
    assert status == "draft" and mv4.name == "Fruteria" and mv4.account_id is None and "regla tuya" in mv4.notes
    assert len(await list_rules(db=db, user=user)) == 1

    await dismiss_notice(n3.id, db=db, user=user)
    assert await list_notices(db=db, user=user) == []


@pytest.mark.asyncio
async def test_assign_without_name_mark_keeps_the_name(db, user):
    from app.routers.detected import AssignBody, assign_notice

    main, _, _ = await _setup(db, user)
    title, text = "Cargo", "Se ha cargado 9,99 en tu cuenta"
    _, n = await create_draft(db, user.id, "s1", SHOP_PKG, "c", title, text, DAY)
    await assign_notice(n.id, AssignBody(name="Netflix", amount=9.99, date=DAY, account_id=main.id, learn=True,
                                         pieces=_pieces(title, text, {"9,99": "amount"})), db=db, user=user)
    status, mv = await create_draft(db, user.id, "s2", SHOP_PKG, "c", title, "Se ha cargado 10,99 en tu cuenta", DAY)
    assert status == "draft" and (mv.name, float(mv.money)) == ("Netflix", 10.99)


@pytest.mark.asyncio
async def test_assign_rejects_pieces_that_do_not_match(db, user):
    from fastapi import HTTPException
    from app.routers.detected import AssignBody, assign_notice

    await _setup(db, user)
    _, n = await create_draft(db, user.id, "x1", SHOP_PKG, "c", "Cargo", "Se ha cargado 9,99", DAY)
    with pytest.raises(HTTPException):
        await assign_notice(n.id, AssignBody(name="X", amount=9.99, date=DAY, learn=True,
                                             pieces=[{"text": "otra cosa 9,99", "kind": "text"}]), db=db, user=user)
