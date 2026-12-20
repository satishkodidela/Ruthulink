import re
from pydantic import AliasChoices, BaseModel, ConfigDict, Field, field_validator
from typing import Optional, List

# Photo URLs a client may attach must be our own signed upload links
# (POST /uploads -> file_url), never arbitrary URLs shown to other users.
OWN_FILE_URL = re.compile(r"^/api/v1/files/[A-Za-z0-9-]{1,64}\?token=[A-Za-z0-9._~%-]{1,512}$")
def own_file_url(v):
    if v is None or v == "": return None
    if not OWN_FILE_URL.match(v): raise ValueError("photo must be an uploaded file URL")
    return v

# Bounds everywhere: unbounded ints/strings overflow Postgres columns (500s),
# huge passwords make PBKDF2 a DoS, huge item lists fan out into N queries.
# Only declared fields can reach setattr loops (mass-assignment safe).

class OtpRequest(BaseModel): phone: str = Field(max_length=20)
class OtpVerify(BaseModel):
    phone: str = Field(max_length=20); code: str = Field(max_length=12)
    role: str = Field(default="farmer", max_length=16)
    name: Optional[str] = Field(default=None, max_length=120)
    village_id: Optional[str] = Field(default=None, max_length=80)
class PushToken(BaseModel): token: str = Field(min_length=1, max_length=512)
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
class RejectIn(BaseModel): reason: str = Field(default="", max_length=500)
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
class SupportCodeIn(BaseModel):
    reason: str = Field(min_length=3, max_length=300)
class FeeReceivedIn(BaseModel):
    received: bool = True; method: Optional[str] = Field(default=None, max_length=8)
class ReleaseIn(BaseModel): reason: str = Field(default="", max_length=200)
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
class DisputeIn(BaseModel): reason: str = Field(min_length=1, max_length=1000)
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
    lat: float = Field(default=0, ge=-90, le=90); lng: float = Field(default=0, ge=-180, le=180)
    phone: Optional[str] = Field(default=None, max_length=20)
    @field_validator("document_url")
    @classmethod
    def _own_photo(cls, v): return own_file_url(v)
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
    def _own_photo(cls, v): return own_file_url(v)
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
class DriverRegister(BaseModel):
    name: str = Field(default="", max_length=120); vehicle_type: str = Field(default="", max_length=60)
    capacity_kg: float = Field(default=0, ge=0, le=100_000)
    licence_photo_url: Optional[str] = Field(default=None, max_length=1024)
    village_id: Optional[str] = Field(default=None, max_length=80)
    vehicle_number: str = Field(default="", max_length=20)
    licence_number: str = Field(default="", max_length=30)
    licence_expiry: Optional[str] = Field(default=None, max_length=10)
    @field_validator("licence_photo_url")
    @classmethod
    def _own_photo(cls, v): return own_file_url(v)
class DriverPatch(BaseModel):
    is_online: Optional[bool] = None
    capacity_kg: Optional[float] = Field(default=None, ge=0, le=100_000)
    vehicle_type: Optional[str] = Field(default=None, max_length=60)
    name: Optional[str] = Field(default=None, max_length=120)
class ProductIn(BaseModel):
    name: str = Field(min_length=1, max_length=200); name_te: str = Field(default="", max_length=200)
    brand: str = Field(default="", max_length=120); manufacturer: str = Field(default="", max_length=160)
    grade: str = Field(default="", max_length=60)
    category: str = Field(default="fertiliser", max_length=60); unit: str = Field(default="bag", max_length=30)
    weight_kg: float = Field(default=0, ge=0, le=10_000)
    mrp_paise: Optional[int] = Field(default=None, ge=0, le=100_000_000)
    subsidised: bool = False; availability_only: bool = False
    description: str = Field(default="", max_length=2000)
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
    weight_kg: Optional[float] = Field(default=None, ge=0, le=10_000)
    mrp_paise: Optional[int] = Field(default=None, ge=0, le=100_000_000)
    subsidised: Optional[bool] = None; availability_only: Optional[bool] = None
    description: Optional[str] = Field(default=None, max_length=2000)
class VillageIn(BaseModel):
    name: str = Field(min_length=1, max_length=200); name_te: str = Field(default="", max_length=200)
    brand: str = Field(default="", max_length=120); manufacturer: str = Field(default="", max_length=160)
    grade: str = Field(default="", max_length=60)
    mandal: str = Field(default="", max_length=120)
    lat: float = Field(default=0, ge=-90, le=90); lng: float = Field(default=0, ge=-180, le=180)
class VillagePatch(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=200)
    name_te: Optional[str] = Field(default=None, max_length=200)
    brand: Optional[str] = Field(default=None, max_length=120)
    manufacturer: Optional[str] = Field(default=None, max_length=160)
    grade: Optional[str] = Field(default=None, max_length=60)
    mandal: Optional[str] = Field(default=None, max_length=120)
    lat: Optional[float] = Field(default=None, ge=-90, le=90)
    lng: Optional[float] = Field(default=None, ge=-180, le=180)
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
class ResolveIn(BaseModel): resolution: str = Field(default="resolved", max_length=1000)
class UploadIn(BaseModel):
    filename: str = Field(min_length=1, max_length=200)
    content_type: str = Field(default="application/octet-stream", max_length=120)
