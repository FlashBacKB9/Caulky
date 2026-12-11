"""reparto de un movimiento entre sus etiquetas

Revision ID: d0e1f2a3b4c5
Revises: c9d0e1f2a3b4

Con varias etiquetas, a cada una le toca una parte: un tipo de la categoría múltiple
(`movement_type_id`) o un porcentaje a mano (`percent`). Sin nada, se reparte solo.
"""
from alembic import op
import sqlalchemy as sa

revision = 'd0e1f2a3b4c5'
down_revision = 'c9d0e1f2a3b4'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column('movement_tags', sa.Column('percent', sa.Numeric(5, 2), nullable=True))
    op.add_column('movement_tags', sa.Column(
        'movement_type_id', sa.Integer,
        sa.ForeignKey('movement_types.id', ondelete='SET NULL', name='fk_movement_tags_movement_type_id'),
        nullable=True,
    ))


def downgrade() -> None:
    op.drop_constraint('fk_movement_tags_movement_type_id', 'movement_tags', type_='foreignkey')
    op.drop_column('movement_tags', 'movement_type_id')
    op.drop_column('movement_tags', 'percent')
