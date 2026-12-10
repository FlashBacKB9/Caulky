import uuid
from datetime import date, datetime

from sqlalchemy import Date, DateTime, ForeignKey, Numeric, String, Text, UniqueConstraint, Uuid, func
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


class DetectedNotice(Base):
    """Aviso de pago del móvil que no se supo leer: espera a que el usuario diga qué es."""
    __tablename__ = "detected_notices"
    __table_args__ = (UniqueConstraint("user_id", "ref", name="uq_detected_notices_user_ref"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    ref: Mapped[str] = mapped_column(String(200), nullable=False)
    app: Mapped[str] = mapped_column(String(200), nullable=False)
    channel: Mapped[str] = mapped_column(String(200), nullable=False, default="")
    title: Mapped[str] = mapped_column(String(500), nullable=False, default="")
    text: Mapped[str] = mapped_column(Text, nullable=False, default="")
    day: Mapped[date] = mapped_column(Date, nullable=False)
    # Importe que parece llevar (el primero que se ve), para enseñarlo
    amount: Mapped[float | None] = mapped_column(Numeric(12, 2), nullable=True)
    status: Mapped[str] = mapped_column(String(12), nullable=False, default="pending")  # pending | done | dismissed
    movement_id: Mapped[int | None] = mapped_column(ForeignKey("movements.id", ondelete="SET NULL"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    user_id: Mapped[uuid.UUID] = mapped_column(Uuid, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)


class DetectionRule(Base):
    """Cómo leer un tipo de aviso, aprendido de uno que el usuario marcó a mano.

    `pattern` se aplica a «título + salto de línea + texto» y tiene el grupo `amount` y,
    si se marcó, `name`; si no, el movimiento se llama `name`.
    """
    __tablename__ = "detection_rules"

    id: Mapped[int] = mapped_column(primary_key=True)
    app: Mapped[str] = mapped_column(String(200), nullable=False)
    pattern: Mapped[str] = mapped_column(Text, nullable=False)
    sample: Mapped[str] = mapped_column(Text, nullable=False, default="")
    name: Mapped[str | None] = mapped_column(String(200), nullable=True)
    account_id: Mapped[int | None] = mapped_column(ForeignKey("accounts.id", ondelete="SET NULL"), nullable=True)
    movement_type_id: Mapped[int | None] = mapped_column(ForeignKey("movement_types.id", ondelete="SET NULL"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    user_id: Mapped[uuid.UUID] = mapped_column(Uuid, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
