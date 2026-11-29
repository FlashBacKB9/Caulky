from datetime import date

import pytest
from fastapi import HTTPException

from app.models.account import Account
from app.models.income_expense_group import IncomeExpenseGroup
from app.models.movement_type import MovementType
from app.routers.accounts import (
    _compute_balances, activate_hucha_split, create_hucha_moves, delete_account, delete_hucha_move, list_hucha_moves,
)
from app.routers.movements import list_movements
from app.schemas.account import HuchaMovesCreate
from app.routers.movements import create_movement, update_movement
from app.schemas.movement import MovementCreate, MovementUpdate


async def _setup(db, user):
    """Cuenta principal, hucha «Carnet» con su tipo «Ahorro Privado» y otra hucha «PC»."""
    gastos = IncomeExpenseGroup(name="Ahorro", color="#000", user_id=user.id)
    main = Account(name="De uso", color="#000", icon="wallet", initial_balance=1000, sort_order=0, is_main=True, user_id=user.id)
    carnet = Account(name="Carnet", color="#000", icon="piggy", initial_balance=0, sort_order=1, category="hucha", user_id=user.id)
    pc = Account(name="PC", color="#000", icon="piggy", initial_balance=0, sort_order=2, category="hucha", user_id=user.id)
    db.add_all([gastos, main, carnet, pc])
    await db.flush()
    ap = MovementType(name="Ahorro Privado", category="Ahorro", income_expense_group_id=gastos.id,
                      linked_account_id=carnet.id, user_id=user.id)
    db.add(ap)
    await db.commit()
    return main, carnet, pc, ap


def _mv(ap, money, huchas=None, name="Ahorro"):
    return MovementCreate(name=name, money=money, date=date(2026, 11, 29), movement_type_id=ap.id, huchas=huchas)


async def _activate(db, user, ap):
    return await activate_hucha_split(type_id=ap.id, db=db, user=user)


async def test_activate_keeps_balances(db, user):
    main, carnet, pc, ap = await _setup(db, user)
    await create_movement(_mv(ap, 100), db, user)
    await create_movement(_mv(ap, -30), db, user)
    before = await _compute_balances(db, user.id)
    pool = await _activate(db, user, ap)
    after = await _compute_balances(db, user.id)
    assert pool.hucha_pool and pool.balance == pytest.approx(0)
    assert after[carnet.id] == pytest.approx(before[carnet.id]) == pytest.approx(70)
    assert after[main.id] == pytest.approx(before[main.id])
    # Activar dos veces no crea otra cuenta
    again = await _activate(db, user, ap)
    assert again.id == pool.id


async def test_split_and_leftover(db, user):
    main, carnet, pc, ap = await _setup(db, user)
    pool = await _activate(db, user, ap)
    mv = await create_movement(_mv(ap, 3000, [{"account_id": pc.id, "money": 2500}, {"account_id": carnet.id, "money": 100}]), db, user)
    assert sorted((h.account_id, h.money) for h in mv.huchas) == sorted([(pc.id, 2500), (carnet.id, 100)])
    b = await _compute_balances(db, user.id)
    assert b[pc.id] == pytest.approx(2500)
    assert b[carnet.id] == pytest.approx(100)
    assert b[pool.id] == pytest.approx(400)
    # Sale de la cuenta principal como cualquier ahorro
    assert b[main.id] == pytest.approx(-3000)


async def test_withdraw_from_hucha(db, user):
    main, carnet, pc, ap = await _setup(db, user)
    pool = await _activate(db, user, ap)
    await create_movement(_mv(ap, 200, [{"account_id": pc.id, "money": 200}]), db, user)
    mv = await create_movement(_mv(ap, -50, [{"account_id": pc.id, "money": 50}]), db, user)
    assert mv.huchas[0].money == pytest.approx(-50)
    b = await _compute_balances(db, user.id)
    assert b[pc.id] == pytest.approx(150) and b[pool.id] == pytest.approx(0)


@pytest.mark.parametrize("bad", ["too_much", "pool", "not_hucha", "not_split_type", "transfer"])
async def test_invalid_rejected(db, user, bad):
    main, carnet, pc, ap = await _setup(db, user)
    pool = await _activate(db, user, ap)
    if bad == "not_split_type":
        other = MovementType(name="Otro", category="Ahorro", income_expense_group_id=ap.income_expense_group_id, user_id=user.id)
        db.add(other)
        await db.commit()
        body = MovementCreate(name="x", money=10, date=date(2026, 11, 29), movement_type_id=other.id,
                              huchas=[{"account_id": pc.id, "money": 10}])
    elif bad == "transfer":
        body = MovementCreate(name="x", money=10, date=date(2026, 11, 29), is_transfer=True,
                              account_id=pc.id, from_account_id=pool.id, huchas=[{"account_id": pc.id, "money": 10}])
    else:
        target = {"too_much": pc.id, "pool": pool.id, "not_hucha": main.id}[bad]
        body = _mv(ap, 10, [{"account_id": target, "money": 20 if bad == "too_much" else 5}])
    with pytest.raises(HTTPException) as e:
        await create_movement(body, db, user)
    assert e.value.status_code == 400


async def test_update_rescales_replaces_and_clears(db, user):
    main, carnet, pc, ap = await _setup(db, user)
    await _activate(db, user, ap)
    other = MovementType(name="Super", category="Vida", income_expense_group_id=ap.income_expense_group_id, user_id=user.id)
    db.add(other)
    await db.commit()
    mv = await create_movement(_mv(ap, 100, [{"account_id": pc.id, "money": 60}, {"account_id": carnet.id, "money": 40}]), db, user)
    mv = await update_movement(mv.id, MovementUpdate(money=50), db, user)
    assert {h.account_id: h.money for h in mv.huchas} == {pc.id: 30, carnet.id: 20}
    mv = await update_movement(mv.id, MovementUpdate(huchas=[{"account_id": carnet.id, "money": 50}]), db, user)
    assert {h.account_id: h.money for h in mv.huchas} == {carnet.id: 50}
    mv = await update_movement(mv.id, MovementUpdate(movement_type_id=other.id), db, user)
    assert mv.huchas == []


async def test_deleting_hucha_returns_money_to_pool(db, user):
    main, carnet, pc, ap = await _setup(db, user)
    pool = await _activate(db, user, ap)
    await create_movement(_mv(ap, 300, [{"account_id": pc.id, "money": 300}]), db, user)
    await delete_account(pc.id, delete_movements=False, convert_to_expense=False, db=db, user=user)
    b = await _compute_balances(db, user.id)
    assert b[pool.id] == pytest.approx(300)


def _moves(*items):
    return HuchaMovesCreate(items=[{"from_account_id": f, "to_account_id": t, "money": m} for f, t, m in items])


async def test_moves_between_huchas_are_not_movements(db, user):
    main, carnet, pc, ap = await _setup(db, user)
    pool = await _activate(db, user, ap)
    await create_movement(_mv(ap, 500, [{"account_id": carnet.id, "money": 100}]), db, user)
    # Repartir lo que quedó (400) y luego pasar 50 del Carnet al PC, en una sola llamada
    await create_hucha_moves(_moves((pool.id, pc.id, 400), (carnet.id, pc.id, 50)), db, user)
    b = await _compute_balances(db, user.id)
    assert b[pool.id] == pytest.approx(0)
    assert b[carnet.id] == pytest.approx(50)
    assert b[pc.id] == pytest.approx(450)
    assert b[main.id] == pytest.approx(-500)
    # En Movimientos solo está el ahorro
    mvs = await list_movements(year=None, month=None, unassigned=False, db=db, user=user)
    assert [m.name for m in mvs] == ["Ahorro"]
    moves = await list_hucha_moves(db=db, user=user)
    assert len(moves) == 2
    # Deshacer uno devuelve el dinero a su origen
    await delete_hucha_move(next(m.id for m in moves if m.from_account_id == carnet.id), db, user)
    b = await _compute_balances(db, user.id)
    assert b[carnet.id] == pytest.approx(100) and b[pc.id] == pytest.approx(400)


@pytest.mark.parametrize("bad", ["too_much", "same", "not_hucha", "zero", "chained_too_much"])
async def test_invalid_moves_rejected(db, user, bad):
    main, carnet, pc, ap = await _setup(db, user)
    pool = await _activate(db, user, ap)
    await create_movement(_mv(ap, 100, [{"account_id": carnet.id, "money": 100}]), db, user)
    body = {
        "too_much": _moves((carnet.id, pc.id, 150)),
        "same": _moves((carnet.id, carnet.id, 10)),
        "not_hucha": _moves((carnet.id, main.id, 10)),
        "zero": _moves((carnet.id, pc.id, 0)),
        "chained_too_much": _moves((carnet.id, pc.id, 80), (carnet.id, pool.id, 30)),
    }[bad]
    uid = user.id
    with pytest.raises(HTTPException):
        await create_hucha_moves(body, db, user)
    await db.rollback()
    from sqlalchemy import select, func
    from app.models.hucha_move import HuchaMove
    assert (await db.execute(select(func.count(HuchaMove.id)).where(HuchaMove.user_id == uid))).scalar() == 0


async def test_deleting_hucha_undoes_its_moves(db, user):
    main, carnet, pc, ap = await _setup(db, user)
    pool = await _activate(db, user, ap)
    await create_movement(_mv(ap, 100, [{"account_id": carnet.id, "money": 100}]), db, user)
    await create_hucha_moves(_moves((carnet.id, pc.id, 60)), db, user)
    await delete_account(pc.id, delete_movements=False, convert_to_expense=False, db=db, user=user)
    b = await _compute_balances(db, user.id)
    assert b[carnet.id] == pytest.approx(100)
