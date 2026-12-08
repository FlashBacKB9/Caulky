import uuid
from sqlalchemy import ForeignKey, String, UniqueConstraint, Uuid
from sqlalchemy.orm import Mapped, mapped_column, relationship
from app.database import Base


class Tag(Base):
    """Etiqueta libre para agrupar movimientos de cualquier tipo y cuenta.

    Sirve para seguir algo que no es una categoría: un regalo a medias («Cumple David 2026»),
    un gasto que se repite con varios tipos («Seguro coche»), un viaje… Un movimiento puede
    llevar varias. El nombre es único por usuario (sin distinguir mayúsculas).
    """
    __tablename__ = "tags"
    __table_args__ = (UniqueConstraint("user_id", "name", name="uq_tags_user_name"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(80), nullable=False)
    color: Mapped[str | None] = mapped_column(String(20), nullable=True)
    user_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("users.id", ondelete="CASCADE"), nullable=True, index=True
    )

    # Borrar la etiqueta se lleva sus enlaces (también en SQLite, que no borra en cascada)
    links: Mapped[list["MovementTag"]] = relationship(
        back_populates="tag", cascade="all, delete-orphan"
    )


class MovementTag(Base):
    """Un movimiento lleva una etiqueta."""
    __tablename__ = "movement_tags"
    __table_args__ = (UniqueConstraint("movement_id", "tag_id", name="uq_movement_tags"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    movement_id: Mapped[int] = mapped_column(
        ForeignKey("movements.id", ondelete="CASCADE"), nullable=False, index=True
    )
    tag_id: Mapped[int] = mapped_column(
        ForeignKey("tags.id", ondelete="CASCADE"), nullable=False, index=True
    )

    movement: Mapped["Movement"] = relationship(back_populates="tag_links")
    tag: Mapped["Tag"] = relationship(back_populates="links")
