"""Initial BattGuard Edge Neon PostgreSQL schema (all 28 tables).

Revision ID: 0001_initial_neon_schema
Revises:
Create Date: 2026-12-19
"""

from __future__ import annotations

from alembic import op

from app.database.session import Base
from app.models import entities  # noqa: F401

revision = "0001_initial_neon_schema"
down_revision = None
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    Base.metadata.create_all(bind=bind)


def downgrade() -> None:
    bind = op.get_bind()
    Base.metadata.drop_all(bind=bind)
