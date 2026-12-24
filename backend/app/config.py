import os
import secrets
from pathlib import Path
from pydantic import Field, field_validator
from pydantic_settings import BaseSettings

_BACKEND = Path(__file__).parent.parent
_OLD_SECRET_FILE = _BACKEND / ".secret_key"
# En Docker lo único que persiste es la carpeta de adjuntos: la clave va ahí para que no
# cambie en cada despliegue (con ella se cifran las claves de IA)
_SECRET_FILE = Path(os.environ.get("CAULKY_UPLOADS_DIR") or _BACKEND / "uploads") / ".secret_key"


def _load_or_create_secret() -> str:
    for path in (_OLD_SECRET_FILE, _SECRET_FILE):
        if path.exists() and (saved := path.read_text().strip()):
            return saved
    key = secrets.token_hex(32)
    _SECRET_FILE.parent.mkdir(parents=True, exist_ok=True)
    _SECRET_FILE.write_text(key)
    _SECRET_FILE.chmod(0o600)
    return key


class Settings(BaseSettings):
    DATABASE_URL: str = "postgresql+asyncpg://postgres:spendly@localhost:5432/spendly"
    CORS_ORIGINS: str = "http://localhost:5173"
    SECRET_KEY: str = Field(default_factory=_load_or_create_secret)
    GOOGLE_CLIENT_ID: str = ""
    GOOGLE_CLIENT_SECRET: str = ""
    COOKIE_SECURE: bool = False  # Set True in production (requires HTTPS)

    @field_validator("SECRET_KEY", mode="after")
    @classmethod
    def _never_empty(cls, value: str) -> str:
        # Compose pasa "" cuando la variable no está definida: es como si no viniera
        return value.strip() or _load_or_create_secret()

    @property
    def cors_origins_list(self) -> list[str]:
        return [o.strip() for o in self.CORS_ORIGINS.split(",") if o.strip()]

    model_config = {"env_file": ".env"}


settings = Settings()
