import datetime
from pydantic import BaseModel, field_validator


class AccountRead(BaseModel):
    id: int
    name: str
    description: str | None
    color: str
    icon: str
    initial_balance: float
    balance: float = 0.0
    sort_order: int
    is_main: bool = False
    category: str = "corriente"
    depreciation_rate: float | None = None
    value_date: datetime.date | None = None
    new_car: bool = False
    interest_enabled: bool = False
    interest_type_id: int | None = None
    interest_tax_rate: float | None = None
    credit_limit: float | None = None
    credit_cutoff_day: int | None = None
    credit_charge_day: int | None = None
    credit_pay_account_id: int | None = None
    credit_auto_charge: bool = True
    credit_last_cycle_end: datetime.date | None = None
    # Crédito disponible: tope + saldo (el saldo de una tarjeta es la deuda, en negativo)
    credit_available: float | None = None
    # Cuenta «sin repartir» de un tipo que reparte entre huchas
    hucha_pool: bool = False
    card_digits: str | None = None

    model_config = {"from_attributes": True}


class AccountCreate(BaseModel):
    name: str
    color: str = "#6b7280"
    icon: str = "wallet"
    initial_balance: float = 0.0
    category: str = "corriente"
    depreciation_rate: float | None = None
    value_date: datetime.date | None = None
    new_car: bool = False
    interest_enabled: bool = False
    interest_type_id: int | None = None
    interest_tax_rate: float | None = None
    credit_limit: float | None = None
    credit_cutoff_day: int | None = None
    credit_charge_day: int | None = None
    credit_pay_account_id: int | None = None
    credit_auto_charge: bool = True
    card_digits: str | None = None


class AccountPatch(BaseModel):
    name: str | None = None
    color: str | None = None
    icon: str | None = None
    initial_balance: float | None = None
    category: str | None = None
    depreciation_rate: float | None = None
    value_date: datetime.date | None = None
    new_car: bool | None = None
    interest_enabled: bool | None = None
    interest_type_id: int | None = None
    interest_tax_rate: float | None = None
    credit_limit: float | None = None
    credit_cutoff_day: int | None = None
    credit_charge_day: int | None = None
    credit_pay_account_id: int | None = None
    credit_auto_charge: bool | None = None
    # Último corte ya cobrado. Retrasarlo hace que la app genere las liquidaciones de los
    # ciclos posteriores como en el uso normal (útil para dar de alta una tarjeta con historia)
    credit_last_cycle_end: datetime.date | None = None
    card_digits: str | None = None

    @field_validator("card_digits")
    @classmethod
    def _digits(cls, v: str | None) -> str | None:
        return normalize_card_digits(v)

    @field_validator("credit_last_cycle_end")
    @classmethod
    def _not_future(cls, v: datetime.date | None) -> datetime.date | None:
        if v is not None and v > datetime.date.today():
            raise ValueError("El último corte cobrado no puede ser una fecha futura")
        return v


def normalize_card_digits(v: str | None) -> str | None:
    """«1234,5678 » → «1234, 5678»; cada grupo son 4 dígitos."""
    if v is None:
        return None
    parts = [p.strip() for p in v.replace(";", ",").split(",") if p.strip()]
    for p in parts:
        if not (len(p) == 4 and p.isdigit()):
            raise ValueError("Cada tarjeta son los 4 últimos dígitos, separados por comas")
    return ", ".join(dict.fromkeys(parts)) or None


class AccountUpdate(BaseModel):
    initial_balance: float


class CreditChargeCreate(BaseModel):
    cycle_end: datetime.date
    # Si no se indica, se usa la suma de las compras del ciclo
    amount: float | None = None


class AccountsReorder(BaseModel):
    ids: list[int]


class HuchaMoveItem(BaseModel):
    from_account_id: int
    to_account_id: int
    money: float
    note: str | None = None


class HuchaMovesCreate(BaseModel):
    date: datetime.date | None = None
    items: list[HuchaMoveItem]


class HuchaMoveRead(BaseModel):
    id: int
    date: datetime.date
    from_account_id: int
    to_account_id: int
    money: float
    note: str | None = None

    model_config = {"from_attributes": True}
