"""Borradores de movimientos (gastos detectados en el móvil) y dígitos de tarjeta de las cuentas

Revision ID: a7b8c9d0e1f2
Revises: z6a7b8c9d0e1
"""
from alembic import op
import sqlalchemy as sa

revision = 'a7b8c9d0e1f2'
down_revision = 'z6a7b8c9d0e1'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column('movements', sa.Column('draft', sa.Boolean, nullable=False, server_default=sa.false()))
    op.add_column('movements', sa.Column('source_ref', sa.String(200), nullable=True))
    op.create_index('ix_movements_source_ref', 'movements', ['source_ref'])
    op.add_column('accounts', sa.Column('card_digits', sa.String(60), nullable=True))


def downgrade() -> None:
    op.drop_column('accounts', 'card_digits')
    op.drop_index('ix_movements_source_ref', 'movements')
    op.drop_column('movements', 'source_ref')
    op.drop_column('movements', 'draft')
