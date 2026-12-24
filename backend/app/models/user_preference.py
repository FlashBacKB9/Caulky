import uuid
from sqlalchemy import ForeignKey, String, Text
from sqlalchemy import TypeDecorator, Uuid
from sqlalchemy.orm import Mapped, mapped_column
from app.database import Base


class PrefText(TypeDecorator):
    """Descifra al leer. Al escribir, quien guarda pasa por `stored_value(clave, valor)`."""
    impl = Text
    cache_ok = True

    def process_result_value(self, value, dialect):
        from app.services.secret_crypto import decrypt
        return value if value is None else decrypt(value)


class UserPreference(Base):
    __tablename__ = "user_preferences"

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    key: Mapped[str] = mapped_column(String(200), nullable=False)
    value: Mapped[str] = mapped_column(PrefText, nullable=False, server_default="")
