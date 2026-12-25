import uuid
from datetime import datetime, date, timezone
from sqlalchemy import String, Integer, Boolean, Float, DateTime, Date, ForeignKey, Text, UniqueConstraint, Index, text
from sqlalchemy.orm import Mapped, mapped_column, relationship
from .db import Base

def uid(): return str(uuid.uuid4())
def now(): return datetime.now(timezone.utc)

class User(Base):
    __tablename__ = "users"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=uid)
    phone: Mapped[str|None] = mapped_column(String, index=True, nullable=True)  # null for Google-only users
    role: Mapped[str] = mapped_column(String, index=True)  # farmer|shop|driver|admin
    name: Mapped[str] = mapped_column(String, default="")
    village_id: Mapped[str|None] = mapped_column(String, ForeignKey("villages.id"), nullable=True)
    password_hash: Mapped[str|None] = mapped_column(String, nullable=True)
    google_sub: Mapped[str|None] = mapped_column(String, index=True, nullable=True)
    email: Mapped[str|None] = mapped_column(String, index=True, nullable=True)
    # Mobile a Google-only farmer gives for delivery calls (#269). A contact
    # number only: never used to log in, not unique, not verified by OTP.
    contact_phone: Mapped[str|None] = mapped_column(String, nullable=True)
    push_token: Mapped[str|None] = mapped_column(String, nullable=True)
    # Language chosen in the app, for alerts (#711). Older apps never send it.
    lang: Mapped[str|None] = mapped_column(String, nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    # Bumped on password reset; tokens carrying an older value are rejected
    # (security.current_user), which signs out every other device.
    session_version: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    __table_args__ = (UniqueConstraint("phone", "role"),)

class Village(Base):
    __tablename__ = "villages"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=uid)
    name: Mapped[str] = mapped_column(String)
    name_te: Mapped[str] = mapped_column(String, default="")
    # NOTE: no brand/manufacturer/grade here — those are Product fields.
    # They were copy-pasted onto Village in df90cdc but never migrated into
    # the production villages table, so the first seed inserting new
    # villages (#116) crashed container boot (#146).
    mandal: Mapped[str] = mapped_column(String, default="")
    lat: Mapped[float] = mapped_column(Float, default=0)
    lng: Mapped[float] = mapped_column(Float, default=0)

class Product(Base):
    __tablename__ = "products"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=uid)
    name: Mapped[str] = mapped_column(String)
    name_te: Mapped[str] = mapped_column(String, default="")
    # Brand as printed/asked for (e.g. Gromor, IFFCO); '' = generic grade.
    brand: Mapped[str] = mapped_column(String, default="")
    manufacturer: Mapped[str] = mapped_column(String, default="")
    grade: Mapped[str] = mapped_column(String, default="")
    category: Mapped[str] = mapped_column(String, default="fertiliser")
    unit: Mapped[str] = mapped_column(String, default="bag")
    weight_kg: Mapped[float] = mapped_column(Float, default=0)
    mrp_paise: Mapped[int|None] = mapped_column(Integer, nullable=True)  # null = MRP to be confirmed
    subsidised: Mapped[bool] = mapped_column(Boolean, default=False)
    availability_only: Mapped[bool] = mapped_column(Boolean, default=False)  # urea
    description: Mapped[str] = mapped_column(Text, default="")

class Shop(Base):
    __tablename__ = "shops"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=uid)
    owner_id: Mapped[str|None] = mapped_column(String, ForeignKey("users.id"), nullable=True, index=True)
    name: Mapped[str] = mapped_column(String)
    village_id: Mapped[str|None] = mapped_column(String, ForeignKey("villages.id"), nullable=True)
    authorisation_no: Mapped[str] = mapped_column(String, default="")
    authorisation_expiry: Mapped[date|None] = mapped_column(Date, nullable=True)
    upi_id: Mapped[str] = mapped_column(String, default="")
    phone: Mapped[str] = mapped_column(String, default="")
    opening_hours: Mapped[str] = mapped_column(String, default="8:00 AM – 8:00 PM")
    open_hour: Mapped[int] = mapped_column(Integer, default=8)
    close_hour: Mapped[int] = mapped_column(Integer, default=20)
    is_open: Mapped[bool] = mapped_column(Boolean, default=True)
    status: Mapped[str] = mapped_column(String, default="pending", index=True)  # pending|approved|suspended
    document_url: Mapped[str|None] = mapped_column(String, nullable=True)
    lat: Mapped[float] = mapped_column(Float, default=0)
    lng: Mapped[float] = mapped_column(Float, default=0)
    # Real average of farmer ratings only; 0 means "not rated yet" (#105).
    rating: Mapped[float] = mapped_column(Float, default=0)
    mandal: Mapped[str] = mapped_column(String, default="")
    address: Mapped[str] = mapped_column(Text, default="")
    location_precision: Mapped[str] = mapped_column(String, default="mandal")  # exact|village|mandal
    claimed: Mapped[bool] = mapped_column(Boolean, default=False)  # owner claimed the listing
    source: Mapped[str] = mapped_column(String, default="")
    subscription_status: Mapped[str] = mapped_column(String, default="inactive")  # field present, inactive v1
    subscription_plan: Mapped[str|None] = mapped_column(String, nullable=True)
    # One shop per owner (claim/register guard), enforced in the DB so two
    # concurrent claims by the same user cannot both land. Partial: the
    # 272 unclaimed listings all have owner_id NULL.
    __table_args__ = (Index("uq_shops_owner_id", "owner_id", unique=True,
                            sqlite_where=text("owner_id IS NOT NULL"),
                            postgresql_where=text("owner_id IS NOT NULL")),)

class ShopStock(Base):
    __tablename__ = "shop_stock"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=uid)
    shop_id: Mapped[str] = mapped_column(String, ForeignKey("shops.id"), index=True)
    product_id: Mapped[str] = mapped_column(String, ForeignKey("products.id"), index=True)
    qty: Mapped[int] = mapped_column(Integer, default=0)
    price_paise: Mapped[int] = mapped_column(Integer, default=0)
    out_of_stock: Mapped[bool] = mapped_column(Boolean, default=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now, onupdate=now)
    __table_args__ = (UniqueConstraint("shop_id", "product_id"),)

class BagPhoto(Base):
    """What a shop's bag looks like, once per batch (#798). Rows are never
    deleted or rewritten: a new photo makes the old one 'replaced', so an
    order can keep pointing at the photo its farmer saw."""
    __tablename__ = "bag_photos"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=uid)
    shop_id: Mapped[str] = mapped_column(String, ForeignKey("shops.id"), index=True)
    product_id: Mapped[str] = mapped_column(String, ForeignKey("products.id"), index=True)
    created_by: Mapped[str] = mapped_column(String, ForeignKey("users.id"))
    front_upload_id: Mapped[str] = mapped_column(String, ForeignKey("uploads.id"), unique=True)
    label_upload_id: Mapped[str|None] = mapped_column(String, ForeignKey("uploads.id"), nullable=True)
    thumb_path: Mapped[str] = mapped_column(String)
    # Hash of the file as the phone sent it, to spot one photo used by two shops.
    source_sha256: Mapped[str] = mapped_column(String, index=True)
    # Typed by the shop from the bag. Shown as the shop's words, never as checked.
    company: Mapped[str] = mapped_column(String)
    batch_no: Mapped[str|None] = mapped_column(String, nullable=True)  # null = none on the bag
    printed_price_paise: Mapped[int] = mapped_column(Integer)
    unclear: Mapped[bool] = mapped_column(Boolean, default=False)
    state: Mapped[str] = mapped_column(String, default="live")  # live|replaced|held|hidden
    hide_reason: Mapped[str|None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    # One live photo per shop and product, enforced in the DB so a double tap
    # can't leave two.
    __table_args__ = (Index("uq_bag_photos_live", "shop_id", "product_id", unique=True,
                            sqlite_where=text("state = 'live'"),
                            postgresql_where=text("state = 'live'")),)

class Driver(Base):
    __tablename__ = "drivers"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=uid)
    user_id: Mapped[str|None] = mapped_column(String, ForeignKey("users.id"), nullable=True, index=True)
    name: Mapped[str] = mapped_column(String, default="")
    phone: Mapped[str] = mapped_column(String, default="")
    vehicle_type: Mapped[str] = mapped_column(String, default="")
    capacity_kg: Mapped[float] = mapped_column(Float, default=0)
    licence_photo_url: Mapped[str|None] = mapped_column(String, nullable=True)
    is_online: Mapped[bool] = mapped_column(Boolean, default=False)
    status: Mapped[str] = mapped_column(String, default="pending", index=True)
    village_id: Mapped[str|None] = mapped_column(String, ForeignKey("villages.id"), nullable=True)
    # Verification details checked by admin before approval.
    vehicle_number: Mapped[str] = mapped_column(String, default="")
    licence_number: Mapped[str] = mapped_column(String, default="")
    licence_expiry: Mapped[date|None] = mapped_column(Date, nullable=True)
    # Where farmers send the delivery fee when it is paid first. NULL: none yet.
    upi_id: Mapped[str|None] = mapped_column(String, nullable=True)
    # Average of real farmer ratings (#48); NULL until the first one, never seeded.
    rating: Mapped[float|None] = mapped_column(Float, nullable=True)
    rating_count: Mapped[int|None] = mapped_column(Integer, nullable=True)

class Order(Base):
    __tablename__ = "orders"
    # One order per checkout attempt of a farmer (#709). NULL keys (older
    # apps) never clash.
    __table_args__ = (Index("uq_orders_farmer_client_key", "farmer_id", "client_key", unique=True),)
    id: Mapped[str] = mapped_column(String, primary_key=True, default=uid)
    farmer_id: Mapped[str] = mapped_column(String, ForeignKey("users.id"), index=True)
    shop_id: Mapped[str] = mapped_column(String, ForeignKey("shops.id"), index=True)
    driver_id: Mapped[str|None] = mapped_column(String, ForeignKey("drivers.id"), nullable=True, index=True)
    village_id: Mapped[str|None] = mapped_column(String, ForeignKey("villages.id"), nullable=True)
    fulfilment: Mapped[str] = mapped_column(String)  # pickup|delivery
    # Farmer's preferred delivery window (#50): asap|morning|evening.
    # A preference shown to shop/driver, not a promised time; deadlines
    # and the driver-before-pay flow are unchanged. Null = not chosen.
    delivery_slot: Mapped[str|None] = mapped_column(String, nullable=True)
    state: Mapped[str] = mapped_column(String, default="requested", index=True)
    address: Mapped[str|None] = mapped_column(Text, nullable=True)
    item_total_paise: Mapped[int] = mapped_column(Integer, default=0)
    delivery_fee_paise: Mapped[int] = mapped_column(Integer, default=0)
    payment_method: Mapped[str|None] = mapped_column(String, nullable=True)
    payment_declared: Mapped[bool] = mapped_column(Boolean, default=False)
    pickup_code: Mapped[str] = mapped_column(String, default="")
    delivery_otp: Mapped[str] = mapped_column(String, default="")
    bill_photo_url: Mapped[str|None] = mapped_column(String, nullable=True)
    reject_reason: Mapped[str|None] = mapped_column(Text, nullable=True)
    dispute_reason: Mapped[str|None] = mapped_column(Text, nullable=True)
    previous_state: Mapped[str|None] = mapped_column(String, nullable=True)
    rating: Mapped[int|None] = mapped_column(Integer, nullable=True)
    rating_comment: Mapped[str|None] = mapped_column(Text, nullable=True)
    driver_rating: Mapped[int|None] = mapped_column(Integer, nullable=True)  # farmer's 1-5 for the driver (#48)
    # Driver's note that this drop point was hard to reach (#48); shown to
    # the next driver for the same farmer and village, and to admin.
    address_flag: Mapped[str|None] = mapped_column(String, nullable=True)
    address_flag_note: Mapped[str|None] = mapped_column(Text, nullable=True)
    address_flag_at: Mapped[datetime|None] = mapped_column(DateTime(timezone=True), nullable=True)
    report_kind: Mapped[str|None] = mapped_column(String, nullable=True)
    report_note: Mapped[str|None] = mapped_column(Text, nullable=True)
    report_photo_url: Mapped[str|None] = mapped_column(String, nullable=True)
    report_at: Mapped[datetime|None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Drop point for navigation: farmer's pin, else the village centre.
    drop_lat: Mapped[float|None] = mapped_column(Float, nullable=True)
    drop_lng: Mapped[float|None] = mapped_column(Float, nullable=True)
    # Latest driver position during an active trip (foreground only, #39).
    driver_lat: Mapped[float|None] = mapped_column(Float, nullable=True)
    driver_lng: Mapped[float|None] = mapped_column(Float, nullable=True)
    driver_location_at: Mapped[datetime|None] = mapped_column(DateTime(timezone=True), nullable=True)
    # One-time delivery code an admin gives the driver when the farmer's phone
    # is off (#42). Only a hash is stored; cleared once used.
    support_code_hash: Mapped[str|None] = mapped_column(String, nullable=True)
    support_code_expires_at: Mapped[datetime|None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Handover proof (#42): when it was delivered, plus an optional photo and
    # the driver's GPS point at handover. Shown to farmer, driver and admin.
    delivered_at: Mapped[datetime|None] = mapped_column(DateTime(timezone=True), nullable=True)
    handover_photo_url: Mapped[str|None] = mapped_column(String, nullable=True)
    handover_lat: Mapped[float|None] = mapped_column(Float, nullable=True)
    handover_lng: Mapped[float|None] = mapped_column(Float, nullable=True)
    # Driver's bag check at the shop before leaving.
    loaded_at: Mapped[datetime|None] = mapped_column(DateTime(timezone=True), nullable=True)
    loading_photo_url: Mapped[str|None] = mapped_column(String, nullable=True)
    fee_received: Mapped[bool] = mapped_column(Boolean, default=False)
    fee_method: Mapped[str|None] = mapped_column(String, nullable=True)  # cash|upi
    stock_reserved: Mapped[bool] = mapped_column(Boolean, default=False)
    driver_timeout_offer: Mapped[bool] = mapped_column(Boolean, default=False)
    # Auto-assign (#49, off by default): the one driver this trip is offered
    # to right now and until when. Others don't see it until the window ends.
    # offer_tried: driver ids already offered (or who handed it back), JSON.
    offer_driver_id: Mapped[str|None] = mapped_column(String, ForeignKey("drivers.id"), nullable=True)
    offer_expires_at: Mapped[datetime|None] = mapped_column(DateTime(timezone=True), nullable=True)
    offer_tried: Mapped[str|None] = mapped_column(Text, nullable=True)
    offer_count: Mapped[int|None] = mapped_column(Integer, nullable=True)
    shop_deadline: Mapped[datetime|None] = mapped_column(DateTime(timezone=True), nullable=True)
    driver_deadline: Mapped[datetime|None] = mapped_column(DateTime(timezone=True), nullable=True)
    payment_deadline: Mapped[datetime|None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now, index=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now, onupdate=now)
    client_key: Mapped[str|None] = mapped_column(String, nullable=True)
    # "fee_first": the fee before the trip, the bags at the door (door_payment.py).
    # NULL: the farmer pays the shop for the bags before they leave.
    pay_plan: Mapped[str|None] = mapped_column(String, nullable=True)
    bags_paid_at: Mapped[datetime|None] = mapped_column(DateTime(timezone=True), nullable=True)
    # A driver handed the trip back and said the fee was sent back to the farmer.
    fee_back_at: Mapped[datetime|None] = mapped_column(DateTime(timezone=True), nullable=True)
    refuse_reason: Mapped[str|None] = mapped_column(String, nullable=True)
    refuse_note: Mapped[str|None] = mapped_column(Text, nullable=True)
    # The shop owes the farmer the delivery fee (bad bag, or it cancelled).
    fee_refund: Mapped[bool|None] = mapped_column(Boolean, nullable=True)
    # Cancelled after the shop accepted, or money to give back (#710). RUTHU
    # never holds money: the shop gives it back and both sides record it.
    cancel_reason: Mapped[str|None] = mapped_column(Text, nullable=True)
    cancelled_by: Mapped[str|None] = mapped_column(String, nullable=True)  # farmer|shop|admin
    # due -> given (shop) -> received | not_received (farmer). not_due: an
    # admin closed a complaint without a refund. NULL: nothing to give back.
    refund_status: Mapped[str|None] = mapped_column(String, nullable=True, index=True)
    refund_method: Mapped[str|None] = mapped_column(String, nullable=True)  # upi|cash
    refund_updated_at: Mapped[datetime|None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Shop said the declared payment has not come. Kept so the farmer can
    # still complain after the order ends.
    payment_refused_at: Mapped[datetime|None] = mapped_column(DateTime(timezone=True), nullable=True)
    # When the "few minutes left to pay" alert went out (#711).
    pay_reminded_at: Mapped[datetime|None] = mapped_column(DateTime(timezone=True), nullable=True)
    items = relationship("OrderItem", cascade="all, delete-orphan", lazy="selectin")

class OrderItem(Base):
    __tablename__ = "order_items"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=uid)
    order_id: Mapped[str] = mapped_column(String, ForeignKey("orders.id"), index=True)
    product_id: Mapped[str] = mapped_column(String, ForeignKey("products.id"))
    product_name: Mapped[str] = mapped_column(String, default="")
    qty: Mapped[int] = mapped_column(Integer)
    price_paise: Mapped[int] = mapped_column(Integer)
    weight_kg: Mapped[float] = mapped_column(Float, default=0)

class OtpCode(Base):
    __tablename__ = "otp_codes"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=uid)
    phone: Mapped[str|None] = mapped_column(String, index=True, nullable=True)  # null for Google-only users
    code_hash: Mapped[str] = mapped_column(String)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    attempts: Mapped[int] = mapped_column(Integer, default=0)
    consumed: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)

class Notification(Base):
    __tablename__ = "notifications"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=uid)
    user_id: Mapped[str] = mapped_column(String, ForeignKey("users.id"), index=True)
    title: Mapped[str] = mapped_column(String)
    body: Mapped[str] = mapped_column(Text, default="")
    order_id: Mapped[str|None] = mapped_column(String, nullable=True)
    channel: Mapped[str] = mapped_column(String, default="mock")  # expo|mock
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)

class AuditLog(Base):
    __tablename__ = "audit_log"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=uid)
    actor_id: Mapped[str|None] = mapped_column(String, nullable=True)
    actor_role: Mapped[str|None] = mapped_column(String, nullable=True)
    action: Mapped[str] = mapped_column(String, index=True)
    entity: Mapped[str] = mapped_column(String, default="")
    entity_id: Mapped[str] = mapped_column(String, default="")
    detail: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)

class Dispute(Base):
    __tablename__ = "disputes"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=uid)
    order_id: Mapped[str] = mapped_column(String, ForeignKey("orders.id"), index=True)
    reason: Mapped[str] = mapped_column(Text)
    status: Mapped[str] = mapped_column(String, default="open")
    resolution: Mapped[str|None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)

class FeeRule(Base):
    __tablename__ = "fee_rules"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=uid)
    base_paise: Mapped[int] = mapped_column(Integer, default=10000)       # ₹100
    per_km_paise: Mapped[int] = mapped_column(Integer, default=2000)      # ₹20/km
    round_to_paise: Mapped[int] = mapped_column(Integer, default=1000)    # round ₹10
    # Light orders (#53, e.g. two-wheeler trips): when light_base_paise is
    # set by admin, orders up to light_max_kg use it instead of base_paise.
    # Null = no light discount (default; amount is Sathish's decision).
    light_base_paise: Mapped[int|None] = mapped_column(Integer, nullable=True)
    light_max_kg: Mapped[float] = mapped_column(Float, default=40.0)
    active: Mapped[bool] = mapped_column(Boolean, default=True)

class Upload(Base):
    __tablename__ = "uploads"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=uid)
    owner_id: Mapped[str] = mapped_column(String, ForeignKey("users.id"), index=True)
    filename: Mapped[str] = mapped_column(String)
    content_type: Mapped[str] = mapped_column(String, default="application/octet-stream")
    stored_path: Mapped[str|None] = mapped_column(String, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)

class PasswordReset(Base):
    """One-time password reset code issued by an admin (interim path while SMS
    OTP is parked, #3). Only a keyed hash of the code is stored."""
    __tablename__ = "password_resets"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=uid)
    user_id: Mapped[str] = mapped_column(String, ForeignKey("users.id"), index=True)
    code_hash: Mapped[str] = mapped_column(String)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    used_at: Mapped[datetime|None] = mapped_column(DateTime(timezone=True), nullable=True)
    attempts: Mapped[int] = mapped_column(Integer, default=0)
    created_by: Mapped[str|None] = mapped_column(String, ForeignKey("users.id"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)

class OutboxEvent(Base):
    """Transactional outbox (event-driven phase 1, #80): domain event written
    in the SAME transaction as the state change, relayed afterwards to
    idempotent consumers. Global autoincrement id is the processing order,
    which preserves per-order ordering. See docs/ARCHITECTURE.md."""
    __tablename__ = "outbox_events"
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    event_id: Mapped[str] = mapped_column(String, unique=True, index=True, default=uid)
    event_type: Mapped[str] = mapped_column(String, index=True)  # versioned, e.g. order.placed.v1
    aggregate_type: Mapped[str] = mapped_column(String, index=True)  # order|shop|driver
    aggregate_id: Mapped[str] = mapped_column(String, index=True)
    correlation_id: Mapped[str] = mapped_column(String, index=True, default="")
    payload: Mapped[str] = mapped_column(Text, default="{}")  # JSON
    status: Mapped[str] = mapped_column(String, default="pending", index=True)  # pending|processing|done|dead
    attempts: Mapped[int] = mapped_column(Integer, default=0)
    next_attempt_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now, index=True)
    lease_until: Mapped[datetime|None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_error: Mapped[str|None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    processed_at: Mapped[datetime|None] = mapped_column(DateTime(timezone=True), nullable=True)
    __table_args__ = (Index("ix_outbox_status_next", "status", "next_attempt_at"),
                      Index("ix_outbox_aggregate", "aggregate_type", "aggregate_id", "id"))

class ProcessedEvent(Base):
    """Idempotent-consumer dedupe: one row per (consumer, event), written in
    the same transaction as the consumer's own writes."""
    __tablename__ = "processed_events"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=uid)
    consumer_name: Mapped[str] = mapped_column(String, index=True)
    event_id: Mapped[str] = mapped_column(String, index=True)
    processed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    __table_args__ = (UniqueConstraint("consumer_name", "event_id"),)
