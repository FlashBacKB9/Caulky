import uuid
from typing import Optional
from fastapi import Depends, Request, Response
from fastapi.security import OAuth2PasswordRequestForm
from fastapi_users import BaseUserManager, InvalidPasswordException, UUIDIDMixin
from fastapi_users.db import SQLAlchemyUserDatabase
from sqlalchemy.ext.asyncio import AsyncSession
from app.database import get_db
from app.models.user import User
from app.config import settings
from app.auth.login_guard import client_ip
from app.auth.sessions import close_sessions
from app.services.audit import write_log


# Longitud mínima de las contraseñas nuevas (las que ya existen siguen valiendo)
MIN_PASSWORD = 12


async def get_user_db(session: AsyncSession = Depends(get_db)):
    yield SQLAlchemyUserDatabase(session, User)


class UserManager(UUIDIDMixin, BaseUserManager[User, uuid.UUID]):
    reset_password_token_secret = settings.SECRET_KEY
    verification_token_secret = settings.SECRET_KEY

    async def validate_password(self, password: str, user) -> None:
        from app.services.admin import DEMO_EMAIL  # noqa: PLC0415 (import circular)
        if user.email.lower() == DEMO_EMAIL:
            return   # la cuenta demo es pública a propósito
        if len(password) < MIN_PASSWORD:
            raise InvalidPasswordException(
                reason=f"La contraseña debe tener al menos {MIN_PASSWORD} caracteres")

    async def update(self, user_update, user: User, safe: bool = False,
                     request: Optional[Request] = None) -> User:
        """Cambiar la contraseña o el email pide la contraseña actual: una sesión robada no
        debe bastar para quedarse con la cuenta."""
        new_email = user_update.email is not None and user_update.email != user.email
        if user_update.password is not None or new_email:
            ok, _ = self.password_helper.verify_and_update(
                user_update.current_password or "", user.hashed_password)
            if not ok:
                raise InvalidPasswordException(reason="La contraseña actual no es correcta")
        return await super().update(user_update, user, safe=safe, request=request)

    async def on_after_update(self, user: User, update_dict: dict, request: Optional[Request] = None):
        if "password" in update_dict:
            # Fuera las demás sesiones; la que hace el cambio sigue abierta
            from app.auth.setup import cookie_transport  # noqa: PLC0415 (import circular)
            token = request.cookies.get(cookie_transport.cookie_name) if request else None
            await close_sessions(self.user_db.session, user.id, keep_token=token)

    async def on_after_register(self, user: User, request: Optional[Request] = None):
        # La primera cuenta real de la instalación queda como administradora
        from app.services.admin import ensure_admin  # noqa: PLC0415 (import circular)
        await ensure_admin(self.user_db.session)

    async def on_after_login(self, user: User, request: Optional[Request] = None,
                             response: Optional[Response] = None):
        await write_log(user.id, "auth", None, "login", f"Inicio de sesión desde {client_ip.get()}")

    async def authenticate(self, credentials: OAuth2PasswordRequestForm) -> Optional[User]:
        user = await super().authenticate(credentials)
        if user is None:
            await self._log_failed_login(credentials.username)
        return user

    async def _log_failed_login(self, email: str) -> None:
        """El intento fallido va al historial del dueño de ese email; si el email no existe,
        al del administrador, para que vea quién lo intenta."""
        from app.services.admin import ensure_admin  # noqa: PLC0415 (import circular)
        ip = client_ip.get()
        try:
            owner = await self.get_by_email(email)
            summary = f"Inicio de sesión fallido desde {ip}"
        except Exception:
            owner = await ensure_admin(self.user_db.session)
            summary = f"Inicio de sesión fallido con un email que no existe ({email[:80]}) desde {ip}"
        if owner:
            await write_log(owner.id, "auth", None, "login_failed", summary)

    async def on_after_forgot_password(self, user: User, token: str, request: Optional[Request] = None):
        pass


async def get_user_manager(user_db=Depends(get_user_db)):
    yield UserManager(user_db)
