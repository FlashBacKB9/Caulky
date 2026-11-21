from datetime import date as date_type, datetime, timezone
from sqlalchemy import or_
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
import httpx

from app.database import get_db
from app.models.investment import InvestmentFund, InvestmentPurchase
from app.models.movement import Movement
from app.schemas.investment import (
    FundCreate, FundPatch, FundRead, PurchasePatch, PurchaseRead,
    ReconcileBody, ReconcileLine, ReconcileRead,
)
from app.services.audit import write_log
from app.auth.setup import current_active_user
from app.models.user import User
from app.services.ownership import ensure_owned

router = APIRouter(prefix="/investments", tags=["investments"])

YAHOO_HEADERS = {"User-Agent": "Mozilla/5.0"}

SOURCE_YAHOO = "yahoo"     # estimado: cierre de Yahoo del día del cargo o el siguiente con cotización
SOURCE_BROKER = "broker"   # confirmado: participaciones metidas a mano desde el bróker


def _has_units(sup) -> bool:
    return sup is not None and sup.units is not None


def _is_confirmed(sup) -> bool:
    return _has_units(sup) and getattr(sup, "price_source", None) == SOURCE_BROKER


def _purchase_read(movement, sup) -> PurchaseRead:
    return PurchaseRead(
        movement_id=movement.id,
        date=movement.date,
        bank_date=movement.bank_date,
        amount_eur=float(movement.money),
        notes=movement.notes or movement.name,
        price_at_purchase=float(sup.price_at_purchase) if sup and sup.price_at_purchase is not None else None,
        units=float(sup.units) if sup and sup.units is not None else None,
        price_source=getattr(sup, "price_source", None) if _has_units(sup) else None,
        pending=not _has_units(sup),
    )


def _compute_fund(fund: InvestmentFund, movements: list, supplements: dict) -> FundRead:
    """Una compra sin participaciones (pendiente de ejecutar) se valora a lo que costó: cuenta
    igual en invertido y en valor actual, con rentabilidad 0 %, para que cuadren desde el día 1."""
    total_invested = sum(float(m.money) for m in movements)

    tracked = [(m, supplements[m.id]) for m in movements if _has_units(supplements.get(m.id))]
    pending_invested = sum(float(m.money) for m in movements if not _has_units(supplements.get(m.id)))
    total_units = sum(float(s.units) for _, s in tracked) if tracked else None

    current_price = float(fund.current_price) if fund.current_price is not None else None

    if fund.current_value_override is not None:
        current_value = float(fund.current_value_override)
    elif total_units is not None and current_price is not None:
        current_value = total_units * current_price + pending_invested
    elif total_units is None and movements:
        current_value = pending_invested   # todo pendiente: vale lo que costó
    else:
        current_value = None               # hay participaciones pero falta el precio actual

    gain_eur = (current_value - total_invested) if current_value is not None else None
    gain_pct = (
        gain_eur / total_invested * 100
        if gain_eur is not None and total_invested > 0
        else None
    )

    purchases_out = [
        _purchase_read(m, supplements.get(m.id))
        for m in sorted(movements, key=lambda m: m.date, reverse=True)
    ]

    return FundRead(
        id=fund.id,
        name=fund.name,
        ticker=fund.ticker,
        color=fund.color,
        notes=fund.notes,
        movement_type_id=fund.movement_type_id,
        current_price=current_price,
        current_value_override=float(fund.current_value_override) if fund.current_value_override is not None else None,
        total_invested=total_invested,
        total_units=total_units,
        current_value=current_value,
        gain_eur=gain_eur,
        gain_pct=gain_pct,
        pending_invested=pending_invested,
        purchases=purchases_out,
    )


def _purchase_filters(user_id, type_ids, today: date_type):
    """Compras que cuentan: pagadas, que cuentan y ya cargadas en el banco."""
    return (
        Movement.movement_type_id.in_(type_ids),
        Movement.user_id == user_id,
        Movement.paid == True,  # noqa: E712
        Movement.no_count == False,  # noqa: E712
        or_(Movement.bank_date.is_(None), Movement.bank_date <= today),
    )


async def _fund_purchases(db: AsyncSession, fund: InvestmentFund) -> list[tuple]:
    """(movimiento, suplemento o None) de las compras de un fondo, de la más antigua a la última."""
    if fund.movement_type_id is None:
        return []
    mov_res = await db.execute(
        select(Movement)
        .where(*_purchase_filters(fund.user_id, [fund.movement_type_id], date_type.today()))
        .order_by(Movement.date, Movement.id)
    )
    movements = mov_res.scalars().all()
    sups: dict[int, InvestmentPurchase] = {}
    if movements:
        sup_res = await db.execute(
            select(InvestmentPurchase).where(InvestmentPurchase.movement_id.in_([m.id for m in movements]))
        )
        sups = {x.movement_id: x for x in sup_res.scalars().all()}
    return [(m, sups.get(m.id)) for m in movements]


async def _load_all_funds(db: AsyncSession, user_id) -> list[FundRead]:
    funds_res = await db.execute(
        select(InvestmentFund).where(InvestmentFund.user_id == user_id).order_by(InvestmentFund.id)
    )
    funds = funds_res.scalars().all()

    type_ids = [f.movement_type_id for f in funds if f.movement_type_id is not None]

    movements_by_type: dict[int, list] = {}
    all_movement_ids: list[int] = []
    if type_ids:
        mov_res = await db.execute(
            select(Movement)
            .where(*_purchase_filters(user_id, type_ids, date_type.today()))
            .order_by(Movement.date.desc())
        )
        for m in mov_res.scalars().all():
            movements_by_type.setdefault(m.movement_type_id, []).append(m)
            all_movement_ids.append(m.id)

    supplements: dict[int, InvestmentPurchase] = {}
    if all_movement_ids:
        sup_res = await db.execute(
            select(InvestmentPurchase).where(InvestmentPurchase.movement_id.in_(all_movement_ids))
        )
        for s in sup_res.scalars().all():
            supplements[s.movement_id] = s

    return [
        _compute_fund(f, movements_by_type.get(f.movement_type_id, []), supplements)
        for f in funds
    ]


async def _yahoo_current(ticker: str) -> float:
    url = f"https://query1.finance.yahoo.com/v8/finance/chart/{ticker}?interval=1d&range=1d"
    async with httpx.AsyncClient(timeout=8) as client:
        r = await client.get(url, headers=YAHOO_HEADERS)
        r.raise_for_status()
        data = r.json()
    result = data["chart"]["result"]
    if not result:
        raise ValueError("Sin datos")
    return float(result[0]["meta"]["regularMarketPrice"])


async def _yahoo_first_close(ticker: str, on_date: date_type) -> tuple[date_type, float]:
    """Primer cierre de Yahoo desde `on_date` (hasta 7 días después), con la fecha de esa sesión."""
    ts = int(datetime(on_date.year, on_date.month, on_date.day, tzinfo=timezone.utc).timestamp())
    url = (
        f"https://query1.finance.yahoo.com/v8/finance/chart/{ticker}"
        f"?interval=1d&period1={ts}&period2={ts + 7 * 86400}"
    )
    async with httpx.AsyncClient(timeout=8) as client:
        r = await client.get(url, headers=YAHOO_HEADERS)
        r.raise_for_status()
        data = r.json()
    result = data["chart"]["result"]
    if not result:
        raise ValueError("Sin datos")
    stamps = result[0].get("timestamp") or []
    closes = result[0]["indicators"]["quote"][0].get("close", [])
    for t, c in zip(stamps, closes):
        if c is not None:
            return datetime.fromtimestamp(t, tz=timezone.utc).date(), float(c)
    raise ValueError("Sin precios para esa fecha")


async def _yahoo_historical(ticker: str, on_date: date_type) -> float:
    return (await _yahoo_first_close(ticker, on_date))[1]


# ── Precio automático de las compras pendientes ──────────────────────────────

async def fill_pending_prices(db: AsyncSession, user_id=None, *, fetch=None,
                              today: date_type | None = None) -> int:
    """Busca en Yahoo el precio de las compras pendientes (sin participaciones) que ya tengan
    cotización y lo guarda como estimado. Las que ya tienen participaciones (estimadas o
    confirmadas) no se tocan nunca.

    Solo vale el cierre de una sesión ya terminada (anterior a hoy). Devuelve cuántas rellena.
    """
    from app.services.audit import set_actor

    fetch = fetch or _yahoo_first_close
    today = today or date_type.today()
    q = select(InvestmentFund).where(
        InvestmentFund.ticker.is_not(None), InvestmentFund.ticker != "",
        InvestmentFund.movement_type_id.is_not(None),
    )
    if user_id is not None:
        q = q.where(InvestmentFund.user_id == user_id)
    funds = (await db.execute(q.order_by(InvestmentFund.id))).scalars().all()

    by_user: dict = {}
    for f in funds:
        by_user.setdefault(f.user_id, []).append(f)

    cache: dict[tuple[str, date_type], tuple[date_type, float] | None] = {}
    filled = 0
    for uid, user_funds in by_user.items():
        if uid is None:
            continue
        set_actor(uid, "auto")
        changed = 0
        for fund in user_funds:
            for m, sup in await _fund_purchases(db, fund):
                if _has_units(sup) or (sup is not None and sup.price_source == SOURCE_BROKER):
                    continue
                on = m.bank_date or m.date
                if on >= today:
                    continue
                key = (fund.ticker, on)
                if key not in cache:
                    try:
                        cache[key] = await fetch(fund.ticker, on)
                    except Exception:
                        cache[key] = None
                got = cache[key]
                if got is None or got[0] >= today or got[1] <= 0:
                    continue   # aún no hay cierre de una sesión terminada
                if sup is None:
                    sup = InvestmentPurchase(movement_id=m.id)
                    db.add(sup)
                sup.price_at_purchase = got[1]  # type: ignore[assignment]
                sup.units = float(m.money) / got[1]  # type: ignore[assignment]
                sup.price_source = SOURCE_YAHOO
                changed += 1
        if changed:
            await write_log(uid, "purchase", None, "update",
                            f"Precio estimado de Yahoo para {changed} compra(s) pendiente(s)",
                            source="auto")
            await db.commit()
            filled += changed
    return filled


@router.get("/funds", response_model=list[FundRead])
async def list_funds(db: AsyncSession = Depends(get_db), user: User = Depends(current_active_user)):
    return await _load_all_funds(db, user.id)


def _fund_snap(f: InvestmentFund) -> dict:
    return {
        "name": f.name, "ticker": f.ticker, "color": f.color,
        "current_price": float(f.current_price) if f.current_price is not None else None,
        "current_value_override": float(f.current_value_override) if f.current_value_override is not None else None,
    }


@router.post("/funds", response_model=FundRead, status_code=201)
async def create_fund(body: FundCreate, db: AsyncSession = Depends(get_db), user: User = Depends(current_active_user)):
    await ensure_owned(db, user.id, body.model_dump())
    fund = InvestmentFund(**body.model_dump(), user_id=user.id)
    db.add(fund)
    await db.flush()
    await write_log(user.id, "fund", fund.id, "create",
              f"Fondo creado: {fund.name}" + (f" ({fund.ticker})" if fund.ticker else ""),
              after=_fund_snap(fund))
    await db.commit()
    await db.refresh(fund)
    return _compute_fund(fund, [], {})


@router.put("/funds/{fund_id}", response_model=FundRead)
async def update_fund(fund_id: int, body: FundPatch, db: AsyncSession = Depends(get_db), user: User = Depends(current_active_user)):
    fund = await db.get(InvestmentFund, fund_id)
    if not fund or fund.user_id != user.id:
        raise HTTPException(404, "Fondo no encontrado")
    changes = body.model_dump(exclude_unset=True)
    await ensure_owned(db, user.id, changes)
    before = {k: _fund_snap(fund)[k] for k in changes if k in _fund_snap(fund)}
    for k, v in changes.items():
        setattr(fund, k, v)
    await write_log(user.id, "fund", fund.id, "update",
              f"Fondo editado: {fund.name}",
              before=before, after={k: _fund_snap(fund)[k] for k in changes if k in _fund_snap(fund)})
    await db.commit()
    all_funds = await _load_all_funds(db, user.id)
    return next(f for f in all_funds if f.id == fund_id)


@router.delete("/funds/{fund_id}", status_code=204)
async def delete_fund(fund_id: int, db: AsyncSession = Depends(get_db), user: User = Depends(current_active_user)):
    fund = await db.get(InvestmentFund, fund_id)
    if not fund or fund.user_id != user.id:
        raise HTTPException(404, "Fondo no encontrado")
    await write_log(user.id, "fund", fund.id, "delete",
              f"Fondo eliminado: {fund.name}",
              before=_fund_snap(fund))
    await db.delete(fund)
    await db.commit()


@router.post("/funds/{fund_id}/fetch-price", response_model=FundRead)
async def fetch_current_price(fund_id: int, db: AsyncSession = Depends(get_db), user: User = Depends(current_active_user)):
    fund = await db.get(InvestmentFund, fund_id)
    if not fund or fund.user_id != user.id:
        raise HTTPException(404, "Fondo no encontrado")
    if not fund.ticker:
        raise HTTPException(400, "El fondo no tiene ticker configurado")
    try:
        price = await _yahoo_current(fund.ticker)
    except Exception as e:
        raise HTTPException(502, f"Error al obtener precio: {e}")
    fund.current_price = price  # type: ignore[assignment]
    await db.commit()
    all_funds = await _load_all_funds(db, user.id)
    return next(f for f in all_funds if f.id == fund_id)


@router.put("/purchases/{movement_id}", response_model=PurchaseRead)
async def upsert_purchase_supplement(movement_id: int, body: PurchasePatch, db: AsyncSession = Depends(get_db), user: User = Depends(current_active_user)):
    """Lo que se mete a mano es lo del bróker y queda confirmado. Mandan las participaciones:
    el precio sale de importe ÷ participaciones (si solo llega el precio, al revés)."""
    movement = await db.get(Movement, movement_id)
    if not movement or movement.user_id != user.id:
        raise HTTPException(404, "Movimiento no encontrado")

    sup_res = await db.execute(
        select(InvestmentPurchase).where(InvestmentPurchase.movement_id == movement_id)
    )
    sup = sup_res.scalar_one_or_none()
    if sup is None:
        sup = InvestmentPurchase(movement_id=movement_id)
        db.add(sup)

    data = body.model_dump(exclude_unset=True)
    money = float(movement.money)
    units, price = data.get("units"), data.get("price_at_purchase")
    if units is not None:
        if units <= 0:
            raise HTTPException(400, "Las participaciones tienen que ser mayores que cero")
        sup.units = units  # type: ignore[assignment]
        sup.price_at_purchase = money / units  # type: ignore[assignment]
    elif price is not None:
        if price <= 0:
            raise HTTPException(400, "El precio tiene que ser mayor que cero")
        sup.price_at_purchase = price  # type: ignore[assignment]
        sup.units = money / price  # type: ignore[assignment]
    else:
        sup.units = None
        sup.price_at_purchase = None
    sup.price_source = SOURCE_BROKER if sup.units is not None else None

    units_str = f"{float(sup.units):.6g} uds" if sup.units else ""
    price_str = f"@ {float(sup.price_at_purchase):.4f}€" if sup.price_at_purchase else ""
    await write_log(user.id, "purchase", movement_id, "update",
              f"Compra confirmada con el bróker: {movement.name} {units_str} {price_str}".strip(),
              after={"units": float(sup.units) if sup.units else None,
                     "price_at_purchase": float(sup.price_at_purchase) if sup.price_at_purchase else None,
                     "price_source": sup.price_source})
    await db.commit()
    await db.refresh(sup)
    return _purchase_read(movement, sup)


@router.delete("/purchases/{movement_id}", status_code=204)
async def delete_purchase_supplement(movement_id: int, db: AsyncSession = Depends(get_db), user: User = Depends(current_active_user)):
    movement = await db.get(Movement, movement_id)
    if not movement or movement.user_id != user.id:
        raise HTTPException(404, "Movimiento no encontrado")
    sup_res = await db.execute(
        select(InvestmentPurchase).where(InvestmentPurchase.movement_id == movement_id)
    )
    sup = sup_res.scalar_one_or_none()
    if sup:
        await write_log(user.id, "purchase", movement_id, "delete",
                  f"Compra eliminada: {movement.name}",
                  before={"units": float(sup.units) if sup.units else None,
                          "price_at_purchase": float(sup.price_at_purchase) if sup.price_at_purchase else None})
        await db.delete(sup)
        await db.commit()


@router.post("/purchases/{movement_id}/fetch-price", response_model=PurchaseRead)
async def fetch_purchase_price(movement_id: int, db: AsyncSession = Depends(get_db), user: User = Depends(current_active_user)):
    movement = await db.get(Movement, movement_id)
    if not movement or movement.user_id != user.id:
        raise HTTPException(404, "Movimiento no encontrado")

    fund_res = await db.execute(
        select(InvestmentFund).where(InvestmentFund.movement_type_id == movement.movement_type_id,
                                     InvestmentFund.user_id == user.id)
    )
    fund = fund_res.scalars().first()
    if not fund or not fund.ticker:
        raise HTTPException(400, "El fondo no tiene ticker configurado")

    sup_res = await db.execute(
        select(InvestmentPurchase).where(InvestmentPurchase.movement_id == movement_id)
    )
    sup = sup_res.scalar_one_or_none()
    if _is_confirmed(sup):
        raise HTTPException(409, "Esta compra está confirmada con el bróker; no se cambia por el precio de Yahoo")

    try:
        price = await _yahoo_historical(fund.ticker, movement.bank_date or movement.date)
    except Exception as e:
        raise HTTPException(502, f"Error al obtener precio histórico: {e}")

    if sup is None:
        sup = InvestmentPurchase(movement_id=movement_id)
        db.add(sup)

    sup.price_at_purchase = price  # type: ignore
    sup.units = float(movement.money) / price  # type: ignore
    sup.price_source = SOURCE_YAHOO
    await db.commit()
    await db.refresh(sup)
    return _purchase_read(movement, sup)


@router.get("/summary")
async def get_summary(db: AsyncSession = Depends(get_db), user: User = Depends(current_active_user)):
    return summarize(await _load_all_funds(db, user.id))


def summarize(funds: list[FundRead]) -> dict:
    """Mismo criterio que la tarjeta de cada fondo: las compras pendientes ya van dentro de
    `current_value` a lo que costaron. La ganancia solo cuenta los fondos que tienen valor, para
    no restar como pérdida lo invertido en un fondo al que le falta el precio actual."""
    total_invested = sum(f.total_invested for f in funds)
    valued = [f for f in funds if f.current_value is not None]
    has_value = bool(valued)
    total_current = sum(f.current_value for f in valued)  # type: ignore[misc]
    invested_valued = sum(f.total_invested for f in valued)
    gain = total_current - invested_valued
    return {
        "total_invested": total_invested,
        "total_current_value": total_current if has_value else None,
        "pending_invested": sum(f.pending_invested for f in funds),
        "gain_eur": gain if has_value else None,
        "gain_pct": gain / invested_valued * 100 if has_value and invested_valued > 0 else None,
    }


# ── Cuadrar con el bróker ─────────────────────────────────────────────────────

def reconcile_plan(purchases: list[tuple], broker_units: float) -> tuple[dict, list[ReconcileLine]]:
    """Reparte la diferencia con el bróker entre las compras estimadas, proporcional a sus
    participaciones, para que el total coincida. Las confirmadas y las pendientes no se tocan."""
    confirmed = [(m, s) for m, s in purchases if _is_confirmed(s)]
    estimated = [(m, s) for m, s in purchases if _has_units(s) and not _is_confirmed(s)]
    confirmed_units = sum(float(s.units) for _, s in confirmed)
    estimated_units = sum(float(s.units) for _, s in estimated)
    caulky_units = confirmed_units + estimated_units
    info = {
        "caulky_units": caulky_units,
        "broker_units": broker_units,
        "difference": broker_units - caulky_units,
        "confirmed_units": confirmed_units,
        "estimated_units": estimated_units,
        "pending_count": sum(1 for _, s in purchases if not _has_units(s)),
    }
    target = broker_units - confirmed_units
    if not estimated or estimated_units <= 0 or target <= 0:
        return info, []
    factor = target / estimated_units
    lines: list[ReconcileLine] = []
    acc = 0.0
    for i, (m, s) in enumerate(estimated):
        before = float(s.units)
        # La última se lleva el redondeo para que la suma dé justo lo del bróker
        after = round(target - acc, 6) if i == len(estimated) - 1 else round(before * factor, 6)
        acc += after
        lines.append(ReconcileLine(
            movement_id=m.id, date=m.bank_date or m.date, amount_eur=float(m.money),
            units_before=before, units_after=after, price_after=float(m.money) / after,
        ))
    return info, lines


@router.post("/funds/{fund_id}/reconcile", response_model=ReconcileRead)
async def reconcile_fund(fund_id: int, body: ReconcileBody, db: AsyncSession = Depends(get_db),
                         user: User = Depends(current_active_user)):
    """Sin `apply` solo enseña la diferencia y el reparto propuesto; con `apply` lo guarda."""
    fund = await db.get(InvestmentFund, fund_id)
    if not fund or fund.user_id != user.id:
        raise HTTPException(404, "Fondo no encontrado")
    if body.broker_units <= 0:
        raise HTTPException(400, "Las participaciones del bróker tienen que ser mayores que cero")

    purchases = await _fund_purchases(db, fund)
    info, lines = reconcile_plan(purchases, body.broker_units)

    if body.apply:
        if not lines:
            if info["estimated_units"] <= 0:
                raise HTTPException(400, "No hay compras estimadas que ajustar: todas están confirmadas o pendientes")
            raise HTTPException(400, "Las participaciones confirmadas ya suman lo que dice el bróker o más")
        sups = {m.id: s for m, s in purchases}
        for ln in lines:
            s = sups[ln.movement_id]
            s.units = ln.units_after  # type: ignore[assignment]
            s.price_at_purchase = ln.price_after  # type: ignore[assignment]
            s.price_source = SOURCE_YAHOO   # siguen siendo estimadas, ya cuadradas
        await write_log(user.id, "fund", fund.id, "update",
                        f"Cuadre con el bróker: {fund.name} {info['caulky_units']:.4f} → "
                        f"{body.broker_units:.4f} participaciones",
                        before={"units": info["caulky_units"]}, after={"units": body.broker_units})
        await db.commit()

    return ReconcileRead(**info, applied=body.apply, lines=lines)
