"""Reparto entre huchas.

Un tipo de ahorro (p. ej. «Ahorro Privado») vinculado a una cuenta «sin repartir»
(`Account.hucha_pool`) puede repartir cada movimiento entre varias huchas. El movimiento
guarda el importe total como siempre; `movement_huchas` guarda cuánto va a cada hucha, con el
mismo signo que el movimiento (en negativo se saca dinero de ellas). Lo que no se reparte se
queda en la cuenta «sin repartir». Así, el gasto del mes y las estadísticas no cambian: solo
cambia en qué hucha acaba el dinero.

Mover dinero entre huchas, o repartir lo que quedó sin repartir, no son movimientos: van a
`hucha_moves` y solo se ven en el historial de las huchas (ver `move`).
"""
from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.account import Account
from app.models.movement import Movement
from app.models.movement_hucha import MovementHucha
from app.models.movement_type import MovementType

HUCHA_CATEGORY = "hucha"


async def pool_for_type(db: AsyncSession, type_id: int | None) -> Account | None:
    """Cuenta «sin repartir» del tipo, o None si el tipo no reparte entre huchas."""
    if type_id is None:
        return None
    mt = await db.get(MovementType, type_id)
    if not mt or mt.linked_account_id is None:
        return None
    acc = await db.get(Account, mt.linked_account_id)
    return acc if acc is not None and acc.hucha_pool else None


async def apply_huchas(db: AsyncSession, user_id, mv: Movement, parts: list[dict]) -> None:
    """Valida y aplica el reparto. Una lista vacía quita el reparto (todo a «sin repartir»)."""
    by_acc: dict[int, float] = {}
    for p in parts:
        aid = int(p["account_id"])
        by_acc[aid] = by_acc.get(aid, 0.0) + abs(float(p["money"]))
    by_acc = {k: round(v, 2) for k, v in by_acc.items() if round(v, 2) != 0}
    if not by_acc:
        mv.huchas = []
        return
    if mv.is_transfer or mv.credit_cycle_end is not None:
        raise HTTPException(400, "Un traspaso no se reparte entre huchas")
    if mv.splits:
        raise HTTPException(400, "Un movimiento con categoría múltiple no se reparte entre huchas")
    pool = await pool_for_type(db, mv.movement_type_id)
    if pool is None:
        raise HTTPException(400, "Este tipo de movimiento no reparte entre huchas")
    res = await db.execute(select(Account).where(Account.id.in_(by_acc), Account.user_id == user_id))
    accs = res.scalars().all()
    if len(accs) != len(by_acc) or any(a.category != HUCHA_CATEGORY or a.hucha_pool for a in accs):
        raise HTTPException(400, "Hucha no válida")
    total = abs(float(mv.money))
    if sum(by_acc.values()) > total + 0.005:
        raise HTTPException(400, "El reparto entre huchas supera el importe del movimiento")
    sign = -1 if float(mv.money) < 0 else 1
    mv.huchas = [MovementHucha(account_id=k, money=sign * v) for k, v in by_acc.items()]


async def keep_huchas_consistent(db: AsyncSession, mv: Movement, old_money: float, old_type: int | None) -> None:
    """Tras editar un movimiento sin tocar su reparto: si deja de ser de un tipo que reparte
    (o pasa a traspaso) se quita; si cambia el importe, se ajusta en proporción."""
    if not mv.huchas:
        return
    if mv.is_transfer or mv.movement_type_id != old_type and await pool_for_type(db, mv.movement_type_id) is None:
        mv.huchas = []
        return
    new_money = float(mv.money)
    if new_money == old_money:
        return
    if old_money == 0 or (new_money < 0) != (old_money < 0):
        mv.huchas = []
        return
    ratio = new_money / old_money
    for h in mv.huchas:
        h.money = round(float(h.money) * ratio, 2)


async def activate(db: AsyncSession, user_id, type_id: int) -> Account:
    """Convierte un tipo vinculado a una hucha en un tipo que reparte entre huchas.

    Crea la cuenta «sin repartir», vincula el tipo a ella y apunta todo lo que el tipo había
    llevado a su hucha como reparto a esa misma hucha, de modo que ningún saldo cambia.
    """
    mt = await db.get(MovementType, type_id)
    if not mt or mt.user_id != user_id:
        raise HTTPException(404, "Tipo no encontrado")
    old = await db.get(Account, mt.linked_account_id) if mt.linked_account_id else None
    if old is None or old.category != HUCHA_CATEGORY:
        raise HTTPException(400, "El tipo tiene que estar vinculado a una hucha")
    if old.hucha_pool:
        return old
    max_order = (await db.execute(
        select(Account.sort_order).where(Account.user_id == user_id).order_by(Account.sort_order.desc()).limit(1)
    )).scalar() or 0
    pool = Account(
        name=f"{mt.name} · sin repartir", description="Ahorro aún no repartido entre las huchas",
        color="#9ca3af", icon="piggy-bank", initial_balance=0, sort_order=max_order + 1,
        category=HUCHA_CATEGORY, hucha_pool=True, user_id=user_id,
    )
    db.add(pool)
    await db.flush()
    res = await db.execute(
        select(Movement).where(
            Movement.movement_type_id == mt.id, Movement.user_id == user_id, Movement.is_transfer == False,
        )
    )
    for mv in res.scalars().all():
        if float(mv.money) != 0 and not mv.huchas:
            mv.huchas = [MovementHucha(account_id=old.id, money=float(mv.money))]
    mt.linked_account_id = pool.id
    return pool


async def move(db: AsyncSession, user_id, items: list[dict], when) -> list["HuchaMove"]:
    """Pasa dinero entre huchas (o desde «sin repartir»). Todo o nada: comprueba que cada
    origen tiene saldo suficiente contando los demás pasos de la misma operación."""
    from app.models.hucha_move import HuchaMove
    from app.routers.accounts import _compute_balances  # evita import circular

    ids = {int(i["from_account_id"]) for i in items} | {int(i["to_account_id"]) for i in items}
    res = await db.execute(select(Account).where(Account.id.in_(ids), Account.user_id == user_id))
    accs = {a.id: a for a in res.scalars().all()}
    if len(accs) != len(ids) or any(a.category != HUCHA_CATEGORY for a in accs.values()):
        raise HTTPException(status_code=422, detail="Solo se puede mover dinero entre huchas")
    balances = await _compute_balances(db, user_id)
    left = {aid: float(a.initial_balance) + balances.get(aid, 0.0) for aid, a in accs.items()}
    out = []
    for i in items:
        src, dst, money = int(i["from_account_id"]), int(i["to_account_id"]), round(float(i["money"]), 2)
        if src == dst:
            raise HTTPException(status_code=422, detail="Elige dos huchas distintas")
        if money <= 0:
            raise HTTPException(status_code=422, detail="El importe tiene que ser mayor que 0")
        if money > left[src] + 0.004:
            raise HTTPException(status_code=422, detail=f"En {accs[src].name} solo hay {left[src]:.2f}")
        left[src] -= money
        left[dst] += money
        hm = HuchaMove(user_id=user_id, date=when, from_account_id=src, to_account_id=dst,
                       money=money, note=(i.get("note") or None))
        db.add(hm)
        out.append(hm)
    await db.flush()
    return out
