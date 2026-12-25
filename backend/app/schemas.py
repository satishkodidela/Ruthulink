import re
from pydantic import AliasChoices, BaseModel, ConfigDict, Field, field_validator, model_validator
from typing import Literal, Optional, List

# Photo URLs a client may attach must be our own signed upload links
# (POST /uploads -> file_url), never arbitrary URLs shown to other users.
OWN_FILE_URL = re.compile(r"^/api/v1/files/[A-Za-z0-9-]{1,64}\?token=[A-Za-z0-9._~%-]{1,512}$")
def own_file_url(v):
    if v is None or v == "": return None
    if not OWN_FILE_URL.match(v): raise ValueError("photo must be an uploaded file URL")
    return v

def required_text(min_len):
    """Reason/resolution text that must still say something after stripping:
    min_length alone lets "   " through as a blank audit/dispute record."""
    def check(v):
        v = v.strip()
        if len(v) < min_len: raise ValueError("must not be blank")
        return v
    return check

def required_name(v):
    """A required display name: min_length=1 alone lets "   " through and
    the create routes then store a blank listing name (#213)."""
    # Explicit null also rejected; omitted patch fields keep their default
    # (validators do not run on defaults), so partial PATCH still works.
    if v is None: raise ValueError("name must not be blank")
    v = v.strip()
    if not v: raise ValueError("name must not be blank")
    return v

def optional_name(v):
    return v.strip() if isinstance(v, str) else v

# Bounds everywhere: unbounded ints/strings overflow Postgres columns (500s),
# huge passwords make PBKDF2 a DoS, huge item lists fan out into N queries.
# Only declared fields can reach setattr loops (mass-assignment safe).

class OtpRequest(BaseModel): phone: str = Field(max_length=20)
class OtpVerify(BaseModel):
    phone: str = Field(max_length=20); code: str = Field(max_length=12)
    role: str = Field(default="farmer", max_length=16)
    name: Optional[str] = Field(default=None, max_length=120)
    village_id: Optional[str] = Field(default=None, max_length=80)
class PushToken(BaseModel):
    """token registers this phone. lang (#711) picks the language
    of the alerts and may come alone, when the phone has no token yet. off
    stops pushes to this account."""
    token: Optional[str] = Field(default=None, min_length=1, max_length=512)
    lang: Optional[Literal["en", "te"]] = None
    off: bool = False
    @model_validator(mode="after")
    def _something(self):
        if self.token is None and self.lang is None and not self.off:
            raise ValueError("token is required")
        return self
class RegisterIn(BaseModel):
    name: str = Field(min_length=1, max_length=120); phone: str = Field(max_length=20)
    password: str = Field(min_length=6, max_length=128)
    role: str = Field(default="farmer", max_length=16)
    village_id: Optional[str] = Field(default=None, max_length=80)
class PasswordLoginIn(BaseModel):
    phone: str = Field(max_length=20); password: str = Field(max_length=128)
    role: str = Field(default="farmer", max_length=16)
class AdminPasswordResetIn(BaseModel):
    phone: str = Field(max_length=20); role: str = Field(max_length=16)
class PasswordResetIn(BaseModel):
    phone: str = Field(max_length=20); role: str = Field(default="farmer", max_length=16)
    code: str = Field(max_length=32); new_password: str = Field(max_length=128)
class GoogleAuthIn(BaseModel):
    id_token: str = Field(min_length=1, max_length=4096)
    role: str = Field(default="farmer", max_length=16)
class GoogleLinkIn(BaseModel):
    id_token: str = Field(min_length=1, max_length=4096)
class FeeQuote(BaseModel):
    shop_id: str = Field(max_length=80); village_id: Optional[str] = Field(default=None, max_length=80)
    weight_kg: float = Field(default=0, ge=0, le=100_000)
    lat: Optional[float] = Field(default=None, ge=-90, le=90)
    lng: Optional[float] = Field(default=None, ge=-180, le=180)
class OrderItemIn(BaseModel):
    product_id: str = Field(max_length=80); qty: int = Field(gt=0, le=1000)
class OrderCreate(BaseModel):
    shop_id: str = Field(max_length=80); fulfilment: str = Field(max_length=16)
    village_id: Optional[str] = Field(default=None, max_length=80)
    address: Optional[str] = Field(default=None, max_length=500)
    items: List[OrderItemIn] = Field(min_length=1, max_length=50)
    # Optional farmer's pin for the drop point; village centre otherwise.
    drop_lat: Optional[float] = Field(default=None, ge=-90, le=90)
    drop_lng: Optional[float] = Field(default=None, ge=-180, le=180)
    # Optional preferred delivery window (#50): asap|morning|evening.
    delivery_slot: Optional[str] = Field(default=None, max_length=16)
    # Delivery only: the fee before the trip, the bags at the door. Older
    # apps send none and keep paying the shop first.
    pay_plan: Optional[Literal["fee_first"]] = None
    # Contact mobile for the driver, needed on delivery when the farmer's
    # account has no phone (Google sign-in, #269). Ignored otherwise.
    contact_phone: Optional[str] = Field(default=None, max_length=20)
    # One key per checkout attempt (#709). The app re-sends it when the reply
    # was lost, so the repeat returns the same order. Older apps send none.
    client_key: Optional[str] = Field(default=None, min_length=8, max_length=64,
                                      pattern=r"^[A-Za-z0-9_-]+$")
class RejectIn(BaseModel):
    reason: str = Field(default="", max_length=500)
    @field_validator("reason")
    @classmethod
    def _strip_reason(cls, v): return v.strip()
class CancelIn(BaseModel):
    # Farmer tapped "I have paid" by mistake and says so (#710).
    not_paid: bool = False
class ShopCancelIn(BaseModel):
    reason: str = Field(min_length=1, max_length=500)
    # Needed when the farmer says they paid and the shop has not confirmed it.
    payment_received: Optional[bool] = None
    @field_validator("reason")
    @classmethod
    def _reason_not_blank(cls, v): return required_text(1)(v)
class RefundGivenIn(BaseModel): method: Literal["upi", "cash"]
class RefundReceivedIn(BaseModel): received: bool
class PayIn(BaseModel): method: str = Field(max_length=16)
class ReadyIn(BaseModel):
    bill_photo_url: Optional[str] = Field(default=None, max_length=1024)
    @field_validator("bill_photo_url")
    @classmethod
    def _own_photo(cls, v): return own_file_url(v)
class CollectIn(BaseModel): code: str = Field(max_length=12)
class DeliverIn(BaseModel):
    otp: str = Field(max_length=12); fee_received: bool = False
    fee_method: Optional[str] = Field(default=None, max_length=8)
    # Optional handover proof (#42): a photo the driver uploaded and the
    # phone's GPS point at handover (only if location was already allowed).
    photo_url: Optional[str] = Field(default=None, max_length=1024)
    lat: Optional[float] = Field(default=None, ge=-90, le=90)
    lng: Optional[float] = Field(default=None, ge=-180, le=180)
    @field_validator("photo_url")
    @classmethod
    def _own_photo(cls, v): return own_file_url(v)
class DriverLocationIn(BaseModel):
    lat: float = Field(ge=-90, le=90); lng: float = Field(ge=-180, le=180)
    @model_validator(mode="after")
    def _not_no_fix_sentinel(self):
        # (0,0) is the no-GPS-fix sentinel (sea off Africa), not a position:
        # accepting it overwrites the last real point shown to farmer/shop
        # and paged to admins on an emergency report (#205).
        if self.lat == 0 and self.lng == 0:
            raise ValueError("lat/lng (0,0) is not a real position")
        return self
class SupportCodeIn(BaseModel):
    reason: str = Field(min_length=3, max_length=300)
    @field_validator("reason")
    @classmethod
    def _reason_not_blank(cls, v): return required_text(3)(v)
class FeeReceivedIn(BaseModel):
    received: bool = True; method: Optional[str] = Field(default=None, max_length=8)
class ReleaseIn(BaseModel):
    reason: str = Field(default="", max_length=200)
    # Fee-first trips: the driver has sent the farmer's fee back.
    fee_returned: bool = False
class RefuseIn(BaseModel):
    reason: Literal["damaged", "wrong_item", "expired", "changed_mind"]
    note: Optional[str] = Field(default=None, max_length=300)
class LoadedIn(BaseModel):
    bags_counted: int = Field(ge=0, le=10_000)
    photo_url: Optional[str] = Field(default=None, max_length=1024)
    @field_validator("photo_url")
    @classmethod
    def _own_photo(cls, v): return own_file_url(v)
class RateIn(BaseModel):
    stars: int = Field(ge=1, le=5); comment: Optional[str] = Field(default=None, max_length=500)
class AddressFlagIn(BaseModel):
    kind: str = Field(max_length=40); note: Optional[str] = Field(default=None, max_length=200)
class RateDriverIn(BaseModel):
    stars: int = Field(ge=1, le=5)
class DisputeIn(BaseModel):
    reason: str = Field(min_length=1, max_length=1000)
    @field_validator("reason")
    @classmethod
    def _reason_not_blank(cls, v): return required_text(1)(v)
class ReportIn(BaseModel):
    kind: str = Field(max_length=40); note: Optional[str] = Field(default=None, max_length=500)
    photo_url: Optional[str] = Field(default=None, max_length=1024)
    @field_validator("photo_url")
    @classmethod
    def _own_photo(cls, v): return own_file_url(v)
class ShopRegister(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    village_id: Optional[str] = Field(default=None, max_length=80)
    authorisation_no: str = Field(default="", max_length=80)
    authorisation_expiry: Optional[str] = Field(default=None, max_length=10)
    upi_id: str = Field(default="", max_length=120)
    opening_hours: str = Field(default="8:00 AM – 8:00 PM", max_length=60)
    open_hour: int = Field(default=8, ge=0, le=23); close_hour: int = Field(default=20, ge=1, le=24)
    document_url: Optional[str] = Field(default=None, max_length=1024)
    # Optional like ShopClaim: omitted GPS must not silently become (0,0)
    # labelled as a real pin (#183).
    lat: Optional[float] = Field(default=None, ge=-90, le=90)
    lng: Optional[float] = Field(default=None, ge=-180, le=180)
    # How honest the point is (#446): a picked mandal centre must not be
    # stored as an exact GPS pin. Omitted = GPS point, as before (#183).
    mandal: str = Field(default="", max_length=80)
    location_precision: Optional[Literal["exact", "mandal"]] = None
    phone: Optional[str] = Field(default=None, max_length=20)
    @field_validator("document_url")
    @classmethod
    def _own_document(cls, v): return own_file_url(v)
    @field_validator("name")
    @classmethod
    def _name_not_blank(cls, v): return required_name(v)
class ShopClaim(BaseModel):
    """Claim an existing unclaimed directory listing. Licence + UPI are
    required so admin approval has something to verify; GPS is optional
    (manual fallback keeps the seeded approximate pin)."""
    authorisation_no: str = Field(min_length=3, max_length=80)
    authorisation_expiry: str = Field(max_length=10)
    upi_id: str = Field(min_length=3, max_length=120)
    opening_hours: str = Field(default="8:00 AM – 8:00 PM", max_length=60)
    open_hour: int = Field(default=8, ge=0, le=23); close_hour: int = Field(default=20, ge=1, le=24)
    document_url: Optional[str] = Field(default=None, max_length=1024)
    lat: Optional[float] = Field(default=None, ge=-90, le=90)
    lng: Optional[float] = Field(default=None, ge=-180, le=180)
    phone: Optional[str] = Field(default=None, max_length=20)
    @field_validator("document_url")
    @classmethod
    def _own_document(cls, v): return own_file_url(v)
class ShopPatch(BaseModel):
    is_open: Optional[bool] = None; name: Optional[str] = Field(default=None, max_length=200)
    upi_id: Optional[str] = Field(default=None, max_length=120)
    opening_hours: Optional[str] = Field(default=None, max_length=60)
    open_hour: Optional[int] = Field(default=None, ge=0, le=23)
    close_hour: Optional[int] = Field(default=None, ge=1, le=24)
    phone: Optional[str] = Field(default=None, max_length=20)
    lat: Optional[float] = Field(default=None, ge=-90, le=90)
    lng: Optional[float] = Field(default=None, ge=-180, le=180)
class StockPut(BaseModel):
    qty: int = Field(ge=0, le=1_000_000); price_paise: int = Field(gt=0, le=100_000_000)
    out_of_stock: bool = False
class BagPhotoIn(BaseModel):
    """What the shop reads off the bag (#798). no_batch is an explicit answer,
    so a forgotten batch number is never mistaken for a bag without one."""
    upload_id: str = Field(min_length=1, max_length=80)
    label_upload_id: Optional[str] = Field(default=None, max_length=80)
    company: str = Field(default="", max_length=120)
    batch_no: Optional[str] = Field(default=None, max_length=60)
    no_batch: bool = False
    printed_price_paise: int = Field(gt=0, le=100_000_000)
    @field_validator("company", "batch_no")
    @classmethod
    def _trim(cls, v): return " ".join(v.split()) if isinstance(v, str) else v
# The shop app shows these codes in the shop's language (#812).
BAG_HIDE_REASONS = ("unreadable", "wrong_product", "copied", "other")
class BagPhotoHideIn(BaseModel):
    """Why a photo is taken away from farmers; the shop reads it."""
    reason: str = Field(max_length=20)
    note: str = Field(default="", max_length=200)
    @model_validator(mode="after")
    def _reason(self):
        self.note = " ".join(self.note.split())
        if self.reason not in BAG_HIDE_REASONS: raise ValueError(f"reason must be one of {', '.join(BAG_HIDE_REASONS)}")
        if self.reason == "other" and len(self.note) < 3: raise ValueError("Write the reason for the shop")
        return self
def optional_upi(v):
    v = (v or "").strip()
    if v and not re.fullmatch(r"[A-Za-z0-9._-]{2,}@[A-Za-z][A-Za-z0-9]{1,63}", v): raise ValueError("Enter a valid UPI ID")
    return v or None
class DriverRegister(BaseModel):
    upi_id: Optional[str] = Field(default=None, max_length=80)
    @field_validator("upi_id")
    @classmethod
    def _upi(cls, v): return optional_upi(v)
    name: str = Field(default="", max_length=120); vehicle_type: str = Field(default="", max_length=60)
    # Required and > 0: admin approval refuses capacity <= 0, so accepting
    # 0 here would register a driver who can never be approved (#223).
    capacity_kg: float = Field(gt=0, le=100_000)
    licence_photo_url: Optional[str] = Field(default=None, max_length=1024)
    village_id: Optional[str] = Field(default=None, max_length=80)
    # Contact mobile; required when the account has none (Google-only, #264).
    phone: Optional[str] = Field(default=None, max_length=20)
    vehicle_number: str = Field(default="", max_length=20)
    licence_number: str = Field(default="", max_length=30)
    licence_expiry: Optional[str] = Field(default=None, max_length=10)
    @field_validator("licence_photo_url")
    @classmethod
    def _own_photo(cls, v): return own_file_url(v)
    @field_validator("name")
    @classmethod
    def _name_stripped(cls, v): return optional_name(v)
class DriverPatch(BaseModel):
    upi_id: Optional[str] = Field(default=None, max_length=80)
    @field_validator("upi_id")
    @classmethod
    def _upi(cls, v): return optional_upi(v)
    is_online: Optional[bool] = None
    # gt=0: admin approval refuses capacity_kg <= 0, so PATCH must not be
    # able to zero it afterwards (online but never matchable, #197).
    capacity_kg: Optional[float] = Field(default=None, gt=0, le=100_000)
    vehicle_type: Optional[str] = Field(default=None, max_length=60)
    name: Optional[str] = Field(default=None, max_length=120)
    @field_validator("name")
    @classmethod
    def _name_not_blank(cls, v):
        if v is None: return v
        v = v.strip()
        if not v: raise ValueError("Name cannot be blank")
        return v
class ProductIn(BaseModel):
    name: str = Field(min_length=1, max_length=200); name_te: str = Field(default="", max_length=200)
    brand: str = Field(default="", max_length=120); manufacturer: str = Field(default="", max_length=160)
    grade: str = Field(default="", max_length=60)
    category: str = Field(default="fertiliser", max_length=60); unit: str = Field(default="bag", max_length=30)
    # Real per-unit weight is required (#203): 0 made orders weigh 0 kg and
    # bypassed driver capacity checks. No TBC sentinel for weight.
    weight_kg: float = Field(gt=0, le=10_000)
    mrp_paise: Optional[int] = Field(default=None, gt=0, le=100_000_000)  # null = MRP TBC; 0 would be a fake ₹0 MRP
    subsidised: bool = False; availability_only: bool = False
    description: str = Field(default="", max_length=2000)
    @field_validator("name")
    @classmethod
    def _name_not_blank(cls, v): return required_name(v)
class ProductPatch(BaseModel):
    """Partial PATCH (admin app sends only {mrp_paise}); unset fields untouched.
    mrp_paise may be explicitly null to clear MRP back to TBC."""
    name: Optional[str] = Field(default=None, min_length=1, max_length=200)
    name_te: Optional[str] = Field(default=None, max_length=200)
    brand: Optional[str] = Field(default=None, max_length=120)
    manufacturer: Optional[str] = Field(default=None, max_length=160)
    grade: Optional[str] = Field(default=None, max_length=60)
    category: Optional[str] = Field(default=None, max_length=60)
    unit: Optional[str] = Field(default=None, max_length=30)
    weight_kg: Optional[float] = Field(default=None, gt=0, le=10_000)
    mrp_paise: Optional[int] = Field(default=None, gt=0, le=100_000_000)  # null = MRP TBC; 0 would be a fake ₹0 MRP
    subsidised: Optional[bool] = None; availability_only: Optional[bool] = None
    description: Optional[str] = Field(default=None, max_length=2000)
    @field_validator("name")
    @classmethod
    def _name_not_blank(cls, v): return required_name(v)
# NOTE: no brand/manufacturer/grade here — those are Product fields. They
# were copy-pasted onto the village schemas and made POST /admin/villages
# 500 on every call (Village(**model_dump()) TypeError), same root cause
# as the #146 boot crash on the model. Coordinates must be a real non-zero
# pair: (0,0)/half-points feed haversine delivery-fee distance (#201).
class VillageIn(BaseModel):
    name: str = Field(min_length=1, max_length=200); name_te: str = Field(default="", max_length=200)
    mandal: str = Field(default="", max_length=120)
    lat: float = Field(default=0, ge=-90, le=90); lng: float = Field(default=0, ge=-180, le=180)
    @model_validator(mode="after")
    def _real_point(self):
        if not self.lat or not self.lng:
            raise ValueError("lat and lng must both be non-zero")
        return self
    @field_validator("name")
    @classmethod
    def _name_not_blank(cls, v): return required_name(v)
class VillagePatch(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=200)
    name_te: Optional[str] = Field(default=None, max_length=200)
    mandal: Optional[str] = Field(default=None, max_length=120)
    lat: Optional[float] = Field(default=None, ge=-90, le=90)
    lng: Optional[float] = Field(default=None, ge=-180, le=180)
    @model_validator(mode="after")
    def _real_point(self):
        if (self.lat is None) != (self.lng is None):
            raise ValueError("lat and lng must be sent together")
        if self.lat is not None and (not self.lat or not self.lng):
            raise ValueError("lat and lng must both be non-zero")
        return self
    @field_validator("name")
    @classmethod
    def _name_not_blank(cls, v): return required_name(v)
class FeeRuleIn(BaseModel):
    # Admin app sends base_fee_paise/rounding_paise; canonical backend names
    # are base_paise/round_to_paise. Accept both.
    model_config = ConfigDict(populate_by_name=True)
    base_paise: int = Field(default=10000, ge=0, le=1_000_000,
                            validation_alias=AliasChoices("base_paise", "base_fee_paise"))
    per_km_paise: int = Field(default=2000, ge=0, le=1_000_000)
    round_to_paise: int = Field(default=1000, gt=0, le=1_000_000,
                                validation_alias=AliasChoices("round_to_paise", "rounding_paise"))
    light_base_paise: Optional[int] = Field(default=None, ge=0, le=1_000_000)
    light_max_kg: float = Field(default=40.0, gt=0, le=1000)
    active: bool = True
class FeeRulePatch(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    base_paise: Optional[int] = Field(default=None, ge=0, le=1_000_000,
                                      validation_alias=AliasChoices("base_paise", "base_fee_paise"))
    per_km_paise: Optional[int] = Field(default=None, ge=0, le=1_000_000)
    round_to_paise: Optional[int] = Field(default=None, gt=0, le=1_000_000,
                                          validation_alias=AliasChoices("round_to_paise", "rounding_paise"))
    light_base_paise: Optional[int] = Field(default=None, ge=0, le=1_000_000)
    light_max_kg: Optional[float] = Field(default=None, gt=0, le=1000)
    active: Optional[bool] = None
class ResolveIn(BaseModel):
    resolution: str = Field(default="resolved", min_length=1, max_length=1000)
    # continue: the order goes on. refund: stop it, the shop gives the money
    # back. no_refund: stop it, nothing to give back (#710).
    outcome: Literal["continue", "refund", "no_refund"] = "continue"
    @field_validator("resolution")
    @classmethod
    def _resolution_not_blank(cls, v): return required_text(1)(v)
class UploadIn(BaseModel):
    filename: str = Field(min_length=1, max_length=200)
    content_type: str = Field(default="application/octet-stream", max_length=120)
