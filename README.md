# ChatApp

A full-stack 1:1 chat application with reliable message delivery, server-side sessions, private conversation history, and modern realtime chat features.

- **Frontend (`Frontend/`)**: React 19, Vite, Tailwind CSS 4 + DaisyUI 5, Zustand, Socket.IO client. Dark-first UI with a persisted light/dark toggle and responsive mobile/tablet/desktop layouts.
- **Backend (`Backend/`)**: Node.js, Express 5, Mongoose, MongoDB, Socket.IO.
- **Deployment assets**: Dockerfiles, Nginx reverse proxy with WebSocket upgrade, isolated Compose stacks (dev/staging), placeholder-only env templates, TLS example, backup/restore/rollback docs.

## Documentation

| Document | Contents |
| --- | --- |
| [`ARCHITECTURE.md`](ARCHITECTURE.md) | Mermaid component, auth, and message-sequence diagrams; database ER diagram/indexes; security model; single-instance limits |
| [`API_DOCUMENTATION.md`](API_DOCUMENTATION.md) | All REST endpoints, payloads, error codes, status codes, and Socket.IO events |
| [`DEPLOYMENT.md`](DEPLOYMENT.md) | Docker/Compose/Nginx, Render single service, environment templates, HTTPS/cookies/CSRF/proxy, health/logging, backup/restore, migration, load test, rollback, staging smoke tests |
| [`PERFORMANCE_REPORT.md`](PERFORMANCE_REPORT.md) | Reproducible before/after benchmarks, methodology, latency/throughput/resource results, limitations |
| [`PRODUCTION_READINESS.md`](PRODUCTION_READINESS.md) | Verified evidence, unrun checks, limitations, operator actions, release checklist |

## Features

- **Reliable messaging**: persisted-before-emit sends, idempotent retries with `clientMessageId`, canonical one-to-one conversations, cursor pagination, reconnect reconciliation, missed-message recovery, delivery backfill when a recipient comes online.
- **Receipts & presence**: Sent / Delivered / Read indicators with live socket events; typing indicators; online status; last-seen timestamps with a privacy toggle (`showLastSeen`).
- **Message actions**: reply with quoted snapshot, edit with “edited” label (owner only), delete for me (per-user hide), delete for everyone (sender-only tombstone).
- **Navigation & search**: conversation list sorted by latest activity with previews and unread badges; people search; debounced, paginated in-conversation message content search; date separators and timestamps.
- **Profile management**: update full name and last-seen privacy; change password (requires current password, revokes other sessions).
- **UX polish**: dark/light theme toggle persisted in `localStorage` (no auth material in Web Storage), responsive sidebar/back navigation, skeletons, empty/error states, retry failed sends, scroll-to-bottom button, scroll-preserving older-page loads, offline/reconnecting banners, keyboard-accessible controls.
- **Security**: HttpOnly SameSite=Strict session cookie + opaque server-side sessions, CSRF double-submit + origin guard, Helmet, CORS allow-list, rate limits, bcrypt, participant-scoped authorization on every message path, redacted structured logging.

## Supported runtimes

- Node.js **>= 20.19.0** (CI uses Node 22; developed and tested on Node 22.17.0 / npm 11.6.2).
- MongoDB (local, Docker, or Atlas). Automated tests use an in-memory MongoDB binary via `mongodb-memory-server`; no live database is needed or used for tests.

## Quick start (local development)

**Do not use, copy, print, or commit any pre-existing `.env` file.** Start from the placeholder-only template.

```bash
# 1. Backend
cd Backend
npm ci
cp .env.example .env          # PowerShell: Copy-Item .env.example .env
# Edit .env and set:
#   MONGODB_URI=mongodb://127.0.0.1:27017/chatapp
#   JWT_TOKEN=<new random value>
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
npm run dev                   # nodemon, development only; production uses: npm start / node index.js

# 2. Frontend (second terminal)
cd Frontend
npm ci
npm run dev                   # http://localhost:3001, strict port
```

Local ports and routing:

| Service | Port | Notes |
| --- | --- | --- |
| Frontend (Vite dev) | 3001 | `strictPort: true`; must match `CLIENT_ORIGIN` |
| Backend HTTP + Socket.IO | 5002 | `PORT` in `Backend/.env` |
| Vite proxy | `/api` and `/socket.io` (WebSocket enabled) | forwards to `VITE_BACKEND_TARGET` or `http://localhost:5002` |
| Dev Mongo Compose | 27018 | `docker compose -f docker-compose.dev.yml up -d` (loopback only) |

The browser always calls same-origin `/api` and `/socket.io`; there are no hardcoded `localhost` URLs in the client and no `userId` query parameter on the Socket.IO handshake.

### Backend configuration

All variables are validated at startup. Startup errors name the invalid setting only and never print values.

| Variable | Required | Description |
| --- | --- | --- |
| `NODE_ENV` | no | `development` (default), `production`, or `test` |
| `PORT` | no | 1–65535, default `5002` |
| `MONGODB_URI` | yes | `mongodb://` or `mongodb+srv://` connection string |
| `JWT_TOKEN` (or `JWT_SECRET`) | yes | ≥ 32 characters; placeholder values (`replace-…`, `change-me`, `your-…`, `example`, `placeholder`) are rejected. Signs short-lived session-bound JWTs |
| `CLIENT_ORIGIN` | yes in production | Comma-separated exact browser origins, e.g. `http://localhost:3001` or `https://chat.example.com`. Defaults to `http://localhost:3001` outside production |
| `SESSION_TTL_DAYS` | no | 1–30, default `7`; controls cookie, JWT, and server session expiry |
| `TRUST_PROXY` | no | Set `true` only behind a correctly configured reverse proxy so secure cookies / client IPs work |
| `MONGODB_SERVER_SELECTION_TIMEOUT_MS` | no | 100–60000, default `5000` |
| `MONGODB_MAX_POOL_SIZE` | no | 1–200, default `100` |
| `MONGODB_MIN_POOL_SIZE` | no | 0–100 and ≤ max, default `0` |
| `MONGODB_MAX_CONNECTING` | no | 1–100, default `2` |
| `SERVE_FRONTEND` | no | `true` serves the built `Frontend/dist` SPA from Express (Render single service); default `false` (Docker/Nginx serves it) |
| `FRONTEND_DIST_PATH` | no | Optional built-SPA directory override; default `../Frontend/dist` relative to `Backend/` |
| `RENDER_EXTERNAL_URL` | no | Injected by Render; used as the `CLIENT_ORIGIN` fallback only when `CLIENT_ORIGIN` is unset |
| `RATE_LIMIT_DISABLED` | no | Never set in production. Used only for isolated test tooling |

`Backend/.env.example` contains placeholders only. `.gitignore` excludes `.env` and `.env.*` (except `.env.example`), `deploy/env/*.env`, `node_modules/`, logs, builds, coverage, Playwright output, and database backup/migration artifacts repository-wide.

## API and realtime overview

Full request/response details and error codes are in [`API_DOCUMENTATION.md`](API_DOCUMENTATION.md).

| Method & path | Auth | Purpose |
| --- | --- | --- |
| `GET /healthz` | none | Liveness: `{status:"ok"}` |
| `GET /readyz` | none | Readiness: pings MongoDB, `200` or `503` |
| `GET /api/user/csrf` | none | Sets/returns readable CSRF cookie |
| `POST /api/user/signup` | none + CSRF | Create account and session (`201`) |
| `POST /api/user/login` | none + CSRF | Create session (`200`) |
| `POST /api/user/logout` | cookie + CSRF | Revoke current session, clear cookies, disconnect its sockets |
| `GET /api/user/me` | cookie | Restore identity `{_id, fullname, email}` |
| `GET /api/user/profile` | cookie | Own profile with `showLastSeen` / `lastSeenAt` |
| `PATCH /api/user/profile` | cookie + CSRF | Update `fullname` and/or `showLastSeen` |
| `POST /api/user/change-password` | cookie + CSRF | Verify current password, set new one, revoke/disconnect other sessions |
| `GET /api/user/allusers?search=&cursor=&limit=` | cookie | Search other users; only `_id`, `fullname`, `email`; cursor pagination (default 20, max 50) |
| `POST /api/message/send/:recipientId` | cookie + CSRF | Send trimmed 1–4000 char message `{message, clientMessageId, replyToId?}`; idempotent per sender; sets `deliveredAt` if recipient online |
| `GET /api/message/get/:peerId?limit=&cursor=` | cookie | Cursor-paginated history (oldest→newest page; default 30, max 100); marks incoming messages delivered/read and emits receipts |
| `GET /api/message/conversations?limit=` | cookie | Conversations sorted by latest activity with peer profile, latest visible message/preview, unread count |
| `GET /api/message/search?q=&peerId=&cursor=&limit=` | cookie | Escaped case-insensitive content search, participant-scoped, hides deleted, cursor-paginated |
| `PATCH /api/message/:id` | cookie + CSRF | Edit own message (`{message}`), sets `editedAt`, emits `messageUpdated` |
| `DELETE /api/message/:id?scope=me\|everyone` | cookie + CSRF | Delete for me (participant) or for everyone (sender only, tombstone), emits `messageDeleted` |
| `POST /api/message/read/:peerId` | cookie + CSRF | Mark conversation read, emit delivery/read receipts |
| `GET /api/message/unread` | cookie | Per-sender unread counts |

### Socket.IO

Authenticated from the `HttpOnly` session cookie during the handshake (no client-supplied user ID); browser origins are checked against `CLIENT_ORIGIN`. Sockets join `user:<id>` and `session:<id>`; a periodic reaper disconnects expired/revoked sessions with `sessionRevoked`.

- **Client → server**: `typing {peerId, isTyping}` — authorized conversation peers only, trailing-throttled to ≤1 update per 400 ms per socket, never stored, cleared on disconnect.
- **Server → client**: `newMessage`, `messageUpdated`, `messageDeleted`, `messagesDelivered {recipientId, deliveredAt}`, `messagesRead {readerId, readAt}`, `typingUpdate {userId, isTyping}`, `onlineUsers`, `presenceState [{userId, online, lastSeenAt}]`, `presenceUpdate {userId, online, lastSeenAt}`, `sessionRevoked {reason}`. Presence and typing are only emitted to authorized conversation peers; hidden last-seen timestamps are always `null`.

## Architecture and behavior

- **Auth/session**: signup/login issue an opaque random server-side session (`sessions` collection, TTL-indexed) plus an HttpOnly, `SameSite=Strict`, `Path=/` cookie `chatapp_session` (`Secure` in production). The cookie, JWT, and server session share one expiry. Logout and password change revoke sessions and disconnect their sockets. Email is normalized lowercase; duplicates return `409 EMAIL_TAKEN` even under races.
- **CSRF & origin**: cookie-authenticated non-GET requests require `x-csrf-token` matching the readable `csrf_token` cookie (timing-safe) and a trusted Origin/Referer. Security headers via Helmet, explicit CORS allow-list, 16 kb JSON body limit, rate limits (auth 20/15 min/IP, message writes 120/min/user, API 600/15 min, Socket.IO connects 60/min/IP), centralized errors `{error, code, requestId?}`.
- **Storage**: canonical conversation per unordered pair (`pairKey` unique partial index). Messages live in the indexed `messages` collection (see `ARCHITECTURE.md`); sender identity always comes from the session; participant authorization is checked on every path. Cursors are opaque base64url of `(createdAt, _id)` for stable pagination even with timestamp ties.
- **Realtime store sync**: messages are stored per conversation in Zustand, deduplicated by `_id` and `(senderId, clientMessageId)`, sorted by `(createdAt, _id)`, and merged atomically with HTTP pages. Stale responses are discarded via generation/cursor guards and AbortControllers. Active-thread incoming messages mark read. Failed sends keep the draft and retry with the same `clientMessageId`, so retries cannot duplicate.
- **Privacy**: `toPublicUser` stays exactly `{_id, fullname, email}`; `GET /api/user/profile` and conversation peers expose `showLastSeen`/`lastSeenAt`. If a user disables last-seen visibility, peers receive `lastSeenAt: null` in presence events and lists, while the user still sees their own timestamp.
- **Legacy migration**: old conversation documents with unbounded `messages` arrays are preserved by an explicit dry-run/apply script (`npm run migrate:conversations`, see below and `DEPLOYMENT.md`).

### Message storage and migration

```bash
cd Backend
# Dry run (default; no writes). Requires an explicit URI; never run against production without a backup.
MONGODB_URI="mongodb://127.0.0.1:27017/chatapp" npm run migrate:conversations

# After reviewing stats + taking a backup:
MONGODB_URI="mongodb://127.0.0.1:27017/chatapp" npm run migrate:conversations -- --apply --batch-size 100
```

- Canonicalizes/merges legacy pair conversations, links legacy message references and orphan messages, dedupes duplicate references, keeps the newest `lastMessageAt`, removes legacy arrays only after linking, and backfills `clientMessageId`/`readAt` to `null` where missing.
- Progress is saved in `migration_checkpoints` (`lastConversationId`, `lastMessageId`), so interrupted runs resume and reruns are idempotent.
- `--apply` runs verification (missing pair keys, duplicate pair groups, unlinked/orphaned messages, leftover arrays) and exits non-zero on failure.
- **Rollback**: restore the pre-migration `mongodump` backup. The new app still reads legacy documents before they are migrated, but the old app does not understand migrated message records, so rollback requires the backup.

**No migration has been run against real data in this work.**

## Production deployment

- **Docker/Compose**: `Backend/Dockerfile` (production deps only, non-root, `tini`, `/healthz` healthcheck), `Frontend/Dockerfile` (Vite build → Nginx with `/api` + `/socket.io` WebSocket proxy and `/nginx-health`), `docker-compose.yml` (isolated `chatapp-staging`: Mongo + backend + frontend on private network, only port 8080 published), `docker-compose.dev.yml` (isolated loopback dev Mongo on 27018).
- **Render single service**: [`render.yaml`](render.yaml) builds the frontend and runs one Node service that serves the SPA, API, and Socket.IO same-origin with `SERVE_FRONTEND=true`, `TRUST_PROXY=true`, and a managed MongoDB URI from the dashboard. `CLIENT_ORIGIN` defaults to Render's `RENDER_EXTERNAL_URL`; set it for a custom domain. Keep one instance (in-memory presence/rate limits/session reaper); the blueprint's free plan is evaluation-only.
- **Staging start**:

```bash
cp deploy/env/staging.env.example deploy/env/staging.env
# edit deploy/env/staging.env and replace every placeholder
docker compose --env-file deploy/env/staging.env up -d --build
curl -i http://localhost:8080/healthz
curl -i http://localhost:8080/readyz
```

- **Production**: `NODE_ENV=production` requires HTTPS (Secure cookies); use `deploy/env/production.env.example` placeholders via a secret manager, `deploy/nginx/tls.conf.example` for TLS, `CLIENT_ORIGIN=https://<host>`, `TRUST_PROXY=true` only behind a trusted proxy. Backend start: `cd Backend && NODE_ENV=production node index.js` (`npm start`); frontend: `cd Frontend && npm ci && npm run build` and serve `dist/` with Nginx proxying `/api/*` and `/socket.io/*` (WebSocket upgrade).
- **Health/shutdown/logging**: `/healthz` liveness, `/readyz` readiness (503 when MongoDB unavailable), startup validates config and awaits MongoDB before listening, `SIGINT`/`SIGTERM` graceful shutdown (10 s force timeout), JSON logs with request IDs and redacted sensitive fields.
- **Backup/restore/rollback**: see [`DEPLOYMENT.md`](DEPLOYMENT.md). Take a `mongodump` backup before migrations/deployments, test restores in a scratch database, keep previous artifacts tagged, restore the backup for incompatible schema rollback.
- **Isolated load test**: `cd Backend && npm run load:test` against an isolated loopback `test/e2e-server.js` (see `DEPLOYMENT.md`). Refuses non-loopback targets unless explicitly overridden; never run against shared/production systems.
- **Docker/TLS/real-MongoDB**: the Docker images and isolated Compose stacks were built and smoke-tested locally on 2026-12-19 (Nginx routing/WebSocket/health, auth + messaging, restart, secret scan, isolated dev Mongo), and Render single-service mode was validated locally against the real frontend build. No cloud deploy, real production MongoDB/Atlas connection, or HTTPS/TLS termination was exercised. Complete the staging smoke tests in `DEPLOYMENT.md` and `PRODUCTION_READINESS.md` before production.

### Scaling limits

Presence state, the Socket.IO connection rate limiter, and session reaper tracking are **in-memory** and assume a **single backend instance**. Horizontal scaling requires a shared Socket.IO adapter and shared presence/session-revocation mechanism (e.g. Redis) before running multiple instances; do not run multiple instances behind a plain load balancer without that.

## Tests and CI

```bash
# Backend: node:test + supertest + socket.io-client + mongodb-memory-server
cd Backend && npm test

# Frontend: Vitest unit tests, ESLint, production build
cd Frontend && npm run lint && npm test && npm run build

# Browser E2E (local: uses installed Chrome channel; isolated in-memory Mongo, never .env)
cd Frontend && npm run test:e2e
# E2E_BROWSER_CHANNEL=msedge npm run test:e2e
```

Current local results (see `PRODUCTION_READINESS.md` for details and caveats):

- Backend: **56 tests, 56 pass** after a clean `npm ci` — includes auth/session/CSRF/origin/rate limits, message idempotency/pagination/authorization, delivery/read receipts, presence, Socket.IO, database failure, configuration, and single-service SPA serving/startup.
- Frontend unit: **9 files, 41 tests pass** — store feature actions, message-search and typing hooks, date/user utilities, plus existing suites. Lint clean; production build passes.
- Playwright E2E: **3/3 pass** — `e2e/chat.spec.js` baseline three-user flow, and `e2e/features.spec.js` (desktop typing/receipts/replies/edit/delete/search/theme/profile/authorization; mobile layout/back navigation/reconnect/outsider authorization). The E2E backend is `Backend/test/e2e-server.js` (`NODE_ENV=test`, ephemeral in-memory MongoDB, throwaway JWT) with Vite dev server on `127.0.0.1`.
- Performance: optimized sustained 50-user messaging **175.0 msg/s, P95 310.96 ms**, 3 DB operations/message (baseline 61.7 msg/s, P95 923.73 ms, 7 operations). Sequential P95 ≤31 ms through 50 users; 500-request burst P95 improved 8.32 s → 2.88 s but is still single-process queueing-bound. Full method and limitations: [`PERFORMANCE_REPORT.md`](PERFORMANCE_REPORT.md).
- Docker/Render-style checks: images build; staging stack healthy through Nginx with WebSocket + auth/messaging; restart and image secret scan pass; dev Mongo healthy on 27018; Express single-service production mode and a real-browser SPA/chat smoke run pass locally. No cloud deployment was performed.

CI (`.github/workflows/ci.yml`) runs on pushes and pull requests with clean `npm ci` installs: backend tests, frontend lint/unit tests/build, and a Playwright E2E job (installs Chromium with deps, runs `npm run test:e2e` with `CI=true`, uploads `Frontend/test-results` on failure). No secrets are required. **The CI workflow has not been executed on GitHub in this work.**

## Operator security actions required after credential exposure

The original checkout contained a local `Backend/.env`. It was git-ignored and never read, copied, or used during this work. Treat any credentials that were ever committed, shared, or exposed as compromised. **No credentials have been rotated here.**

1. **MongoDB credentials**: revoke the exposed database user's password (or delete the user) in the MongoDB provider, create a new least-privilege user restricted to the application database, update the deployment secret store, and allow network access only from the backend's egress addresses. Never reuse the old credentials.
2. **JWT signing secret**: generate a new random `JWT_TOKEN` (≥ 32 bytes, e.g. `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`), replace it in the deployment secret store, and restart the backend. All previously issued JWTs become invalid.
3. **Invalidate sessions**: sessions are stored server-side and verified against the `sessions` collection. To force every existing session out immediately, revoke/delete the `sessions` collection for the deployment (or change `JWT_TOKEN` and clear sessions), or rotate the cookie name if a hard cutover is needed; old cookies/JWTs then fail verification.
4. **Review access logs**: inspect MongoDB access/audit logs, reverse-proxy/API logs, and provider audit trails around the exposure window for unexpected connections or writes.
5. **Assess Git history cleanup**: if real `.env` values were ever committed to the repository history, treat them as permanently exposed. Plan history rewriting separately with the team (e.g. `git filter-repo` or BFG on a coordinated clone), force-with-lease only after coordinating all clones, and still rotate the credentials. History has **not** been rewritten, and nothing has been pushed or deployed from this checkout.

**Production readiness is not declared.** Remaining gates: credential rotation, staging deployment and smoke tests against real HTTPS/proxy/MongoDB/Docker, a reviewed migration dry-run/backup/apply on a copy, CI execution on GitHub, and monitoring/backup verification. See [`PRODUCTION_READINESS.md`](PRODUCTION_READINESS.md).
