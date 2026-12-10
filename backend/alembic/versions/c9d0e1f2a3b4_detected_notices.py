"""Avisos del móvil sin reconocer y reglas aprendidas para leerlos

Revision ID: c9d0e1f2a3b4
Revises: b8c9d0e1f2a3
"""
from alembic import op
import sqlalchemy as sa

revision = 'c9d0e1f2a3b4'
down_revision = 'b8c9d0e1f2a3'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        'detected_notices',
        sa.Column('id', sa.Integer, primary_key=True),
        sa.Column('ref', sa.String(200), nullable=False),
        sa.Column('app', sa.String(200), nullable=False),
        sa.Column('channel', sa.String(200), nullable=False, server_default=''),
        sa.Column('title', sa.String(500), nullable=False, server_default=''),
        sa.Column('text', sa.Text, nullable=False, server_default=''),
        sa.Column('day', sa.Date, nullable=False),
        sa.Column('amount', sa.Numeric(12, 2), nullable=True),
        sa.Column('status', sa.String(12), nullable=False, server_default='pending'),
        sa.Column('movement_id', sa.Integer, sa.ForeignKey('movements.id', ondelete='SET NULL'), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.Column('user_id', sa.Uuid, sa.ForeignKey('users.id', ondelete='CASCADE'), nullable=False),
        sa.UniqueConstraint('user_id', 'ref', name='uq_detected_notices_user_ref'),
    )
    op.create_index('ix_detected_notices_user_id', 'detected_notices', ['user_id'])
    op.create_table(
        'detection_rules',
        sa.Column('id', sa.Integer, primary_key=True),
        sa.Column('app', sa.String(200), nullable=False),
        sa.Column('pattern', sa.Text, nullable=False),
        sa.Column('sample', sa.Text, nullable=False, server_default=''),
        sa.Column('name', sa.String(200), nullable=True),
        sa.Column('account_id', sa.Integer, sa.ForeignKey('accounts.id', ondelete='SET NULL'), nullable=True),
        sa.Column('movement_type_id', sa.Integer, sa.ForeignKey('movement_types.id', ondelete='SET NULL'), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.Column('user_id', sa.Uuid, sa.ForeignKey('users.id', ondelete='CASCADE'), nullable=False),
    )
    op.create_index('ix_detection_rules_user_id', 'detection_rules', ['user_id'])


def downgrade() -> None:
    op.drop_table('detection_rules')
    op.drop_table('detected_notices')
