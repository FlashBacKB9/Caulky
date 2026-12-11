"""cantidad exacta de un movimiento para una etiqueta

Revision ID: e1f2a3b4c5d6
Revises: d0e1f2a3b4c5

Además del porcentaje o el tipo, a una etiqueta se le puede dar una cantidad fija en euros
(en positivo, sobre el importe del movimiento).
"""
from alembic import op
import sqlalchemy as sa

revision = 'e1f2a3b4c5d6'
down_revision = 'd0e1f2a3b4c5'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column('movement_tags', sa.Column('amount', sa.Numeric(12, 2), nullable=True))


def downgrade() -> None:
    op.drop_column('movement_tags', 'amount')
