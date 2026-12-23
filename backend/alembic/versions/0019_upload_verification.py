"""Upload image-verification metadata (#656).

Purpose + deterministic quality/duplicate signals on uploads. Guarded like
0004-0018: fresh DBs get the columns from create_all metadata, production
gets them here. Legacy rows keep purpose='other' and null verification
fields (unverified), which admin serialises as no verification dict.
Revision ID: 0019
"""
import sqlalchemy as sa
from alembic import op

revision = "0019"
down_revision = "0018"
branch_labels = None
depends_on = None


def _columns(bind):
    # Built fresh per run: Column objects must not be reused across binds.
    # SQLite cannot ALTER in a foreign key; production (Postgres) gets the
    # self-FK, SQLite test DBs get the plain column.
    duplicate_of = [sa.ForeignKey("uploads.id")] \
        if bind.dialect.name != "sqlite" else []
    return [
        sa.Column("purpose", sa.String(), nullable=False,
                  server_default=sa.text("'other'")),
        sa.Column("byte_size", sa.Integer(), nullable=True),
        sa.Column("sha256", sa.String(), nullable=True),
        sa.Column("perceptual_hash", sa.String(), nullable=True),
        sa.Column("width", sa.Integer(), nullable=True),
        sa.Column("height", sa.Integer(), nullable=True),
        sa.Column("quality_status", sa.String(), nullable=True),
        sa.Column("quality_score", sa.Float(), nullable=True),
        sa.Column("quality_flags", sa.Text(), nullable=False,
                  server_default=sa.text("'[]'")),
        sa.Column("duplicate_of_upload_id", sa.String(), *duplicate_of,
                  nullable=True),
        sa.Column("verified_at", sa.DateTime(timezone=True), nullable=True),
    ]


def upgrade():
    bind = op.get_bind()
    insp = sa.inspect(bind)
    if "uploads" not in set(insp.get_table_names()):
        return
    existing = {c["name"] for c in insp.get_columns("uploads")}
    for column in _columns(bind):
        if column.name not in existing:
            op.add_column("uploads", column)
    indexes = {i["name"] for i in insp.get_indexes("uploads")}
    if "ix_uploads_sha256" not in indexes:
        op.create_index("ix_uploads_sha256", "uploads", ["sha256"])


def downgrade():
    bind = op.get_bind()
    insp = sa.inspect(bind)
    if "uploads" not in set(insp.get_table_names()):
        return
    indexes = {i["name"] for i in insp.get_indexes("uploads")}
    if "ix_uploads_sha256" in indexes:
        op.drop_index("ix_uploads_sha256", table_name="uploads")
    existing = {c["name"] for c in insp.get_columns("uploads")}
    for column in reversed(_columns(bind)):
        if column.name in existing:
            op.drop_column("uploads", column.name)
