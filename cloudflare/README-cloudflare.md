# RythuLink API on Cloudflare Containers

Production runs on **Cloudflare Containers** (since 2026-12-18): the FastAPI
backend (`backend/Dockerfile`) behind a thin Worker proxy (`src/index.ts`),
with Neon Postgres. Render remains only as a fallback sharing the same
database; it is not the primary host.

## Workers Builds: production `main` only — previews disabled

- Production Workers Builds settings: production branch **`main`**, root
  directory **`cloudflare`**, build command **`npm run build`**, deploy
  command **`npx wrangler deploy`**. Pushes to `main` deploy production.
- **Preview builds are intentionally disabled** (`previews_enabled: false`,
  set 2026-12-23). They were failing on every PR branch: the preview deploy
  command `npx wrangler preview` used a separate invalid/insufficient build
  token and root directory, and failed with Cloudflare Authentication error
  code 10000 / Invalid access token 9109, while `main` builds were green.
  PR backend previews are not needed, so the red check was pure noise.
- Pull requests still run the GitHub JS test/typecheck/lint and backend
  pytest checks. Older PR heads keep their historical red Workers Builds
  check until they receive a new commit; that does not mean the PR code is
  broken.
- Do **not** re-enable previews without first creating a valid Cloudflare
  build token with the right permissions and reviewing the preview root
  directory/build/deploy commands end to end on a throwaway branch.

## How it fits together

- `wrangler.jsonc` — Worker `ruthulink` + one Container application
  (`RythuLinkContainer`, default scheduling policy, `basic` instance =
  1/4 vCPU / 1 GiB, `max_instances: 1`, APAC region constraint).
- The image is built by **GitHub Actions**
  (`.github/workflows/docker-image.yml`) with repo-root context — the
  Dockerfile `COPY`s `backend/...` and `data/...` — and pushed to GHCR as
  `ghcr.io/satishkodidela/rythulink-api:latest` (plus a `:sha-<commit>` tag).
  `wrangler.jsonc` references that registry image, so Cloudflare deploys
  never build Docker locally.
- `src/index.ts` — proxies every request to a single named container
  instance (the backend keeps in-process rate limits / login lockout /
  order-timeout loop, so it must be one process). It forwards Worker
  vars/secrets to the container as env vars and pins `PORT=8080`
  (the Dockerfile CMD honours `$PORT`). Container sleeps after 10 min idle;
  cold start is seconds.
- On every container start the image runs `alembic upgrade head` + the
  idempotent real-data seed, exactly like Render.

## Requirements

- **Workers Paid plan ($5/month)** — Cloudflare Containers is not on the
  free plan. Container usage is billed while the container runs, on top.
- Nothing else: no domain needed to start (you get a `*.workers.dev` URL).

## Step 0 — Build the image and make the GHCR package public

Cloudflare pulls the image from GHCR, so it must exist and be pullable
**before** the first Cloudflare deploy:

1. Push this code to `main` (or GitHub → **Actions** → **Docker image** →
   **Run workflow**). The workflow builds `backend/Dockerfile` and pushes
   `ghcr.io/satishkodidela/rythulink-api:latest` + `:sha-<commit>`.
   Wait for the run to go green.
2. **Make the package public** (one-time): GitHub profile/org →
   **Packages** → **rythulink-api** → **Package settings** →
   **Change visibility** → **Public**. Also link it to the `Ruthulink`
   repository there if asked. A private package cannot be pulled by
   Cloudflare without registry credentials, and the deploy will fail
   pulling the image.
   - The image contains no secrets (config comes from env vars at
     runtime), so public is safe.
3. Every later push to `main` touching `backend/**`, `data/**` or
   `cloudflare/**` rebuilds and retags `:latest` automatically. After a
   new image lands, redeploy the Worker (Workers Builds does this on push;
   or dashboard → rythulink-api → Deployments → Retry) so Cloudflare pulls
   the new `:latest` and rolls the container.

## Deploy from the Cloudflare dashboard (Workers Builds)

You are on: **Workers & Pages → Create → Select a repository**.

1. Select the **`Ruthulink`** repository → **Next**.
2. On the build settings screen:
   - **Project / Worker name:** `ruthulink` (must match `name` in
     `wrangler.jsonc`).
   - **Root directory:** `cloudflare`
   - **Build command:** `npm run build`
   - **Deploy command:** `npx wrangler deploy`
   - Production branch: `main`.
   - **Preview builds: disabled** (see above — do not enable without a
     valid build token and a reviewed preview configuration).
3. Before the first deploy succeeds end-to-end, add the secrets (below).
   The Worker will deploy without them, but the container will refuse to
   start in production mode until `DATABASE_URL`, `JWT_SECRET` and
   `ADMIN_PHONES` are set (that fail-loud check is deliberate).
4. **Save and Deploy.** Cloudflare pulls the GHCR image (Step 0 must be
   done first, package public). Later pushes to `main` redeploy
   automatically; pushes touching `backend/**`/`data/**` also rebuild the
   image via GitHub Actions — if the Worker deploy runs before the image
   build finishes, it pulls the previous `:latest`; just retry the
   deployment once the Actions run is green.

## Secrets / variables to set

Dashboard: **Workers & Pages → rythulink-api → Settings → Variables and
Secrets**. Add as **Secret** (encrypted), copying the same values currently
in Render (Render dashboard → rythulink-api → Environment):

| Name | Required | Notes |
|---|---|---|
| `DATABASE_URL` | ✅ | Neon pooled connection string (same as Render) |
| `JWT_SECRET` | ✅ | **Same value as Render**, so existing app logins keep working |
| `ADMIN_PHONES` | ✅ | Admin mobile number(s), comma-separated |
| `GOOGLE_CLIENT_IDS` | for Google login | `web,iOS` client IDs, comma-separated |
| `SMS_PROVIDER`, `FAST2SMS_*`, `TWOFACTOR_*`, `MSG91_*`, `TWILIO_*` | later | Only when an SMS provider is configured (DLT pending) |

Non-secrets (`APP_ENV=production`, `SEED_DEMO=0`, `PAYMENT_ADAPTER=off`,
`CORS_ORIGINS`) are already in `wrangler.jsonc` `vars` — don't duplicate
them in the dashboard.

After adding/changing secrets, redeploy (Workers Builds → Retry deployment,
or push any commit) so the container restarts with the new env.

## Verify

Your URL will look like `https://rythulink-api.<your-subdomain>.workers.dev`.

1. Open `https://rythulink-api.<your-subdomain>.workers.dev/health`
   → expect `{"status":"ok"}` (first hit may take a few seconds while the
   container starts and seeds).
   This only says that the server is up. Point an uptime monitor at
   `.../health/ready` instead: it also asks the database and answers 503 when
   that fails. Each check wakes a sleeping container, which is billed.
2. Open `.../api/v1/products` → expect the 92-product catalogue.
3. Open `.../api/v1/shops/directory` → expect the 272 Suryapet shops.
4. Compare response time with Render after 20+ min idle on both.

Logs: dashboard → rythulink-api → **Logs** (Worker) and
**Containers** (container stdout: migrations, seed, uvicorn).

## Switch the apps to Cloudflare (only after verify passes)

The API base URL is baked into the apps, defaulting to Render:

- `packages/api/src/client.ts` — default `https://rythulink-api.onrender.com/api/v1`
  (overridable at publish time with `EXPO_PUBLIC_API_URL`).
- `apps/admin/src/api.ts` — `LIVE_API_URL` (and its test in `api.test.ts`).

Change both defaults to `https://rythulink-api.<your-subdomain>.workers.dev/api/v1`,
then republish the three Expo previews and redeploy the admin to GitHub
Pages. Keep Render running for a few days as instant fallback.

## Rollback to Render

Render is untouched by this migration. To roll back, point the two files
above back to `https://rythulink-api.onrender.com/api/v1` and republish —
no data migration either way, both hosts use the same Neon database.
Note: while both hosts run, both run the order-timeout loop against the
same DB; that is safe (timeouts are idempotent state transitions), but
don't leave both serving real traffic long-term — in-process rate limits
and login lockout are per-host.

## Known limits

- Uploaded licence/bill photos live on the container's ephemeral disk and
  vanish on redeploy/restart **until object storage is configured**. The
  backend supports Cloudflare R2 (S3 API) out of the box; to turn it on:
  1. Cloudflare dashboard -> R2 -> create a private bucket (e.g.
     `rythulink-docs`, no public access, no custom domain).
  2. R2 -> Manage API tokens -> create a token with **Object Read & Write**
     scoped to that bucket only. Note the Access Key ID, Secret Access Key
     and the S3 endpoint `https://<account-id>.r2.cloudflarestorage.com`.
  3. Worker -> Settings -> Variables and Secrets: add `S3_BUCKET`,
     `S3_REGION=auto`, `S3_ENDPOINT_URL`, and secrets `S3_ACCESS_KEY_ID`,
     `S3_SECRET_ACCESS_KEY`. Redeploy; `POST /api/v1/uploads` then returns
     `"storage": "s3"`.
  R2 has a free monthly allowance (check current R2 pricing); licence and
  bill photos are small. Files uploaded before the switch stay on the old
  disk and are lost on the next restart, so ask affected shops to re-upload.
- Single instance by design (see above). Scaling out needs Redis-backed
  rate limits/lockout and a separate timeout worker first.
- Container sleeps after 10 min idle (`sleepAfter` in `src/index.ts`), keeping pre-launch testing inside the Workers Paid included usage.
  For zero cold starts, uncomment the cron trigger in `wrangler.jsonc`
  (pings `/health` every 8 min) — the container then runs ~24×7 and is
  billed accordingly.

## Local commands (optional)

```sh
cd cloudflare
npm install
npm run typecheck
npm run deploy        # manual deploy instead of Workers Builds
# npx wrangler dev    # local Worker; container image is pulled from GHCR
```

To build the image manually instead of via Actions:
`docker build -f backend/Dockerfile -t ghcr.io/satishkodidela/rythulink-api:latest .`
from the repo root, then push it to GHCR.
