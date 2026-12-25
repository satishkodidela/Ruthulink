"""Bag photos a shop shows to farmers (#798).

One new table, nothing changed in existing ones. Guarded like 0004-0022:
fresh DBs get it from create_all metadata.

0019 is still used by the open pull request #658. If that merges after this,
it must point its down_revision here, or tests/test_migration_chain.py fails.
Revision ID: 0023
"""
import sqlalchemy as sa
from alembic import op

revision = "0023"
down_revision = "0022"
branch_labels = None
depends_on = None

TABLE = "bag_photos"


def upgrade():
    if TABLE in set(sa.inspect(op.get_bind()).get_table_names()):
        return
    op.create_table(
        TABLE,
        sa.Column("id", sa.String(), primary_key=True),
        sa.Column("shop_id", sa.String(), sa.ForeignKey("shops.id"), nullable=False),
        sa.Column("product_id", sa.String(), sa.ForeignKey("products.id"), nullable=False),
        sa.Column("created_by", sa.String(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("front_upload_id", sa.String(), sa.ForeignKey("uploads.id"), nullable=False, unique=True),
        sa.Column("label_upload_id", sa.String(), sa.ForeignKey("uploads.id"), nullable=True),
        sa.Column("thumb_path", sa.String(), nullable=False),
        sa.Column("source_sha256", sa.String(), nullable=False),
        sa.Column("company", sa.String(), nullable=False),
        sa.Column("batch_no", sa.String(), nullable=True),
        sa.Column("printed_price_paise", sa.Integer(), nullable=False),
        sa.Column("unclear", sa.Boolean(), nullable=False),
        sa.Column("state", sa.String(), nullable=False),
        sa.Column("hide_reason", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_bag_photos_shop_id", TABLE, ["shop_id"])
    op.create_index("ix_bag_photos_product_id", TABLE, ["product_id"])
    op.create_index("ix_bag_photos_source_sha256", TABLE, ["source_sha256"])
    op.create_index("uq_bag_photos_live", TABLE, ["shop_id", "product_id"], unique=True,
                    sqlite_where=sa.text("state = 'live'"),
                    postgresql_where=sa.text("state = 'live'"))


def downgrade():
    op.drop_table(TABLE)
