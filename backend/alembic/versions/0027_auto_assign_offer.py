"""Auto-assign trips (#49): who a trip is offered to right now.

Nullable columns only, so existing orders read as "no one-driver offer"
and keep today's broadcast. Guarded like 0004-0026: fresh DBs get them
from create_all metadata. The driver FK is Postgres-only (SQLite cannot
ALTER one in), as in 0019.
Revision ID: 0027
"""
import sqlalchemy as sa
from alembic import op

revision = "0027"
down_revision = "0026"
branch_labels = None
depends_on = None


def _columns(bind):
    fk = [sa.ForeignKey("drivers.id")] if bind.dialect.name != "sqlite" else []
    return [
        sa.Column("offer_driver_id", sa.String(), *fk, nullable=True),
        sa.Column("offer_expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("offer_tried", sa.Text(), nullable=True),
        sa.Column("offer_count", sa.Integer(), nullable=True),
    ]


def upgrade():
    bind = op.get_bind()
    insp = sa.inspect(bind)
    if "orders" not in set(insp.get_table_names()):
        return
    existing = {c["name"] for c in insp.get_columns("orders")}
    for column in _columns(bind):
        if column.name not in existing:
            op.add_column("orders", column)


def downgrade():
    bind = op.get_bind()
    insp = sa.inspect(bind)
    if "orders" not in set(insp.get_table_names()):
        return
    existing = {c["name"] for c in insp.get_columns("orders")}
    names = [c.name for c in reversed(_columns(bind)) if c.name in existing]
    if bind.dialect.name == "sqlite":
        # A database first built from today's models has offer_driver_id with
        # its foreign key, which SQLite can only drop by rebuilding the table.
        with op.batch_alter_table("orders") as batch:
            for name in names:
                batch.drop_column(name)
    else:
        for name in names:
            op.drop_column("orders", name)
