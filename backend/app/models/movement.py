import uuid
from datetime import date
from sqlalchemy import Boolean, Date, ForeignKey, Integer, Numeric, String, Text
from sqlalchemy import Uuid
from sqlalchemy.orm import Mapped, mapped_column, relationship
from app.database import Base


class Movement(Base):
    __tablename__ = "movements"

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    money: Mapped[float] = mapped_column(Numeric(12, 2), nullable=False)
    date: Mapped[date] = mapped_column(Date, nullable=False)
    bank_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    movement_type_id: Mapped[int | None] = mapped_column(
        ForeignKey("movement_types.id"), nullable=True
    )
    paid: Mapped[bool] = mapped_column(Boolean, default=True)
    no_count: Mapped[bool] = mapped_column(Boolean, default=False)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    account_id: Mapped[int | None] = mapped_column(
        ForeignKey("accounts.id"), nullable=True
    )
    is_transfer: Mapped[bool] = mapped_column(Boolean, default=False)
    from_account_id: Mapped[int | None] = mapped_column(
        ForeignKey("accounts.id"), nullable=True
    )
    # Liquidación de tarjeta: fecha de corte del ciclo que cobra este traspaso
    credit_cycle_end: Mapped[date | None] = mapped_column(Date, nullable=True)
    credit_cycle_start: Mapped[date | None] = mapped_column(Date, nullable=True)
    # Borrador: gasto detectado en una notificación del móvil (APK) que falta confirmar. No
    # cuenta en nada (va con no_count) hasta que se confirma; source_ref evita repetirlo.
    draft: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    source_ref: Mapped[str | None] = mapped_column(String(200), nullable=True, index=True)
    is_shared: Mapped[bool] = mapped_column(Boolean, default=False)
    shared_between: Mapped[int | None] = mapped_column(Integer, nullable=True)
    my_share: Mapped[float | None] = mapped_column(Numeric(12, 2), nullable=True)
    user_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("users.id", ondelete="CASCADE"), nullable=True, index=True
    )

    movement_type: Mapped["MovementType | None"] = relationship(back_populates="movements")
    account: Mapped["Account | None"] = relationship(back_populates="movements", foreign_keys=[account_id])
    from_account: Mapped["Account | None"] = relationship(foreign_keys=[from_account_id])
    files: Mapped[list["MovementFile"]] = relationship(
        back_populates="movement", cascade="all, delete-orphan", lazy="selectin"
    )
    # Categoría múltiple: si hay partes, movement_type_id es el tipo de la parte mayor
    splits: Mapped[list["MovementSplit"]] = relationship(
        back_populates="movement", cascade="all, delete-orphan", lazy="selectin",
        order_by="MovementSplit.id",
    )
    # Reparto entre huchas: cuánto va a cada una (el resto queda en la cuenta «sin repartir»)
    huchas: Mapped[list["MovementHucha"]] = relationship(
        back_populates="movement", cascade="all, delete-orphan", lazy="selectin",
        order_by="MovementHucha.id",
    )
    # Etiquetas libres («Seguro coche», «Cumple David 2026»…)
    tag_links: Mapped[list["MovementTag"]] = relationship(
        back_populates="movement", cascade="all, delete-orphan", lazy="selectin",
        order_by="MovementTag.id",
    )
