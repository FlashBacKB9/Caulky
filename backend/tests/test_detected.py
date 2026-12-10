"""Gastos detectados en avisos del móvil: se entienden, se crean en borrador y se confirman."""
from datetime import date

import pytest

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
    assert status == "draft" and mv.account_id == main.id and mv.name == "PayPal" and mv.bank_date == DAY


@pytest.mark.asyncio
async def test_unknown_notification_creates_nothing(db, user):
    await _setup(db, user)
    assert await create_draft(db, user.id, "n3", ING_PKG, "x", "Bizum", "Has recibido 10,00 €", DAY) == ("ignored", None)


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
    assert (mv.name, float(mv.money), mv.account_id, mv.movement_type_id) == ("Cumple Luis", 22.0, main.id, bizum.id)
    assert "Bizum de Ana P.L." in mv.notes and mv.draft and mv.no_count


@pytest.mark.asyncio
async def test_wallet_card_nickname_without_digits(db, user):
    main, _, _ = await _setup(db, user)
    main.name = "De Uso"
    await db.flush()
    p = parse_notification(WALLET_PKG, WALLET_CH, "BAR CENTRO", "8,40 € con Uso")
    assert (p.merchant, p.amount, p.last4, p.card_label) == ("Bar Centro", 8.4, "", "Uso")
    status, mv = await _wallet(db, user, title="BAR CENTRO", text="8,40 € con Uso")
    assert status == "draft" and mv.account_id == main.id and "tarjeta «Uso»" in mv.notes
