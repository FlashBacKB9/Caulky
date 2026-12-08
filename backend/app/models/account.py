import uuid
from sqlalchemy import Boolean, Date, ForeignKey, Numeric, String, Text, Integer
from sqlalchemy import Uuid
from sqlalchemy.orm import Mapped, mapped_column, relationship
from app.database import Base
import datetime


class Account(Base):
    __tablename__ = "accounts"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=True)
    color: Mapped[str] = mapped_column(String(20), nullable=False, default="#6b7280")
    icon: Mapped[str] = mapped_column(String(50), nullable=False, default="wallet")
    initial_balance: Mapped[float] = mapped_column(Numeric(12, 2), nullable=False, default=0)
    sort_order: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    is_main: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    category: Mapped[str] = mapped_column(String(20), nullable=False, default="corriente")
    depreciation_rate: Mapped[float | None] = mapped_column(Numeric(6, 4), nullable=True)
    value_date: Mapped[datetime.date | None] = mapped_column(Date, nullable=True)
    new_car: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    # Cuenta remunerada: subtipo con el que se abonan los intereses y retención aplicada
    interest_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    interest_type_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    interest_tax_rate: Mapped[float | None] = mapped_column(Numeric(5, 4), nullable=True)
    # Tarjeta de crédito: las compras se liquidan de golpe el día de cargo desde la cuenta pagadora
    credit_limit: Mapped[float | None] = mapped_column(Numeric(12, 2), nullable=True)
    credit_cutoff_day: Mapped[int | None] = mapped_column(Integer, nullable=True)
    credit_charge_day: Mapped[int | None] = mapped_column(Integer, nullable=True)
    credit_pay_account_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    credit_auto_charge: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default="true")
    credit_last_cycle_end: Mapped[datetime.date | None] = mapped_column(Date, nullable=True)
    # Últimos 4 dígitos de las tarjetas de esta cuenta, separados por comas («1234, 5678»):
    # con ellos se asignan los gastos detectados en los avisos de pago del móvil
    card_digits: Mapped[str | None] = mapped_column(String(60), nullable=True)
    # Hucha «sin repartir»: recibe el ahorro de su tipo vinculado que no se ha repartido
    # entre las huchas (ver MovementHucha)
    hucha_pool: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    user_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("users.id", ondelete="CASCADE"), nullable=True, index=True
    )

    movements: Mapped[list["Movement"]] = relationship(back_populates="account", foreign_keys="Movement.account_id")
