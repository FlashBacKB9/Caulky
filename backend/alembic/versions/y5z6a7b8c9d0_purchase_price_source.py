"""compras de fondos: precio estimado (Yahoo) o confirmado (bróker)

Revision ID: y5z6a7b8c9d0
Revises: x4y5z6a7b8c9
Create Date: 2026-11-21

Las compras que ya tenían participaciones quedan como estimadas: no se sabe si el precio vino
de Yahoo o se metió a mano, y así el cuadre con el bróker puede corregirlas. Basta con
editarlas para marcarlas como confirmadas.
"""
from alembic import op
import sqlalchemy as sa

revision = 'y5z6a7b8c9d0'
down_revision = 'x4y5z6a7b8c9'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column('investment_purchases', sa.Column('price_source', sa.String(10), nullable=True))
    op.execute("UPDATE investment_purchases SET price_source = 'yahoo' WHERE units IS NOT NULL")


def downgrade() -> None:
    op.drop_column('investment_purchases', 'price_source')
