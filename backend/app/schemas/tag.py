from typing import Optional
from pydantic import BaseModel, field_validator


def _clean_name(v: str) -> str:
    v = " ".join((v or "").split())
    if not v:
        raise ValueError("El nombre no puede estar vacío")
    if len(v) > 80:
        raise ValueError("Máximo 80 caracteres")
    return v


class TagCreate(BaseModel):
    name: str
    color: Optional[str] = None

    @field_validator("name")
    @classmethod
    def _name(cls, v):
        return _clean_name(v)


class TagUpdate(BaseModel):
    name: Optional[str] = None
    color: Optional[str] = None

    @field_validator("name")
    @classmethod
    def _name(cls, v):
        return None if v is None else _clean_name(v)


class TagRead(BaseModel):
    id: int
    name: str
    color: Optional[str] = None
    # Resumen de sus movimientos (sin borradores). `total` = lo que ya cuenta (gastos en
    # negativo, ingresos y devoluciones en positivo); `pending` = lo que está sin pagar o
    # sin contar (p. ej. Bizum que aún no han llegado), con el mismo signo.
    count: int = 0
    spent: float = 0.0
    received: float = 0.0
    total: float = 0.0
    pending: float = 0.0
    pending_count: int = 0
    first_date: Optional[str] = None
    last_date: Optional[str] = None
    # Fecha de sus movimientos más cercana a hoy (antes o después): para ordenar la lista
    nearest_date: Optional[str] = None
    nearest_days: Optional[int] = None

    model_config = {"from_attributes": True}


class TagApply(BaseModel):
    """Poner o quitar etiquetas a varios movimientos de una vez."""
    movement_ids: list[int]
    add: list[int] = []
    remove: list[int] = []
