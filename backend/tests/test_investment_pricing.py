"""Fondos: compras pendientes a coste, precio estimado/confirmado, tarea de precios y cuadre."""
import uuid
from datetime import date, timedelta
from types import SimpleNamespace

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select

from app.database import get_db
from app.main import app
from app.models.income_expense_group import IncomeExpenseGroup
from app.models.investment import InvestmentFund, InvestmentPurchase
from app.models.movement import Movement
from app.models.movement_type import MovementType
from app.routers.investments import _compute_fund, fill_pending_prices, reconcile_plan, summarize

PWD = "una-clave-larga"
TODAY = date.today()


# ── helpers ───────────────────────────────────────────────────────────────────

def _fund(**kw):
    base = dict(id=1, name="MSCI World", ticker="IWDA.AS", color="#000", notes=None,
                movement_type_id=1, current_price=None, current_value_override=None)
    return SimpleNamespace(**{**base, **kw})


def _mv(id, money, d=date(2026, 10, 1)):
    return SimpleNamespace(id=id, money=money, date=d, bank_date=None, notes=None, name="Compra")


def _sup(units, source="yahoo"):
    return SimpleNamespace(units=units, price_at_purchase=None, price_source=source)


@pytest_asyncio.fixture
async def client(db):
    async def _get_db():
        yield db
    app.dependency_overrides[get_db] = _get_db
    headers = {"X-Real-IP": f"10.2.0.{uuid.uuid4().int % 250}"}
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test", headers=headers) as c:
        yield c
    app.dependency_overrides.clear()


async def _login(client, email="inv@example.com"):
    await client.post("/api/auth/register", json={"email": email, "password": PWD})
    r = await client.post("/api/auth/login", data={"username": email, "password": PWD})
    assert r.status_code == 204, r.text


async def _seed_fund(db, user_id, *, ticker="IWDA.AS"):
    g = IncomeExpenseGroup(name="Inversión", user_id=user_id)
    db.add(g)
    await db.flush()
    t = MovementType(name="MSCI", category="Gastos", income_expense_group_id=g.id, user_id=user_id)
    db.add(t)
    await db.flush()
    f = InvestmentFund(name="MSCI World", ticker=ticker, movement_type_id=t.id, user_id=user_id,
                       current_price=400)
    db.add(f)
    await db.flush()
    return f, t


async def _buy(db, user_id, type_id, money, d, *, units=None, source=None):
    m = Movement(name="Compra MSCI", money=money, date=d, bank_date=d, movement_type_id=type_id,
                 user_id=user_id, paid=True, no_count=False)
    db.add(m)
    await db.flush()
    if units is not None:
        db.add(InvestmentPurchase(movement_id=m.id, units=units, price_at_purchase=money / units,
                                  price_source=source))
    await db.flush()
    return m


# ── 1. Compra pendiente en summary ────────────────────────────────────────────

def test_pending_purchase_counts_at_cost_in_fund_and_summary():
    """A principios de mes: 1.000 € con participaciones (valen 1.100) y 100 € sin ejecutar.
    La pendiente no puede salir como pérdida."""
    fund = _compute_fund(_fund(current_price=110.0), [_mv(1, 1000), _mv(2, 100)], {1: _sup(10.0)})
    assert fund.total_invested == pytest.approx(1100)
    assert fund.current_value == pytest.approx(1200)       # 10 × 110 + 100 a coste
    assert fund.gain_eur == pytest.approx(100)
    assert [p.pending for p in fund.purchases] == [False, True]

    s = summarize([fund])
    assert s["total_invested"] == pytest.approx(1100)
    assert s["total_current_value"] == pytest.approx(1200)
    assert s["gain_eur"] == pytest.approx(100)              # antes salía 0 (−100 de la pendiente)
    assert s["pending_invested"] == pytest.approx(100)


def test_fund_with_only_pending_purchases_has_zero_gain():
    fund = _compute_fund(_fund(), [_mv(1, 100)], {})
    assert fund.current_value == pytest.approx(100)
    assert fund.gain_eur == pytest.approx(0)
    assert fund.gain_pct == pytest.approx(0)
    s = summarize([fund])
    assert s["gain_eur"] == pytest.approx(0)


def test_summary_ignores_invested_of_fund_without_value():
    """Un fondo con participaciones pero sin precio actual no resta su inversión como pérdida."""
    with_value = _compute_fund(_fund(current_price=110.0), [_mv(1, 1000)], {1: _sup(10.0)})
    no_price = _compute_fund(_fund(id=2), [_mv(2, 500)], {2: _sup(5.0)})
    assert no_price.current_value is None
    s = summarize([with_value, no_price])
    assert s["total_invested"] == pytest.approx(1500)
    assert s["gain_eur"] == pytest.approx(100)
    assert s["gain_pct"] == pytest.approx(10)


async def test_summary_endpoint_with_pending_purchase(client, db):
    await _login(client)
    from app.models.user import User
    uid = (await db.execute(select(User.id))).scalar_one()
    f, t = await _seed_fund(db, uid)
    await _buy(db, uid, t.id, 1000, date(2026, 10, 1), units=2.5, source="yahoo")   # 2,5 × 400 = 1.000
    await _buy(db, uid, t.id, 100, TODAY)                                             # pendiente
    await db.commit()
    s = (await client.get("/api/investments/summary")).json()
    assert s["total_invested"] == pytest.approx(1100)
    assert s["total_current_value"] == pytest.approx(1100)
    assert s["gain_eur"] == pytest.approx(0)


# ── 2. Estimado frente a confirmado ───────────────────────────────────────────

async def test_manual_units_are_confirmed_and_price_is_derived(client, db):
    await _login(client)
    from app.models.user import User
    uid = (await db.execute(select(User.id))).scalar_one()
    f, t = await _seed_fund(db, uid)
    m = await _buy(db, uid, t.id, 280, date(2026, 10, 1), units=1.2314, source="yahoo")
    await db.commit()

    funds = (await client.get("/api/investments/funds")).json()
    assert funds[0]["purchases"][0]["price_source"] == "yahoo"

    r = await client.put(f"/api/investments/purchases/{m.id}", json={"units": 1.2291, "price_at_purchase": None})
    assert r.status_code == 200, r.text
    p = r.json()
    assert p["price_source"] == "broker"
    assert p["units"] == pytest.approx(1.2291)
    assert p["price_at_purchase"] == pytest.approx(280 / 1.2291, abs=1e-4)
    assert p["pending"] is False

    # Una confirmada no se sustituye por el precio de Yahoo
    r = await client.post(f"/api/investments/purchases/{m.id}/fetch-price")
    assert r.status_code == 409

    # Borrar las participaciones la deja pendiente otra vez
    r = await client.put(f"/api/investments/purchases/{m.id}", json={"units": None, "price_at_purchase": None})
    assert r.json()["pending"] is True and r.json()["price_source"] is None


# ── 3. La tarea automática no pisa las confirmadas ────────────────────────────

async def test_fill_pending_prices_only_touches_pending(db, user):
    f, t = await _seed_fund(db, user.id)
    d = TODAY - timedelta(days=10)
    confirmed = await _buy(db, user.id, t.id, 1120, d, units=2.8209, source="broker")
    estimated = await _buy(db, user.id, t.id, 280, d, units=1.0, source="yahoo")
    pending = await _buy(db, user.id, t.id, 100, d)
    not_yet = await _buy(db, user.id, t.id, 100, TODAY)        # hoy: aún sin sesión cerrada
    await db.commit()

    calls = []

    async def fake_fetch(ticker, on):
        calls.append((ticker, on))
        return on + timedelta(days=1), 400.0

    n = await fill_pending_prices(db, fetch=fake_fetch, today=TODAY)
    assert n == 1
    assert calls == [("IWDA.AS", d)]

    sups = {s.movement_id: s for s in (await db.execute(select(InvestmentPurchase))).scalars()}
    assert float(sups[confirmed.id].units) == pytest.approx(2.8209)
    assert sups[confirmed.id].price_source == "broker"
    assert float(sups[estimated.id].units) == pytest.approx(1.0)
    assert float(sups[pending.id].units) == pytest.approx(0.25)
    assert sups[pending.id].price_source == "yahoo"
    assert not_yet.id not in sups

    # Segunda pasada: ya no queda nada que rellenar
    assert await fill_pending_prices(db, fetch=fake_fetch, today=TODAY) == 0


async def test_fill_pending_prices_skips_today_close(db, user):
    """Si Yahoo solo tiene la sesión de hoy (aún abierta), se espera al día siguiente."""
    f, t = await _seed_fund(db, user.id)
    await _buy(db, user.id, t.id, 100, TODAY - timedelta(days=1))
    await db.commit()

    async def fake_fetch(ticker, on):
        return TODAY, 400.0

    assert await fill_pending_prices(db, fetch=fake_fetch, today=TODAY) == 0


# ── 4. Reparto del cuadre ─────────────────────────────────────────────────────

def test_reconcile_spreads_difference_proportionally_over_estimated():
    purchases = [
        (_mv(1, 560), _sup(1.4136)),                 # estimada
        (_mv(2, 560), _sup(1.4136)),                 # estimada
        (_mv(3, 280), _sup(0.7000, "broker")),       # confirmada
        (_mv(4, 100), None),                         # pendiente
    ]
    info, lines = reconcile_plan(purchases, broker_units=3.5209)
    assert info["caulky_units"] == pytest.approx(3.5272)
    assert info["difference"] == pytest.approx(-0.0063)
    assert info["pending_count"] == 1
    assert [ln.movement_id for ln in lines] == [1, 2]
    # Las dos estimadas pesaban lo mismo: cada una absorbe la mitad del ajuste
    assert lines[0].units_after == pytest.approx(1.41045, abs=1e-6)
    assert sum(ln.units_after for ln in lines) + 0.7 == pytest.approx(3.5209, abs=1e-9)
    assert lines[0].price_after == pytest.approx(560 / lines[0].units_after)


def test_reconcile_without_estimated_purchases_proposes_nothing():
    info, lines = reconcile_plan([(_mv(1, 280), _sup(1.2291, "broker"))], broker_units=1.3)
    assert lines == []
    assert info["difference"] == pytest.approx(1.3 - 1.2291)


async def test_reconcile_endpoint_preview_then_apply(client, db):
    await _login(client)
    from app.models.user import User
    uid = (await db.execute(select(User.id))).scalar_one()
    f, t = await _seed_fund(db, uid)
    a = await _buy(db, uid, t.id, 560, date(2026, 9, 1), units=1.4, source="yahoo")
    b = await _buy(db, uid, t.id, 560, date(2026, 10, 1), units=1.4272, source="yahoo")
    c = await _buy(db, uid, t.id, 280, date(2026, 10, 1), units=0.7, source="broker")
    await db.commit()

    r = await client.post(f"/api/investments/funds/{f.id}/reconcile", json={"broker_units": 3.5209})
    assert r.status_code == 200, r.text
    prev = r.json()
    assert prev["applied"] is False
    assert prev["difference"] == pytest.approx(3.5209 - 3.5272)
    sups = {s.movement_id: s for s in (await db.execute(select(InvestmentPurchase))).scalars()}
    assert float(sups[a.id].units) == pytest.approx(1.4)      # la vista previa no guarda

    r = await client.post(f"/api/investments/funds/{f.id}/reconcile",
                          json={"broker_units": 3.5209, "apply": True})
    assert r.status_code == 200, r.text
    funds = (await client.get("/api/investments/funds")).json()
    assert funds[0]["total_units"] == pytest.approx(3.5209, abs=1e-6)
    by_id = {p["movement_id"]: p for p in funds[0]["purchases"]}
    assert by_id[c.id]["units"] == pytest.approx(0.7)          # confirmada intacta
    assert by_id[c.id]["price_source"] == "broker"
    ratio = by_id[a.id]["units"] / by_id[b.id]["units"]
    assert ratio == pytest.approx(1.4 / 1.4272, abs=1e-5)       # proporcional
    assert by_id[a.id]["price_source"] == "yahoo"


async def test_reconcile_apply_fails_when_all_confirmed(client, db):
    await _login(client)
    from app.models.user import User
    uid = (await db.execute(select(User.id))).scalar_one()
    f, t = await _seed_fund(db, uid)
    await _buy(db, uid, t.id, 280, date(2026, 10, 1), units=1.2291, source="broker")
    await db.commit()
    r = await client.post(f"/api/investments/funds/{f.id}/reconcile",
                          json={"broker_units": 1.3, "apply": True})
    assert r.status_code == 400
