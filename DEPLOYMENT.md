# Deployment Guide

This guide covers building, running, proxying, verifying, backing up, migrating, and rolling back ChatApp. The Docker images and isolated Compose stacks were built and smoke-tested locally (2026-12-19) on an isolated loopback stack with disposable MongoDB; **no cloud deployment, real production MongoDB/Atlas connection, TLS termination, or paid resource was used**. A single-service Render deployment is supported and was validated locally against the real frontend build. Treat managed-database, TLS, and cloud capacity behavior as still requiring a staging run.

## Components

| Component | Source | Runtime |
| --- | --- | --- |
| Frontend SPA | `Frontend/` | Vite build → static files served by Nginx (`Frontend/Dockerfile`, `Frontend/nginx/default.conf`) or by Express in single-service mode (`SERVE_FRONTEND=true`) |
| Backend API + Socket.IO | `Backend/` | Node.js ≥ 20.19 (image uses `node:22-alpine`), `node index.js` with production dependencies only, non-root `node` user, `tini` PID 1 |
| Database | MongoDB 7 (Compose staging) or managed MongoDB with TLS (production/Render) | Private network only in staging |
| Edge | Nginx (Docker Compose) or Render's HTTPS edge / external TLS reverse proxy | Publishes only HTTP/HTTPS; proxies `/api` and `/socket.io` same-origin |

## Environment templates

Never commit real credentials. Templates contain placeholders that the backend config validation rejects unless replaced. The backend also rejects placeholder values starting with `replace-`, `change-me`, `changeme`, `your-`, `example`, or `placeholder`.

Generate secrets:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

### Local development (`Backend/.env.example`)

```dotenv
NODE_ENV=development
PORT=5002
MONGODB_URI=mongodb://127.0.0.1:27017/chatapp
JWT_TOKEN=<>= 32 random characters>
CLIENT_ORIGIN=http://localhost:3001
SESSION_TTL_DAYS=7
TRUST_PROXY=false
```

### Isolated staging Compose (`deploy/env/staging.env.example`)

Copy to `deploy/env/staging.env` (git-ignored) and replace every placeholder:

```dotenv
NODE_ENV=staging
PORT=5002
MONGO_ROOT_USER=chatapp
MONGO_ROOT_PASSWORD=<strong db password>
MONGODB_URI=mongodb://chatapp:<same password>@mongo:27017/chatapp?authSource=admin
JWT_TOKEN=<>= 32 random characters>
CLIENT_ORIGIN=http://localhost:8080
SESSION_TTL_DAYS=7
TRUST_PROXY=true
```

`NODE_ENV=staging` keeps cookies usable over the stack's local HTTP (`http://localhost:8080`). Do not use it as a substitute for production TLS; set `NODE_ENV=production` when serving over HTTPS.

### Production (`deploy/env/production.env.example`)

Inject these from a secret manager at runtime (do not bake into images):

```dotenv
NODE_ENV=production
PORT=5002
MONGODB_URI=mongodb+srv://<app-user>:<password>@<cluster>/chatapp?retryWrites=true&w=majority
MONGODB_SERVER_SELECTION_TIMEOUT_MS=5000
JWT_TOKEN=<>= 32 random characters>
SESSION_TTL_DAYS=7
CLIENT_ORIGIN=https://chat.example.com
TRUST_PROXY=true

# Single-service option (Render): Express serves Frontend/dist, /api and /socket.io
# SERVE_FRONTEND=true
# FRONTEND_DIST_PATH=../Frontend/dist

# Optional driver pool tuning (defaults shown; benchmarks kept the defaults)
# MONGODB_MAX_POOL_SIZE=100
# MONGODB_MIN_POOL_SIZE=0
# MONGODB_MAX_CONNECTING=2
```

When `SERVE_FRONTEND=true`, `CLIENT_ORIGIN` may be omitted on Render: the backend falls back to Render's `RENDER_EXTERNAL_URL` (`https://<service>.onrender.com`) as the exact allowed origin. Set `CLIENT_ORIGIN` explicitly (comma-separated if needed) when using a custom domain or another platform.

Production requirements:

- **HTTPS is mandatory**: session cookie gets `Secure` under `NODE_ENV=production`, and `SameSite=Strict` requires the SPA, API, and Socket.IO to be same-origin from the browser's perspective.
- `TRUST_PROXY=true` only behind a proxy that overwrites/validates `X-Forwarded-For` and terminates TLS, and when the backend is not directly reachable from the internet.
- Use a dedicated least-privilege MongoDB user restricted to the app database.
- `SESSION_TTL_DAYS` controls cookie, JWT, and server session expiry (1–30, default 7).
- Rate limits are enabled unless `RATE_LIMIT_DISABLED=true`; never disable them in production.

## Docker images

### Backend (`Backend/Dockerfile`)

- Multi-stage: `deps` runs `npm ci --omit=dev`; `runtime` copies only application code (`app.js`, `index.js`, `config`, `controller`, `lib`, `middleware`, `models`, `routes`, `SocketIO`, `scripts`), runs as `USER node`, exposes `5002`, healthcheck hits `/healthz`, entrypoint `tini`, command `node index.js`.
- `Backend/.dockerignore` excludes `.env*`, `node_modules`, tests, coverage, logs, backups, and git metadata. The runtime `dotenv` call still looks for `/app/.env`; in containers, supply configuration via environment variables/`env_file` instead.

### Frontend (`Frontend/Dockerfile` + `Frontend/nginx/default.conf`)

- Multi-stage: `node:22-alpine` runs `npm ci` + `npm run build`; `nginx:1.27-alpine` serves `dist/` and includes the reverse-proxy config.
- Nginx proxies `/api/` to `http://backend:5002`, proxies `/socket.io/` with WebSocket upgrade (`Upgrade`/`Connection`, `proxy_buffering off`, 75 s read/send timeout), proxies `/healthz` and `/readyz`, serves `/nginx-health`, caches `/assets/` immutably, serves `index.html` with `no-store`, sets `X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy`, gzip, `server_tokens off`, and a 64 kb `client_max_body_size`.
- `Frontend/.dockerignore` excludes `node_modules`, `dist`, Playwright output, and env files.

For production TLS, front Nginx with a TLS-terminating proxy (or adapt `deploy/nginx/tls.conf.example`, which shows an HTTPS 443 server block and HTTP→HTTPS redirect). Set `CLIENT_ORIGIN=https://<host>` to match exactly.

## Isolated Compose stacks

### Development database only (`docker-compose.dev.yml`)

Project name `chatapp-dev`; runs MongoDB 7 bound to `127.0.0.1:27018` with its own volume/network (no auth, loopback only). Use it with:

```bash
docker compose -f docker-compose.dev.yml up -d
# Backend .env: MONGODB_URI=mongodb://127.0.0.1:27018/chatapp_dev
```

It never shares data/network with staging or the default port 27017.

### Staging stack (`docker-compose.yml`)

Project name `chatapp-staging`; services `mongo` (auth, healthcheck, private network, `mongo_data` volume), `backend` (env file, healthy-Mongo dependency, internal port 5002, `/readyz` healthcheck, `init: true`), and `frontend` (published `8080:80`, healthy-backend dependency, Nginx healthcheck). Only Nginx is published.

```bash
cp deploy/env/staging.env.example deploy/env/staging.env
# edit deploy/env/staging.env: replace placeholders
docker compose --env-file deploy/env/staging.env up -d --build
docker compose --env-file deploy/env/staging.env ps
curl -i http://localhost:8080/healthz
curl -i http://localhost:8080/readyz
```

Tear down without deleting data: `docker compose --env-file deploy/env/staging.env down`. To delete staging data as well: add `-v` (destructive).

Local verification performed (2026-12-19, isolated loopback only): both images built; staging Mongo/backend/frontend reached healthy; `/`, `/api`, `/socket.io` WebSocket upgrade, `/healthz`, `/readyz`, and `/nginx-health` worked through Nginx; two users signed up, exchanged a live message, and read history through Nginx; CSRF/origin/unauthorized checks returned the expected 403/401; `docker compose restart backend` kept the stack healthy; the dev Mongo stack was healthy on `127.0.0.1:27018`; image history/config contained none of the locally generated staging secrets. The host's port 8080 was occupied by an unrelated service, so the local run published Nginx on `127.0.0.1:18080` with a temporary override; the repository compose file remains `8080:80`.

## Render single-service deployment

`render.yaml` describes one Render web service that serves the built SPA, REST API, and Socket.IO from the same origin, plus an external managed MongoDB (for example MongoDB Atlas). No resource is created by the repository; applying the blueprint is an explicit operator action.

- **Build:** `npm ci --omit=dev --prefix Backend && npm ci --include=dev --prefix Frontend && npm run build --prefix Frontend`
- **Start:** `npm start --prefix Backend` (runs `node Backend/index.js` from the repo root)
- **Health check:** `/readyz` (returns 503 until MongoDB is reachable)
- **Required runtime settings:** `NODE_ENV=production`, `SERVE_FRONTEND=true`, `TRUST_PROXY=true`, `MONGODB_URI` (managed TLS URI, set in the Render dashboard, never committed), and a random `JWT_TOKEN` (the blueprint generates one).
- **Origin:** `RENDER_EXTERNAL_URL` is used as the `CLIENT_ORIGIN` fallback. Set `CLIENT_ORIGIN=https://<custom-domain>` explicitly when using a custom domain; comma-separated origins are supported.
- **Port:** Render supplies `PORT`; the backend reads it dynamically and listens on all interfaces.
- **Frontend path:** by default the backend serves `Frontend/dist` relative to the repository; override with `FRONTEND_DIST_PATH` if the build is elsewhere. If `SERVE_FRONTEND=true` but `index.html` is missing, startup fails with a redacted `ConfigError` instead of serving API-only traffic.
- **Routing/security:** static assets are cached immutably, `index.html` is `no-cache`, SPA deep links fall back to `index.html`, and `/api/*`, `/socket.io`, `/healthz`, and `/readyz` are excluded from the SPA fallback (unknown API paths return JSON 404s). Production cookies are `HttpOnly`, `SameSite=Strict`, and `Secure`; Helmet CSP applies to the SPA and was verified in a real browser with no violations.
- **Scaling:** keep **one** instance. Presence, Socket.IO connection throttling, and the session reaper are in-memory. The blueprint's `free` plan is evaluation-only (spin-down drops WebSockets); use an always-on paid instance for production.

Local single-service validation (2026-12-19, disposable in-memory MongoDB, no cloud resource): production-mode startup with the real Vite build passed 17/17 checks (secure cookie attributes, Render origin fallback, static assets, SPA fallback, JSON API 404s, CSRF/origin rejection, same-origin WebSocket, live send/delivery), and a two-user browser smoke run passed 8/8 (signup, reload/session restore, live message, read receipt, no CSP/console/page errors). Render itself was **not** deployed.

### Render rollout and rollback

1. Create the Blueprint from `render.yaml`, set `MONGODB_URI` (and `CLIENT_ORIGIN` for a custom domain), and let Render build/start the service.
2. Confirm `/readyz` is 200 and the service log has `server_started` with `"serveFrontend":true` and no secrets.
3. Run the staging smoke checklist below against the Render URL (HTTPS, real browser, two disposable accounts).
4. To roll back, redeploy the previous Render deploy/commit from the dashboard (or revert the commit and let auto-deploy rebuild). Keep the previous image/deploy available; a schema-incompatible rollback still requires the database backup described below. Render environment variables are retained per service; do not restore old leaked secrets.

## Health checks, graceful shutdown, logging

- **Liveness**: `GET /healthz` → `200 {"status":"ok"}` (no auth, no DB access).
- **Readiness**: `GET /readyz` → pings MongoDB via admin ping; `200 {"status":"ready"}` or `503 DATABASE_UNAVAILABLE`.
- **Startup**: `index.js` validates config, awaits MongoDB connection before listening, logs redacted structured errors and exits 1 on failure.
- **Shutdown**: on `SIGINT`/`SIGTERM` it stops Socket.IO, stops accepting HTTP connections, disconnects MongoDB, logs `shutdown_started`/`shutdown_complete`, and exits; a 10-second timer forces exit with `shutdown_timeout`.
- **Logs**: JSON lines to stdout/stderr with timestamp, level, event, request ID. Request completion logs omit bodies and query strings; sensitive fields (passwords, tokens, cookies, emails, message text, user lists, URIs) are redacted; errors are summarized by name/code only. `X-Request-Id` is set on every response and included on 5xx errors.
- **Monitoring suggestions**: alert on readiness failures, elevated 5xx rate, `startup_failed`, `shutdown_timeout`/`shutdown_failed`, and repeated `session_reaper_deferred`/database warnings. Do not ship logs containing secrets; redaction is best-effort and application logs should still be access-controlled.

## Backup and restore

Take a fresh backup before any migration or deployment that can change data.

```bash
# Backup (self-hosted mongodump; for Atlas use mongodump with the SRV URI or provider snapshots)
mongodump --uri="mongodb+srv://<user>:<password>@<cluster>/chatapp" \
  --archive=chatapp-$(date +%F).archive --gzip

# Restore into a SCRATCH database first to verify (never overwrite production without confirmation)
mongorestore --uri="mongodb://127.0.0.1:27017/chatapp_restore_check" \
  --archive=chatapp-YYYY-MM-DD.archive --gzip --drop

# Destructive production restore (verify target first)
mongorestore --uri="mongodb+srv://<user>:<password>@<cluster>/chatapp" \
  --archive=chatapp-YYYY-MM-DD.archive --gzip --drop
```

Operational practices:

- Schedule regular backups (provider snapshots or `mongodump`) and store them encrypted off-host with retention.
- Periodically test restores into a scratch database.
- Record backup time/checksum before migrations; keep it until staging verification and production rollout are complete.

## Conversation schema migration

If upgrading a database created by the older schema (conversation documents with a `messages` array or messages without `conversationId`), run the migration script with an explicit URI (it never reads the app's `.env`):

```bash
cd Backend
# 1) Dry run (default, no writes). Review stats.
MONGODB_URI="mongodb://127.0.0.1:27017/chatapp" npm run migrate:conversations

# 2) Take a backup (see above).

# 3) Apply, then verify.
MONGODB_URI="mongodb://127.0.0.1:27017/chatapp" npm run migrate:conversations -- --apply --batch-size 100
```

The script canonicalizes/merges legacy pair conversations, links message references and orphan messages, removes legacy arrays only after linking, preserves history, tracks progress in `migration_checkpoints` (resumable, idempotent), and verifies before exiting non-zero on failure. New/updated app reads remain legacy-tolerant until migrated. The old application does **not** understand migrated records where the old schema expected embedded arrays; rollback after apply requires the backup.

**No migration was run against real data in this work.** Test dry-run → backup → apply → smoke tests on an isolated staging copy first.

## Graceful rollout (production checklist)

1. **Prerequisites**: domain + TLS certificate, managed MongoDB with least-privilege user and backups, secret manager values, `CLIENT_ORIGIN` set to the exact HTTPS origin, `TRUST_PROXY=true` only behind the trusted proxy.
2. **Build artifacts**: build/tag backend and frontend images from the reviewed commit, or build the Render single service; run the automated test suites first (see `PRODUCTION_READINESS.md` and `PERFORMANCE_REPORT.md`).
3. **Database**: confirm connectivity from the backend network, take a backup, and run the migration dry-run (then backup → `--apply` if upgrading legacy data). Do not run migrations automatically at container start.
4. **Deploy** the backend with `NODE_ENV=production` and secrets injected; confirm `/healthz` and `/readyz` return 200. For Render single-service mode, `SERVE_FRONTEND=true` serves the SPA from the same process.
5. **Deploy** the frontend + Nginx/TLS proxy (Docker Compose) or confirm Render serves the SPA same-origin; verify HTTPS redirect, valid certificate, static SPA loads, and `/api` and `/socket.io` upgrade work.
6. **Smoke tests** (below) using disposable accounts on a staging environment first.
7. **Observe**: watch readiness, error rate, logs (no credentials/message text), WebSocket connection stability, and rate-limit 429s.
8. **Record** deployed version/tag, backup location, and rollback owner.

### Staging/production smoke tests

- Signup, logout, login, reload → `GET /api/user/me` restores identity; `localStorage`/`sessionStorage` hold no auth material; `chatapp_session` is HttpOnly (not readable from JS), `SameSite=Strict`, and `Secure` under HTTPS.
- Missing/wrong CSRF or disallowed Origin on POST → 403; expired/revoked session → 401 and socket disconnect with `sessionRevoked`.
- Two users send/receive; a third user's message shows an unread badge without leaking into the open thread; exactly one copy after opening, reconnect, and refresh.
- Sent → Delivered → Read ticks update live (recipient online/opens thread) and after recipient reconnect (missed delivery backfill).
- Typing indicator appears only to the peer and clears on send/blur/disconnect; reply, edit (with “edited” label), delete for me (only requester), delete for everyone (sender only, tombstone) behave correctly; unauthorized edit/delete returns 403/404.
- Message search returns only visible participant messages, hides deleted ones, and paginates; conversation list is ordered by latest activity with previews and unread badges.
- Profile full name update, last-seen privacy toggle, and password change (other sessions revoked, current session valid) work.
- Theme toggle persists across reload; mobile width shows sidebar/back navigation, scroll-to-bottom, and offline/reconnecting banners.
- Multi-tab: closing one tab keeps presence online; closing all updates authorized peers only; hidden last seen never discloses a timestamp.
- `/healthz`, `/readyz` correct; unauthenticated Socket.IO handshake and disallowed origin rejected; logs contain request IDs and no credentials/message text; rate limits return 429.
- If migrating: dry-run on staging copy, backup, `--apply`, verify counts/history, rerun smoke tests.

## Isolated local load test

`Backend/scripts/load-test.js` (`npm run load:test`) exercises signup, Socket.IO connections, concurrent sends, and socket fan-out against an **isolated local** server. It refuses non-loopback targets unless `LOAD_TEST_ALLOW_NON_LOCAL=true` is explicitly set (do not set it for shared/staging/production systems), never loads `Backend/.env`, and prints a JSON summary (failures, delivered events, throughput, latency p50/p95/max).

```powershell
# Terminal 1 — in-memory test backend, port 5099 (never real data)
cd Backend
$env:E2E_BACKEND_PORT="5099"; $env:E2E_CLIENT_ORIGIN="http://127.0.0.1:3001"
node test/e2e-server.js

# Terminal 2
cd Backend
$env:LOAD_TEST_URL="http://127.0.0.1:5099"
npm run load:test        # tunables: LOAD_TEST_USERS, LOAD_TEST_MESSAGES
```

Actual local run result (2026-12-19, 8 users, 10 messages/sender, before the Phase 2 optimizations): 80/80 sends succeeded, 0 failures, 160 socket `newMessage` events (sender echo + receiver), 2.48 s elapsed, ~32.2 msg/s, latency min 1969.9 ms / p50 2337.2 ms / p95 2455.8 ms / max 2468.3 ms. This is a small in-memory functional load check, not a capacity benchmark of production infrastructure.

For the reproducible before/after capacity investigation (5/10/25/50 users; sequential/sustained/burst; delivery correctness, DB operations, pool, event loop, CPU/RSS, and limitations), see [`PERFORMANCE_REPORT.md`](PERFORMANCE_REPORT.md) and `Backend/scripts/perf-benchmark.js` (`npm run perf:benchmark`). The optimized sustained 50-user run measured **175.0 msg/s** with **P95 310.96 ms** and 3 database operations per message on the local benchmark host.

## Rollback

1. Keep the previous backend/frontend artifacts tagged and available before each deployment; on Render, keep the previous deploy/commit available in the dashboard.
2. **Code-only issue**: roll back the application artifact/image to the previous version first; static frontend rollback is independent of backend unless the API contract changed. Render: redeploy the previous deploy or revert the commit.
3. **Schema/data issue**: stop writes or roll back the previous app version only if it is compatible with current data. For the conversation migration, the old version expects legacy arrays, so restore the pre-migration `mongodump` backup (or reverse-migrate only if explicitly tested) before starting the old app.
4. **Secret rotation rollback**: rotating `JWT_TOKEN` invalidates all sessions by design; users must log in again. Do not restore an old leaked secret.
5. Re-check `/healthz`, `/readyz`, login, send/receive, delivery/read receipts, and unread counts after rollback; review logs for the failure cause.

## Scaling note

Presence, connection throttling, and session-reaper tracking are in-memory and single-instance. Before adding replicas, introduce a shared Socket.IO adapter and shared presence/revocation store (e.g., Redis), and update `SocketIO/server.js` and `isUserOnline` accordingly.
