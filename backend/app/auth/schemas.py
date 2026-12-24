import uuid
from fastapi_users import schemas


class UserRead(schemas.BaseUser[uuid.UUID]):
    display_name: str | None = None


class UserCreate(schemas.BaseUserCreate):
    display_name: str | None = None


class UserUpdate(schemas.BaseUserUpdate):
    display_name: str | None = None
    # Solo para comprobarla al cambiar la contraseña o el email; no se guarda
    current_password: str | None = None

    def create_update_dict(self):
        return {k: v for k, v in super().create_update_dict().items() if k != "current_password"}

    def create_update_dict_superuser(self):
        return {k: v for k, v in super().create_update_dict_superuser().items() if k != "current_password"}
