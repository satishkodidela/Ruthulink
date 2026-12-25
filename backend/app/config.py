import logging
import os

log = logging.getLogger("rythulink")
from dataclasses import dataclass, field

WEAK_SECRETS = {"", "dev-secret-change-me", "secret", "changeme"}

@dataclass
class Settings:
    app_env: str = field(default_factory=lambda: os.getenv("APP_ENV", "development"))
    database_url: str = field(default_factory=lambda: os.getenv("DATABASE_URL", "sqlite+aiosqlite:///./rythulink.db"))
    redis_url: str = field(default_factory=lambda: os.getenv("REDIS_URL", ""))
    jwt_secret: str = field(default_factory=lambda: os.getenv("JWT_SECRET", "dev-secret-change-me"))
    jwt_expire_days: int = field(default_factory=lambda: int(os.getenv("JWT_EXPIRE_DAYS", "7")))
    upload_dir: str = field(default_factory=lambda: os.getenv("UPLOAD_DIR", "./uploads"))
    admin_phones: str = field(default_factory=lambda: os.getenv("ADMIN_PHONES", "" if os.getenv("APP_ENV") == "production" else "9000000099"))
    payment_adapter: str = field(default_factory=lambda: os.getenv("PAYMENT_ADAPTER", "off"))
    min_version: str = field(default_factory=lambda: os.getenv("APP_MIN_VERSION", "1.0.0"))
    latest_version: str = field(default_factory=lambda: os.getenv("APP_LATEST_VERSION", "1.0.0"))
    rate_limit_per_minute: int = field(default_factory=lambda: int(os.getenv("RATE_LIMIT_PER_MINUTE", "600")))
    # Production default: admin GitHub Pages origin only. Native apps don't send
    # browser Origin for CORS; add web origins via CORS_ORIGINS.
    cors_origins: str = field(default_factory=lambda: os.getenv(
        "CORS_ORIGINS", "https://satishkodidela.github.io" if os.getenv("APP_ENV") == "production" else "*"))
    # Drivers see and are alerted to trips from shops within this radius of
    # their home village (drivers without a village see all trips).
    driver_offer_radius_km: float = field(default_factory=lambda: float(os.getenv("DRIVER_OFFER_RADIUS_KM", "25")))
    # Auto-assign trips (#49): offer each trip to the best-placed driver for
    # a short window, then the next, then everyone. Off by default; when off,
    # every eligible driver is alerted at once as before.
    auto_assign_enabled: bool = field(default_factory=lambda: os.getenv("AUTO_ASSIGN_ENABLED", "0").lower() in ("1", "true", "yes"))
    auto_assign_window_seconds: int = field(default_factory=lambda: max(15, int(os.getenv("AUTO_ASSIGN_WINDOW_SECONDS", "60"))))
    auto_assign_max_drivers: int = field(default_factory=lambda: max(1, int(os.getenv("AUTO_ASSIGN_MAX_DRIVERS", "3"))))
    # Minutes a driver waits after "farmer not available" before returning.
    return_wait_minutes: int = field(default_factory=lambda: int(os.getenv("RETURN_WAIT_MINUTES", "10")))
    # Admin live-trips board (#47): a driver-assigned trip not loaded at the
    # shop after this many minutes, or on the road / returning longer than
    # this, is flagged as stuck.
    stuck_pickup_minutes: int = field(default_factory=lambda: int(os.getenv("STUCK_PICKUP_MINUTES", "60")))
    stuck_delivery_minutes: int = field(default_factory=lambda: int(os.getenv("STUCK_DELIVERY_MINUTES", "120")))
    seed_demo: bool = field(default_factory=lambda: os.getenv("SEED_DEMO", "0") == "1")
    seed_data_dir: str = field(default_factory=lambda: os.getenv("SEED_DATA_DIR", ""))
    # SMS OTP providers, priority Fast2SMS > 2Factor > MSG91 > Twilio.
    google_client_ids: str = field(default_factory=lambda: os.getenv("GOOGLE_CLIENT_IDS", ""))
    sms_provider: str = field(default_factory=lambda: os.getenv("SMS_PROVIDER", ""))
    fast2sms_api_key: str = field(default_factory=lambda: os.getenv("FAST2SMS_API_KEY", ""))
    fast2sms_sender_id: str = field(default_factory=lambda: os.getenv("FAST2SMS_SENDER_ID", ""))
    fast2sms_template_id: str = field(default_factory=lambda: os.getenv("FAST2SMS_TEMPLATE_ID", ""))
    twofactor_api_key: str = field(default_factory=lambda: os.getenv("TWOFACTOR_API_KEY", ""))
    twofactor_template: str = field(default_factory=lambda: os.getenv("TWOFACTOR_TEMPLATE", ""))
    msg91_auth_key: str = field(default_factory=lambda: os.getenv("MSG91_AUTH_KEY", ""))
    msg91_template_id: str = field(default_factory=lambda: os.getenv("MSG91_TEMPLATE_ID", ""))
    twilio_account_sid: str = field(default_factory=lambda: os.getenv("TWILIO_ACCOUNT_SID", ""))
    twilio_auth_token: str = field(default_factory=lambda: os.getenv("TWILIO_AUTH_TOKEN", ""))
    twilio_from_number: str = field(default_factory=lambda: os.getenv("TWILIO_FROM_NUMBER", ""))

    @property
    def is_dev(self): return self.app_env != "production"

    @property
    def sms_configured(self):
        return bool((self.fast2sms_api_key and self.fast2sms_sender_id and self.fast2sms_template_id)
                    or self.twofactor_api_key
                    or (self.msg91_auth_key and self.msg91_template_id)
                    or (self.twilio_account_sid and self.twilio_auth_token and self.twilio_from_number))

    def validate(self):
        """Fail loud on unsafe production config. Called at app startup."""
        # Render sets RENDER=true on every service. If APP_ENV is ever lost
        # there, is_dev would silently enable the fixed mock OTP (123456 for
        # any phone incl. admin), wildcard CORS and the demo admin number.
        if os.getenv("RENDER") and self.is_dev:
            raise RuntimeError("APP_ENV must be 'production' on Render; refusing dev mode")
        if self.is_dev:
            return
        problems = []
        if self.jwt_secret in WEAK_SECRETS or len(self.jwt_secret) < 32:
            problems.append("JWT_SECRET must be set to a random value of 32+ chars")
        if not self.database_url.startswith(("postgresql", "postgres")):
            problems.append("DATABASE_URL must be PostgreSQL in production")
        if not self.admin_phones.strip():
            problems.append("ADMIN_PHONES must list the real admin phone(s)")
        if not (1 <= self.jwt_expire_days <= 30):
            problems.append("JWT_EXPIRE_DAYS must be between 1 and 30")
        if self.rate_limit_per_minute < 10:
            problems.append("RATE_LIMIT_PER_MINUTE is implausibly low (<10)")
        if "9000000099" in self.admin_phones:
            problems.append("ADMIN_PHONES still contains the demo admin number")
        # SMS is NOT a startup blocker: guest browsing (shops/products) goes
        # live before MSG91/DLT approval lands. OTP login itself still fails
        # loud per-request in production (see sms.py) until a provider is set.
        if not self.sms_configured:
            log.warning("SMS OTP provider not configured yet (FAST2SMS_*, TWOFACTOR_*, MSG91_* or TWILIO_*); "
                        "guest browsing works, OTP login will return an error")
        # Object storage is NOT a startup blocker either (uploads still work,
        # on ephemeral disk), but say so loudly: licence/bill photos vanish on
        # redeploy until S3_* is set (see storage.py).
        s3 = [os.getenv(k, "").strip() for k in ("S3_BUCKET", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY")]
        if not all(s3):
            log.warning("Object storage not configured%s (S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY); "
                        "uploads are kept on ephemeral container disk",
                        " (partly set)" if any(s3) else "")
        if self.seed_demo:
            problems.append("SEED_DEMO=1 is not allowed in production")
        if "*" in [o.strip() for o in self.cors_origins.split(",")]:
            problems.append("CORS_ORIGINS must not be * in production")
        if problems:
            raise RuntimeError("Unsafe production config: " + "; ".join(problems))

settings = Settings()
