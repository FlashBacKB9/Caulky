import uuid
from datetime import date
from sqlalchemy import Date, ForeignKey, Numeric, String, Uuid
from sqlalchemy.orm import Mapped, mapped_column
from app.database import Base


class HuchaMove(Base):
    """Dinero que pasa de una hucha a otra (o desde la cuenta «sin repartir»).

    No es un movimiento: no sale en Movimientos ni cuenta como gasto o ingreso; solo cambia
    qué hucha tiene el dinero. Se ve en el historial de cada hucha.
    """
    __tablename__ = "hucha_moves"

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    date: Mapped[date] = mapped_column(Date, nullable=False)
    from_account_id: Mapped[int] = mapped_column(
        ForeignKey("accounts.id", ondelete="CASCADE"), nullable=False, index=True
    )
    to_account_id: Mapped[int] = mapped_column(
        ForeignKey("accounts.id", ondelete="CASCADE"), nullable=False, index=True
    )
    money: Mapped[float] = mapped_column(Numeric(12, 2), nullable=False)
    note: Mapped[str | None] = mapped_column(String(255), nullable=True)
