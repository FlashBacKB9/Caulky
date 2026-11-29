"""reparto entre huchas: movement_huchas, hucha_moves y accounts.hucha_pool

Revision ID: z6a7b8c9d0e1
Revises: y5z6a7b8c9d0
Create Date: 2026-11-29

Un tipo de ahorro (p. ej. «Ahorro Privado») vinculado a una cuenta «sin repartir»
(hucha_pool) reparte cada movimiento entre varias huchas; movement_huchas guarda cuánto va
a cada una. hucha_moves guarda lo que se pasa de una hucha a otra (no son movimientos).
"""
from alembic import op
import sqlalchemy as sa

revision = 'z6a7b8c9d0e1'
down_revision = 'y5z6a7b8c9d0'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column('accounts', sa.Column('hucha_pool', sa.Boolean, nullable=False, server_default=sa.false()))
    op.create_table(
        'movement_huchas',
        sa.Column('id', sa.Integer, primary_key=True),
        sa.Column('movement_id', sa.Integer, sa.ForeignKey('movements.id', ondelete='CASCADE'), nullable=False),
        sa.Column('account_id', sa.Integer, sa.ForeignKey('accounts.id', ondelete='CASCADE'), nullable=False),
        sa.Column('money', sa.Numeric(12, 2), nullable=False),
    )
    op.create_index('ix_movement_huchas_movement_id', 'movement_huchas', ['movement_id'])
    op.create_index('ix_movement_huchas_account_id', 'movement_huchas', ['account_id'])
    op.create_table(
        'hucha_moves',
        sa.Column('id', sa.Integer, primary_key=True),
        sa.Column('user_id', sa.Uuid(), sa.ForeignKey('users.id', ondelete='CASCADE'), nullable=False),
        sa.Column('date', sa.Date, nullable=False),
        sa.Column('from_account_id', sa.Integer, sa.ForeignKey('accounts.id', ondelete='CASCADE'), nullable=False),
        sa.Column('to_account_id', sa.Integer, sa.ForeignKey('accounts.id', ondelete='CASCADE'), nullable=False),
        sa.Column('money', sa.Numeric(12, 2), nullable=False),
        sa.Column('note', sa.String(255), nullable=True),
    )
    for col in ('user_id', 'from_account_id', 'to_account_id'):
        op.create_index(f'ix_hucha_moves_{col}', 'hucha_moves', [col])


def downgrade() -> None:
    for col in ('user_id', 'from_account_id', 'to_account_id'):
        op.drop_index(f'ix_hucha_moves_{col}', 'hucha_moves')
    op.drop_table('hucha_moves')
    op.drop_index('ix_movement_huchas_account_id', 'movement_huchas')
    op.drop_index('ix_movement_huchas_movement_id', 'movement_huchas')
    op.drop_table('movement_huchas')
    op.drop_column('accounts', 'hucha_pool')
