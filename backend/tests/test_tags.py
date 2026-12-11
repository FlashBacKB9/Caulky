from datetime import date

import pytest
from fastapi import HTTPException
from sqlalchemy import select

from app.models.account import Account
from app.models.income_expense_group import IncomeExpenseGroup
from app.models.movement_type import MovementType
from app.models.tag import MovementTag
from app.models.user import User
from app.routers.backup import RestorePayload, export_backup, restore_backup
from app.routers.movements import create_movement, delete_movement, list_movements, update_movement
from app.routers.tags import apply_tags_bulk, create_tag, delete_tag, list_tags, update_tag
from app.schemas.movement import MovementCreate, MovementUpdate
from app.schemas.tag import TagApply, TagCreate, TagUpdate


async def _setup(db, user):
    regalos = IncomeExpenseGroup(name="Regalos", color="#f28e2b", user_id=user.id)
    main = Account(name="De uso", color="#000", icon="wallet", initial_balance=0, sort_order=0, is_main=True, user_id=user.id)
    db.add_all([regalos, main])
    await db.flush()
    rh = MovementType(name="Regalos Hechos", category="Regalos", income_expense_group_id=regalos.id, user_id=user.id)
    db.add(rh)
    await db.commit()
    return rh


def _mv(rh, name, money, tags=None, **kw):
    return MovementCreate(name=name, money=money, date=date(2026, 12, 8), movement_type_id=rh.id, tag_ids=tags, **kw)


async def test_tag_balance_with_pending_refunds(db, user):
    """Regalo a medias: lo gastado, los Bizum que han llegado y los que faltan."""
    rh = await _setup(db, user)
    tag = await create_tag(TagCreate(name="  Cumple   David 2026 "), db, user)
    assert tag.name == "Cumple David 2026"
    await create_movement(_mv(rh, "Cascos", 133.77, [tag.id]), db, user)
    await create_movement(_mv(rh, "Libro", 55.58, [tag.id]), db, user)
    for n in range(3):
        await create_movement(_mv(rh, f"Bizum {n}", -22, [tag.id]), db, user)
    for n in range(5):
        await create_movement(_mv(rh, f"Bizum pendiente {n}", -22, [tag.id], paid=False, no_count=True), db, user)
    await create_movement(_mv(rh, "Otro regalo", 20), db, user)   # sin etiqueta: no entra

    [r] = await list_tags(db, user)
    assert r.count == 10 and r.pending_count == 5
    assert r.spent == pytest.approx(-189.35)
    assert r.received == pytest.approx(66)
    assert r.total == pytest.approx(-123.35)
    assert r.pending == pytest.approx(110)


async def test_movement_tags_set_and_cleared(db, user):
    rh = await _setup(db, user)
    a = await create_tag(TagCreate(name="Seguro coche"), db, user)
    b = await create_tag(TagCreate(name="Coche"), db, user)
    mv = await create_movement(_mv(rh, "Mapfre", 300, [a.id, b.id, a.id]), db, user)
    assert mv.tag_ids == [a.id, b.id]
    mv = await update_movement(mv.id, MovementUpdate(name="Mapfre anual"), db, user)
    assert mv.tag_ids == [a.id, b.id]          # sin tag_ids: no se tocan
    mv = await update_movement(mv.id, MovementUpdate(tag_ids=[b.id]), db, user)
    assert mv.tag_ids == [b.id]
    mv = await update_movement(mv.id, MovementUpdate(tag_ids=[]), db, user)
    assert mv.tag_ids == []
    listed = await list_movements(year=None, month=None, unassigned=False, db=db, user=user)
    assert listed[0].tag_ids == []


async def test_duplicate_name_and_rename(db, user):
    await _setup(db, user)
    a = await create_tag(TagCreate(name="Viaje Roma"), db, user)
    with pytest.raises(HTTPException) as e:
        await create_tag(TagCreate(name="viaje roma"), db, user)
    assert e.value.status_code == 409
    b = await create_tag(TagCreate(name="Viaje París"), db, user)
    with pytest.raises(HTTPException):
        await update_tag(b.id, TagUpdate(name="VIAJE ROMA"), db, user)
    r = await update_tag(a.id, TagUpdate(name="Viaje Roma 2026", color="#ff0000"), db, user)
    assert (r.name, r.color) == ("Viaje Roma 2026", "#ff0000")


async def test_delete_tag_keeps_movements(db, user):
    rh = await _setup(db, user)
    a = await create_tag(TagCreate(name="Temporal"), db, user)
    mv = await create_movement(_mv(rh, "Algo", 10, [a.id]), db, user)
    await delete_tag(a.id, db, user)
    assert (await db.execute(select(MovementTag))).scalars().all() == []
    db.expunge_all()   # cada petición abre una sesión nueva
    listed = await list_movements(year=None, month=None, unassigned=False, db=db, user=user)
    assert [m.id for m in listed] == [mv.id] and listed[0].tag_ids == []


async def test_delete_movement_removes_links(db, user):
    rh = await _setup(db, user)
    a = await create_tag(TagCreate(name="X"), db, user)
    mv = await create_movement(_mv(rh, "Algo", 10, [a.id]), db, user)
    await delete_movement(mv.id, db, user)
    assert (await db.execute(select(MovementTag))).scalars().all() == []
    [r] = await list_tags(db, user)
    assert r.count == 0


async def test_bulk_apply(db, user):
    rh = await _setup(db, user)
    a = await create_tag(TagCreate(name="A"), db, user)
    b = await create_tag(TagCreate(name="B"), db, user)
    m1 = await create_movement(_mv(rh, "Uno", 10, [b.id]), db, user)
    m2 = await create_movement(_mv(rh, "Dos", 10), db, user)
    out = await apply_tags_bulk(TagApply(movement_ids=[m1.id, m2.id], add=[a.id], remove=[b.id]), db, user)
    assert [m.tag_ids for m in out] == [[a.id], [a.id]]
    out = await apply_tags_bulk(TagApply(movement_ids=[m1.id], add=[a.id]), db, user)   # ya la tiene
    assert out[0].tag_ids == [a.id]


async def test_other_users_tags_rejected(db, user):
    rh = await _setup(db, user)
    other = User(email="otro@example.com", hashed_password="x", is_active=True, is_verified=True, is_superuser=False)
    db.add(other)
    await db.commit()
    foreign = await create_tag(TagCreate(name="Ajena"), db, other)
    with pytest.raises(HTTPException) as e:
        await create_movement(_mv(rh, "Algo", 10, [foreign.id]), db, user)
    assert e.value.status_code == 400
    mv = await create_movement(_mv(rh, "Algo", 10), db, user)
    with pytest.raises(HTTPException):
        await apply_tags_bulk(TagApply(movement_ids=[mv.id], add=[foreign.id]), db, user)
    with pytest.raises(HTTPException) as e:
        await delete_tag(foreign.id, db, user)
    assert e.value.status_code == 404
    assert await list_tags(db, user) == []


async def test_backup_round_trip(db, user):
    rh = await _setup(db, user)
    a = await create_tag(TagCreate(name="Seguro coche", color="#123456"), db, user)
    await create_movement(_mv(rh, "Mapfre", 300, [a.id]), db, user)
    data = await export_backup(db, user)
    assert data["db"]["tags"] == [{"id": a.id, "name": "Seguro coche", "color": "#123456"}]
    assert data["db"]["movements"][0]["tags"] == [a.id]

    payload = RestorePayload(version="2", db=data["db"], restore_movements=True)
    await restore_backup(payload, db=db, user=user)
    [r] = await list_tags(db, user)
    assert (r.name, r.color, r.count) == ("Seguro coche", "#123456", 1)
    [mv] = await list_movements(year=None, month=None, unassigned=False, db=db, user=user)
    assert mv.tag_ids == [r.id]


async def test_nearest_date(db, user):
    """Para ordenar la lista: la fecha de sus movimientos más cercana a hoy, pasada o futura."""
    from datetime import timedelta
    rh = await _setup(db, user)
    a = await create_tag(TagCreate(name="Lejana"), db, user)
    b = await create_tag(TagCreate(name="Próxima"), db, user)
    today = date.today()
    await create_movement(MovementCreate(name="x", money=1, date=today - timedelta(days=200), movement_type_id=rh.id, tag_ids=[a.id]), db, user)
    await create_movement(MovementCreate(name="y", money=1, date=today - timedelta(days=90), movement_type_id=rh.id, tag_ids=[b.id]), db, user)
    await create_movement(MovementCreate(name="z", money=1, date=today + timedelta(days=3), movement_type_id=rh.id, tag_ids=[b.id]), db, user)
    by_name = {t.name: t for t in await list_tags(db, user)}
    assert by_name["Próxima"].nearest_days == 3 and by_name["Próxima"].nearest_date == str(today + timedelta(days=3))
    assert by_name["Lejana"].nearest_days == 200


async def _two_types(db, user):
    rh = await _setup(db, user)
    ocio = IncomeExpenseGroup(name="Ocio", color="#000", user_id=user.id)
    db.add(ocio)
    await db.flush()
    bolos = MovementType(name="Otros Entretenimiento", category="Ocio", income_expense_group_id=ocio.id, user_id=user.id)
    db.add(bolos)
    await db.commit()
    return rh, bolos


async def test_tag_shares_follow_split_types(db, user):
    """Bizum de 28 (22 regalo + 6 bolos) con dos etiquetas: a cada una le toca su tipo."""
    rh, bolos = await _two_types(db, user)
    regalo = await create_tag(TagCreate(name="Regalo Galindo"), db, user)
    tbolos = await create_tag(TagCreate(name="Bolos"), db, user)
    from app.schemas.movement import MovementSplitIn
    mv = await create_movement(MovementCreate(
        name="Bizum Ivan", money=-28, date=date(2026, 12, 8), movement_type_id=rh.id,
        splits=[MovementSplitIn(movement_type_id=rh.id, money=-22), MovementSplitIn(movement_type_id=bolos.id, money=-6)],
        tag_ids=[regalo.id, tbolos.id]), db, user)
    shares = {s.tag_id: s for s in mv.tag_shares}
    assert shares[regalo.id].fraction == pytest.approx(22 / 28) and shares[regalo.id].auto
    assert shares[regalo.id].movement_type_id == rh.id
    assert shares[tbolos.id].fraction == pytest.approx(6 / 28)

    # Elegir el tipo al revés y luego un porcentaje a mano
    mv = await update_movement(mv.id, MovementUpdate(tag_shares=[
        {"tag_id": regalo.id, "movement_type_id": bolos.id}, {"tag_id": tbolos.id}]), db, user)
    shares = {s.tag_id: s for s in mv.tag_shares}
    assert shares[regalo.id].fraction == pytest.approx(6 / 28) and not shares[regalo.id].auto
    assert shares[tbolos.id].fraction == pytest.approx(22 / 28) and shares[tbolos.id].auto
    mv = await update_movement(mv.id, MovementUpdate(tag_shares=[
        {"tag_id": regalo.id, "percent": 75}, {"tag_id": tbolos.id}]), db, user)
    shares = {s.tag_id: s for s in mv.tag_shares}
    assert shares[regalo.id].fraction == pytest.approx(0.75) and shares[regalo.id].percent == 75
    assert shares[tbolos.id].fraction == pytest.approx(0.25)

    # Poner tag_ids después no borra lo elegido
    mv = await update_movement(mv.id, MovementUpdate(name="Bizum Ivan (regalo + bolos)"), db, user)
    assert {s.tag_id: s.percent for s in mv.tag_shares}[regalo.id] == 75


async def test_tag_balance_uses_shares(db, user):
    rh, bolos = await _two_types(db, user)
    regalo = await create_tag(TagCreate(name="Regalo"), db, user)
    tbolos = await create_tag(TagCreate(name="Bolos"), db, user)
    from app.schemas.movement import MovementSplitIn
    await create_movement(MovementCreate(
        name="Bizum Ivan", money=-28, date=date(2026, 12, 8), movement_type_id=rh.id,
        splits=[MovementSplitIn(movement_type_id=rh.id, money=-22), MovementSplitIn(movement_type_id=bolos.id, money=-6)],
        tag_ids=[regalo.id, tbolos.id]), db, user)
    # Sin categoría múltiple: a partes iguales
    await create_movement(_mv(rh, "Cena", 10, [regalo.id, tbolos.id]), db, user)
    by = {t.id: t for t in await list_tags(db, user)}
    assert by[regalo.id].received == pytest.approx(22) and by[regalo.id].spent == pytest.approx(-5)
    assert by[tbolos.id].received == pytest.approx(6) and by[tbolos.id].spent == pytest.approx(-5)


async def test_tag_shares_validation(db, user):
    rh, bolos = await _two_types(db, user)
    a = await create_tag(TagCreate(name="A"), db, user)
    b = await create_tag(TagCreate(name="B"), db, user)
    mv = await create_movement(_mv(rh, "Cena", 10, [a.id, b.id]), db, user)
    with pytest.raises(HTTPException):
        await update_movement(mv.id, MovementUpdate(tag_shares=[{"tag_id": a.id, "percent": 80}, {"tag_id": b.id, "percent": 40}]), db, user)
    with pytest.raises(HTTPException):   # sin categoría múltiple no se elige tipo
        await update_movement(mv.id, MovementUpdate(tag_shares=[{"tag_id": a.id, "movement_type_id": rh.id}]), db, user)


async def test_tag_share_exact_amount(db, user):
    rh, bolos = await _two_types(db, user)
    a = await create_tag(TagCreate(name="Regalo"), db, user)
    b = await create_tag(TagCreate(name="Bolos"), db, user)
    mv = await create_movement(_mv(rh, "Bizum", -28, [a.id, b.id]), db, user)
    mv = await update_movement(mv.id, MovementUpdate(tag_shares=[{"tag_id": a.id, "amount": 22}, {"tag_id": b.id}]), db, user)
    shares = {s.tag_id: s for s in mv.tag_shares}
    assert shares[a.id].amount == 22 and shares[a.id].fraction * 28 == pytest.approx(22)
    assert shares[b.id].fraction * 28 == pytest.approx(6) and shares[b.id].auto
    by = {t.id: t for t in await list_tags(db, user)}
    assert by[a.id].received == pytest.approx(22) and by[b.id].received == pytest.approx(6)
    with pytest.raises(HTTPException):
        await update_movement(mv.id, MovementUpdate(tag_shares=[{"tag_id": a.id, "amount": 30}, {"tag_id": b.id}]), db, user)
