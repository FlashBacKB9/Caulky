from datetime import date

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.setup import current_active_user
from app.database import get_db
from app.models.user import User
from app.services.detected import create_draft

router = APIRouter(prefix="/detected", tags=["detected"])


class DetectedNotification(BaseModel):
    """Aviso de pago tal cual lo recogió el móvil."""
    ref: str = Field(min_length=1, max_length=200)
    app: str = Field(max_length=200)
    channel: str = Field("", max_length=200)
    title: str = Field("", max_length=500)
    text: str = Field("", max_length=2000)
    # Fecha del aviso en el móvil (su zona horaria)
    date: date


class DetectedResult(BaseModel):
    status: str  # draft | exists | ignored
    movement_id: int | None = None
    name: str | None = None
    money: float | None = None


@router.post("", response_model=DetectedResult)
async def post_detected(body: DetectedNotification, db: AsyncSession = Depends(get_db), user: User = Depends(current_active_user)):
    status, mv = await create_draft(db, user.id, body.ref, body.app, body.channel, body.title, body.text, body.date)
    await db.commit()
    if mv is None:
        return DetectedResult(status=status)
    return DetectedResult(status=status, movement_id=mv.id, name=mv.name, money=float(mv.money))
