"""Fee first, bags at the door.

Nullable columns only: NULL pay_plan is every order so far, paid as before.
Guarded like 0004-0023: fresh DBs get them from create_all metadata.

0024 and 0025 may be used by open pull requests (#804, #811, #815). If one of
those merges first, down_revision here must point to it, or
tests/test_migration_chain.py fails.
Revision ID: 0026
"""
import sqlalchemy as sa
from alembic import op

revision = "0026"
down_revision = "0023"
branch_labels = None
depends_on = None

COLUMNS = {
    "orders": {"pay_plan": sa.String(), "bags_paid_at": sa.DateTime(timezone=True),
               "fee_back_at": sa.DateTime(timezone=True),
               "refuse_reason": sa.String(), "refuse_note": sa.Text(), "fee_refund": sa.Boolean()},
    "drivers": {"upi_id": sa.String()},
}


def upgrade():
    insp = sa.inspect(op.get_bind())
    tables = set(insp.get_table_names())
    for table, columns in COLUMNS.items():
        if table not in tables: continue
        existing = {c["name"] for c in insp.get_columns(table)}
        for name, kind in columns.items():
            if name not in existing:
                op.add_column(table, sa.Column(name, kind, nullable=True))


def downgrade():
    for table, columns in COLUMNS.items():
        for name in columns:
            op.drop_column(table, name)
