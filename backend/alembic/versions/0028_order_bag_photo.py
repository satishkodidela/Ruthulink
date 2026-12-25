"""An order line keeps the bag photo the farmer was shown (#810).

One nullable column: orders made before this simply have no photo. Guarded
like 0004-0026: fresh DBs get it from create_all metadata.
Revision ID: 0028

0027 is used by the open pull request #804. If that merges first,
down_revision here must point to it, or tests/test_migration_chain.py fails.
"""
import sqlalchemy as sa
from alembic import op

revision = "0028"
down_revision = "0026"
branch_labels = None
depends_on = None

FK = "fk_order_items_bag_photo_id"


def upgrade():
    if "bag_photo_id" in {c["name"] for c in sa.inspect(op.get_bind()).get_columns("order_items")}:
        return
    with op.batch_alter_table("order_items") as t:
        t.add_column(sa.Column("bag_photo_id", sa.String(), nullable=True))
        t.create_foreign_key(FK, "bag_photos", ["bag_photo_id"], ["id"])


def downgrade():
    bind = op.get_bind()
    # A fresh DB names this key itself, so look its name up.
    names = [f["name"] for f in sa.inspect(bind).get_foreign_keys("order_items")
             if f["constrained_columns"] == ["bag_photo_id"]]
    with op.batch_alter_table("order_items") as t:
        for name in names:
            if name: t.drop_constraint(name, type_="foreignkey")
        t.drop_column("bag_photo_id")
