from __future__ import annotations
from datetime import date, datetime
from typing import Optional
from pydantic import BaseModel

# Alias avoids Python 3.14 shadowing: a field named 'date' with default=None
# overwrites 'date' in the class namespace before pydantic resolves annotations.
_Date = date


class MovementFileRead(BaseModel):
    id: int
    original_name: str
    mime_type: str
    created_at: datetime

    model_config = {"from_attributes": True}


class MovementSplitIn(BaseModel):
    movement_type_id: int
    money: float


class MovementSplitRead(MovementSplitIn):
    model_config = {"from_attributes": True}


class MovementHuchaIn(BaseModel):
    """Cuánto de un movimiento de ahorro va a una hucha (con el signo del movimiento)."""
    account_id: int
    money: float


class MovementHuchaRead(MovementHuchaIn):
    model_config = {"from_attributes": True}


class TagShareIn(BaseModel):
    """Parte de un movimiento que le toca a una de sus etiquetas: un porcentaje o una cantidad a
    mano, o uno de los tipos de su categoría múltiple. Los dos vacíos = repartir solo."""
    tag_id: int
    percent: Optional[float] = None
    # Cantidad exacta en euros, en positivo
    amount: Optional[float] = None
    movement_type_id: Optional[int] = None


class TagShareRead(TagShareIn):
    # Lo que cuenta en la etiqueta (0–1) y si salió solo, sin elegirlo
    fraction: float = 1.0
    auto: bool = True


class MovementBase(BaseModel):
    name: str
    money: float
    date: _Date
    bank_date: Optional[_Date] = None
    movement_type_id: Optional[int] = None
    account_id: Optional[int] = None
    paid: bool = True
    no_count: bool = False
    notes: Optional[str] = None
    is_transfer: bool = False
    from_account_id: Optional[int] = None
    is_shared: bool = False
    shared_between: Optional[int] = None
    my_share: Optional[float] = None


class MovementCreate(MovementBase):
    # Categoría múltiple: si se envía, el importe y el tipo salen de las partes
    splits: Optional[list[MovementSplitIn]] = None
    # Reparto entre huchas (solo tipos vinculados a una cuenta «sin repartir»)
    huchas: Optional[list[MovementHuchaIn]] = None
    # Etiquetas (ids de /tags)
    tag_ids: Optional[list[int]] = None
    # Reparto entre etiquetas; si viene, también dice qué etiquetas lleva
    tag_shares: Optional[list[TagShareIn]] = None


class MovementUpdate(BaseModel):
    """All fields optional — supports partial (field-only) updates."""
    # Solo para confirmar un borrador (False); al confirmarlo pasa a contar
    draft: Optional[bool] = None
    name: Optional[str] = None
    money: Optional[float] = None
    date: Optional[_Date] = None
    bank_date: Optional[_Date] = None
    movement_type_id: Optional[int] = None
    account_id: Optional[int] = None
    is_transfer: Optional[bool] = None
    from_account_id: Optional[int] = None
    paid: Optional[bool] = None
    no_count: Optional[bool] = None
    notes: Optional[str] = None
    is_shared: Optional[bool] = None
    shared_between: Optional[int] = None
    my_share: Optional[float] = None
    # None = sin cambios; [] = quitar la división
    splits: Optional[list[MovementSplitIn]] = None
    # None = sin cambios; [] = todo a «sin repartir»
    huchas: Optional[list[MovementHuchaIn]] = None
    # None = sin cambios; [] = quitar todas
    tag_ids: Optional[list[int]] = None
    # None = sin cambios; si viene, también dice qué etiquetas lleva
    tag_shares: Optional[list[TagShareIn]] = None


class MovementRead(MovementBase):
    id: int
    # Gasto detectado en el móvil, pendiente de confirmar
    draft: bool = False
    dinero: float = 0.0
    label: str = "Gasto"
    color: str = "#6b7280"
    files: list[MovementFileRead] = []
    splits: list[MovementSplitRead] = []
    huchas: list[MovementHuchaRead] = []
    tag_ids: list[int] = []
    tag_shares: list[TagShareRead] = []
    from_account_id: Optional[int] = None
    credit_cycle_end: Optional[_Date] = None
    credit_cycle_start: Optional[_Date] = None

    model_config = {"from_attributes": True}
