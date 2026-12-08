"""etiquetas de movimientos: tags y movement_tags

Revision ID: b8c9d0e1f2a3
Revises: a7b8c9d0e1f2
Create Date: 2026-12-08

Etiquetas libres para agrupar movimientos de cualquier tipo o cuenta («Seguro coche»,
«Cumple David 2026») y ver su balance.
"""
from alembic import op
import sqlalchemy as sa

revision = 'b8c9d0e1f2a3'
down_revision = 'a7b8c9d0e1f2'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        'tags',
        sa.Column('id', sa.Integer, primary_key=True),
        sa.Column('name', sa.String(80), nullable=False),
        sa.Column('color', sa.String(20), nullable=True),
        sa.Column('user_id', sa.Uuid(), sa.ForeignKey('users.id', ondelete='CASCADE'), nullable=True),
        sa.UniqueConstraint('user_id', 'name', name='uq_tags_user_name'),
    )
    op.create_index('ix_tags_user_id', 'tags', ['user_id'])
    op.create_table(
        'movement_tags',
        sa.Column('id', sa.Integer, primary_key=True),
        sa.Column('movement_id', sa.Integer, sa.ForeignKey('movements.id', ondelete='CASCADE'), nullable=False),
        sa.Column('tag_id', sa.Integer, sa.ForeignKey('tags.id', ondelete='CASCADE'), nullable=False),
        sa.UniqueConstraint('movement_id', 'tag_id', name='uq_movement_tags'),
    )
    op.create_index('ix_movement_tags_movement_id', 'movement_tags', ['movement_id'])
    op.create_index('ix_movement_tags_tag_id', 'movement_tags', ['tag_id'])


def downgrade() -> None:
    op.drop_index('ix_movement_tags_tag_id', 'movement_tags')
    op.drop_index('ix_movement_tags_movement_id', 'movement_tags')
    op.drop_table('movement_tags')
    op.drop_index('ix_tags_user_id', 'tags')
    op.drop_table('tags')
