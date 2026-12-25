// RythuLink API — Cloudflare Worker fronting a Cloudflare Container that
// runs the existing FastAPI backend image (backend/Dockerfile) unchanged.
//
// Every request is proxied to ONE container instance ("singleton"): the
// backend keeps in-process state (rate limits, login lockout, order timeout
// loop), so it must run as a single process, exactly like on Render today.
import { Container, getContainer } from "@cloudflare/containers";

export interface Env {
  RYTHULINK_CONTAINER: DurableObjectNamespace<RythuLinkContainer>;

  // Non-secret vars (wrangler.jsonc "vars").
  APP_ENV?: string;
  SEED_DEMO?: string;
  PAYMENT_ADAPTER?: string;
  CORS_ORIGINS?: string;
  // Driver trips (optional; backend defaults 25 km and 10 minutes).
  DRIVER_OFFER_RADIUS_KM?: string;
  RETURN_WAIT_MINUTES?: string;
  // Admin live-trips board thresholds (optional; backend defaults 60 and 120 minutes).
  STUCK_PICKUP_MINUTES?: string;
  STUCK_DELIVERY_MINUTES?: string;
  // "1" = a product with no company in the catalogue can't be ordered until the
  // shop has shown its bag (optional; backend default off).
  REQUIRE_BAG_COMPANY?: string;
  // Outbox retention (optional; backend default 30 days for done events).
  OUTBOX_RETENTION_DAYS?: string;
  // App version gate + auth/rate-limit/worker tuning (optional; backend
  // defaults apply when unset). Without forwarding, setting these in the
  // dashboard silently does nothing in the container.
  APP_MIN_VERSION?: string;
  APP_LATEST_VERSION?: string;
  JWT_EXPIRE_DAYS?: string;
  RATE_LIMIT_PER_MINUTE?: string;
  WORKER_INTERVAL_SECONDS?: string;
  OUTBOX_MAX_ATTEMPTS?: string;
  OUTBOX_LEASE_SECONDS?: string;
  OUTBOX_POLL_SECONDS?: string;

  // Secrets / dashboard-set variables. Forwarded to the container process
  // as environment variables on start. Set them in the Cloudflare dashboard
  // (Worker -> Settings -> Variables and Secrets) or with
  // `wrangler secret put <NAME>`. Never commit values.
  DATABASE_URL?: string; // Neon Postgres pooled connection string
  JWT_SECRET?: string; // 32+ random chars; use the SAME value as Render
  // so existing logins keep working after the switch.
  ADMIN_PHONES?: string; // comma-separated admin mobile numbers
  GOOGLE_CLIENT_IDS?: string; // comma-separated web,iOS,Android client IDs
  // SMS OTP (parked until DLT; set whichever provider is configured):
  SMS_PROVIDER?: string;
  FAST2SMS_API_KEY?: string;
  FAST2SMS_SENDER_ID?: string;
  FAST2SMS_TEMPLATE_ID?: string;
  TWOFACTOR_API_KEY?: string;
  TWOFACTOR_TEMPLATE?: string;
  MSG91_AUTH_KEY?: string;
  MSG91_TEMPLATE_ID?: string;
  TWILIO_ACCOUNT_SID?: string;
  TWILIO_AUTH_TOKEN?: string;
  TWILIO_FROM_NUMBER?: string;
  // Private document storage (licence/bill photos). Cloudflare R2 via its
  // S3 API: S3_ENDPOINT_URL=https://<account-id>.r2.cloudflarestorage.com,
  // S3_REGION=auto. Unset = container's ephemeral disk (files vanish).
  S3_BUCKET?: string;
  S3_REGION?: string;
  S3_ENDPOINT_URL?: string;
  S3_ACCESS_KEY_ID?: string;
  S3_SECRET_ACCESS_KEY?: string;
}

// Everything the FastAPI app reads from its environment (backend/app/config.py),
// plus PORT. Only defined values are forwarded, so unset optional providers
// stay unset instead of becoming empty strings.
const FORWARDED_ENV = [
  "APP_ENV",
  "SEED_DEMO",
  "PAYMENT_ADAPTER",
  "CORS_ORIGINS",
  "DRIVER_OFFER_RADIUS_KM",
  "RETURN_WAIT_MINUTES",
  "STUCK_PICKUP_MINUTES",
  "STUCK_DELIVERY_MINUTES",
  "REQUIRE_BAG_COMPANY",
  "OUTBOX_RETENTION_DAYS",
  "APP_MIN_VERSION",
  "APP_LATEST_VERSION",
  "JWT_EXPIRE_DAYS",
  "RATE_LIMIT_PER_MINUTE",
  "WORKER_INTERVAL_SECONDS",
  "OUTBOX_MAX_ATTEMPTS",
  "OUTBOX_LEASE_SECONDS",
  "OUTBOX_POLL_SECONDS",
  "DATABASE_URL",
  "JWT_SECRET",
  "ADMIN_PHONES",
  "GOOGLE_CLIENT_IDS",
  "SMS_PROVIDER",
  "FAST2SMS_API_KEY",
  "FAST2SMS_SENDER_ID",
  "FAST2SMS_TEMPLATE_ID",
  "TWOFACTOR_API_KEY",
  "TWOFACTOR_TEMPLATE",
  "MSG91_AUTH_KEY",
  "MSG91_TEMPLATE_ID",
  "TWILIO_ACCOUNT_SID",
  "TWILIO_AUTH_TOKEN",
  "TWILIO_FROM_NUMBER",
  "S3_BUCKET",
  "S3_REGION",
  "S3_ENDPOINT_URL",
  "S3_ACCESS_KEY_ID",
  "S3_SECRET_ACCESS_KEY",
] as const;

export class RythuLinkContainer extends Container<Env> {
  // backend/Dockerfile CMD honours $PORT (uvicorn --port ${PORT:-8000});
  // we pin it to 8080 via envVars below and proxy to the same port.
  defaultPort = 8080;
  requiredPorts = [8080];

  // Keep the container alive 10 minutes after the last request. Billed
  // only while running (memory/disk on the provisioned basic instance),
  // and Workers Paid includes 25 GiB-hours/month, so a 10m tail keeps
  // pre-launch testing inside the $5 minimum instead of paying for idle
  // half-hours. Cold start after that is seconds (image is small, seed
  // is idempotent), unlike Render free tier's 30-60s wake-up. Raise this
  // (and/or enable the cron trigger in wrangler.jsonc) once real farmer
  // traffic makes warm starts worth more than the idle cost.
  sleepAfter = "10m";

  // Outbound internet is required: Neon Postgres, Google token
  // verification, and SMS providers are all external.
  enableInternet = true;

  // Readiness check during startup. FastAPI serves GET /health.
  pingEndpoint = "localhost/health";

  constructor(ctx: DurableObjectState<Env>, env: Env) {
    super(ctx, env);
    const envVars: Record<string, string> = { PORT: "8080" };
    for (const key of FORWARDED_ENV) {
      const value = env[key];
      if (value !== undefined && value !== "") {
        envVars[key] = value;
      }
    }
    this.envVars = envVars;
  }

  override onStart(): void {
    console.log("RythuLink container started");
  }

  override onStop(): void {
    console.log("RythuLink container stopped");
  }

  override onError(error: unknown): void {
    console.error("RythuLink container error", error);
  }
}

function singleton(env: Env) {
  // Fixed name = always the same Durable Object = same container instance.
  return getContainer(env.RYTHULINK_CONTAINER, "rythulink-api");
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    return singleton(env).fetch(request);
  },

  // Optional keep-warm (cron trigger is commented out in wrangler.jsonc).
  async scheduled(
    _event: ScheduledController,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<void> {
    ctx.waitUntil(
      singleton(env).fetch(new Request("http://container/health")),
    );
  },
} satisfies ExportedHandler<Env>;
