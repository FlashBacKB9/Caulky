from sqlalchemy import ForeignKey, Numeric
from sqlalchemy.orm import Mapped, mapped_column, relationship
from app.database import Base


class MovementHucha(Base):
    """Parte de un movimiento de ahorro que va a una hucha concreta.

    Solo en movimientos cuyo tipo está vinculado a una cuenta «sin repartir» (`hucha_pool`).
    Lleva el mismo signo que el movimiento: en positivo mete dinero en la hucha y en negativo
    lo saca. Lo que no se reparte se queda en la cuenta «sin repartir».
    """
    __tablename__ = "movement_huchas"

    id: Mapped[int] = mapped_column(primary_key=True)
    movement_id: Mapped[int] = mapped_column(
        ForeignKey("movements.id", ondelete="CASCADE"), nullable=False, index=True
    )
    account_id: Mapped[int] = mapped_column(
        ForeignKey("accounts.id", ondelete="CASCADE"), nullable=False, index=True
    )
    money: Mapped[float] = mapped_column(Numeric(12, 2), nullable=False)

    movement: Mapped["Movement"] = relationship(back_populates="huchas")
