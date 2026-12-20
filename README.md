<div align="center">

# Real-Time Chat Application

A full-stack real-time messaging platform built with React, Node.js, MongoDB, and Socket.IO, featuring secure session authentication, live messaging, read receipts, and multi-device synchronization.

<p>
  <a href="https://chatapp-jcik.onrender.com"><strong>Live Demo</strong></a> ·
  <a href="https://github.com/user-attachments/assets/585fc9ce-0be1-4f07-b4ad-0b9e7fe8e20d"><strong>Watch Demo</strong></a> ·
  <a href="#documentation"><strong>Documentation</strong></a> ·
  <a href="https://github.com/rajsinghal830/Chat-App/issues"><strong>Report an Issue</strong></a>
</p>

<p>
  <a href="https://github.com/rajsinghal830/Chat-App/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/rajsinghal830/Chat-App/actions/workflows/ci.yml/badge.svg?branch=main" /></a>
  <img alt="React 19" src="https://img.shields.io/badge/React-19.1-61DAFB?logo=react&logoColor=white" />
  <img alt="Node.js" src="https://img.shields.io/badge/Node.js-%E2%89%A520.19-339933?logo=node.js&logoColor=white" />
  <img alt="MongoDB" src="https://img.shields.io/badge/MongoDB-Atlas%20%2F%20Mongoose%208-47A248?logo=mongodb&logoColor=white" />
  <img alt="Socket.IO" src="https://img.shields.io/badge/Socket.IO-4.8-010101?logo=socket.io&logoColor=white" />
  <img alt="Docker" src="https://img.shields.io/badge/Docker-Compose%20%26%20Nginx-2496ED?logo=docker&logoColor=white" />
  <img alt="Playwright" src="https://img.shields.io/badge/Playwright-E2E-2EAD33?logo=playwright&logoColor=white" />
  <img alt="Render" src="https://img.shields.io/badge/Deployed%20on-Render-46E3B7?logo=render&logoColor=black" />
  <img alt="Automated Tests" src="https://img.shields.io/badge/Tests-103%20passing-16A34A" />
</p>

<br />

<img src="docs/assets/screenshots/hero-chat-desktop.png" alt="Real-Time Chat Application desktop interface showing populated conversation sidebar, online status, unread badge, quoted reply, edited message, and read receipts in dark mode" width="100%" />

</div>

---

## Project Demo

<div align="center">

<a href="https://github.com/user-attachments/assets/585fc9ce-0be1-4f07-b4ad-0b9e7fe8e20d">
  <img src="docs/assets/demo/demo-thumbnail.png" alt="Watch the full 1080p Real-Time Chat Application demo video (74 seconds)" width="88%" />
</a>

<p><sub>Click the thumbnail above to <a href="https://github.com/user-attachments/assets/585fc9ce-0be1-4f07-b4ad-0b9e7fe8e20d"><strong>watch the full 1080p demo walkthrough (1:14)</strong></a>.</sub></p>

<br />

<img src="docs/assets/demo/chatapp-preview.gif" alt="Animated preview showing live side-by-side real-time messaging between two authenticated users with typing indicators and read receipts" width="88%" />

<p><sub>Side-by-side real-time messaging preview captured from two isolated authenticated browser sessions.</sub></p>

</div>

| Demo Resource | Description |
| --- | --- |
| [Live Application](https://chatapp-jcik.onrender.com) | Deployed on Render free tier with an isolated `chatapp_demo` Atlas database |
| [Full Demo Video (1080p MP4, 1:14)](https://github.com/user-attachments/assets/585fc9ce-0be1-4f07-b4ad-0b9e7fe8e20d) | Side-by-side live messaging, typing indicators, receipts, replies, edits, search, themes, and mobile layout |
| [Demo Script & Talking Points](docs/assets/demo/demo-script.md) | Storyboard and interview walkthrough script |

> **Free-tier notice:** The live Render deployment sleeps after inactivity and may take **~30–60 seconds** to wake up on the first request. Active WebSocket connections drop during spin-down and reconnect automatically once the instance wakes.

---

## Key Features

### Real-Time Communication
- Instant 1:1 messaging persisted to MongoDB before broadcast
- Live typing indicators (trailing-throttled, authorized peers only, cleared on disconnect)
- Online/offline presence and privacy-aware last-seen timestamps across multiple tabs
- Sent, Delivered, and Read receipts updated live and backfilled on reconnect
- Per-conversation unread message counts
- Automatic reconnection with WebSocket-first transport and HTTP polling fallback

### Messaging Experience
- Quoted message replies using denormalized send-time snapshots
- Owner-only message editing with `· edited` indicators
- Delete for me (per-user hide) and sender-only delete for everyone (tombstone)
- Debounced, paginated in-conversation message content search
- Cursor-based pagination sorted consistently by `(createdAt, _id)`
- Duplicate prevention with `clientMessageId` idempotency keys
- Failed-message retry preserving the draft and idempotency key

### Authentication and Security
- Opaque server-side sessions in MongoDB (TTL-indexed) with `HttpOnly`, `SameSite=Strict`, `Secure` cookies in production
- Zero authentication material stored in `localStorage` or `sessionStorage`
- CSRF double-submit cookie verification (timing-safe) and Origin/Referer guards
- Authenticated Socket.IO handshakes verified from the session cookie (no client-supplied user IDs)
- Periodic session reaper disconnecting revoked or expired sockets
- Rate limiting on authentication, message writes, API traffic, and Socket.IO connects
- Strict input validation, bcrypt password hashing, Helmet security headers, and participant-scoped authorization on every message route
- Redacted structured JSON logging with `X-Request-Id` tracing

### User Interface
- Responsive desktop, tablet, and mobile layouts with single-pane mobile navigation
- Persistent dark and light themes
- Profile management (update full name, last-seen privacy toggle, password change revoking other sessions)
- Loading skeletons, empty/error states, date separators, and offline/reconnecting banners

---

## Screenshot Gallery

### Messaging & Real-Time Features

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/screenshots/message-features.png" alt="Message reply quote, edited indicator, read receipt, and hovered message actions" />
      <br /><sub><strong>Message Actions & Receipts</strong> — Quoted reply, edited marker, read status, and inline Reply / Edit / Delete controls</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/screenshots/typing-indicator.png" alt="Live typing indicator displayed in header and thread while peer is typing" />
      <br /><sub><strong>Live Typing Indicator</strong> — Real-time indicator in both chat header and conversation log</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/screenshots/message-search.png" alt="In-conversation message search matching the keyword deployment" />
      <br /><sub><strong>Message Search</strong> — Debounced, participant-scoped search across conversation history</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/screenshots/additional-feature.png" alt="Deleted message tombstone, active reply composer bar, and last seen status" />
      <br /><sub><strong>Deletion, Reply Bar & Presence</strong> — Delete-for-everyone tombstone, active reply composer, and last-seen metadata</sub>
    </td>
  </tr>
</table>

### Light & Dark Themes

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/screenshots/hero-chat-desktop.png" alt="Desktop chat view in dark mode" />
      <br /><sub><strong>Dark Theme</strong> — Default high-contrast workspace</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/screenshots/chat-light-mode.png" alt="Desktop chat view in light mode" />
      <br /><sub><strong>Light Theme</strong> — Persisted across browser reloads</sub>
    </td>
  </tr>
</table>

### Authentication

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/screenshots/login.png" alt="Clean login screen without credentials" />
      <br /><sub><strong>Login</strong> — Session cookie authentication</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/screenshots/signup.png" alt="Clean signup screen with empty registration fields" />
      <br /><sub><strong>Signup</strong> — Account registration with validation</sub>
    </td>
  </tr>
</table>

### Mobile & Tablet Experience

<table>
  <tr>
    <td width="33%" align="center">
      <img src="docs/assets/screenshots/mobile-chat.png" alt="Mobile active conversation at 390x844 viewport" width="240" />
      <br /><sub><strong>Mobile Chat (390×844)</strong></sub>
    </td>
    <td width="33%" align="center">
      <img src="docs/assets/screenshots/mobile-conversations.png" alt="Mobile conversation list at 390x844 viewport" width="240" />
      <br /><sub><strong>Mobile List (390×844)</strong></sub>
    </td>
    <td width="33%" align="center">
      <img src="docs/assets/screenshots/responsive-tablet.png" alt="Tablet responsive layout at 820x1180 viewport" width="240" />
      <br /><sub><strong>Tablet (820×1180)</strong></sub>
    </td>
  </tr>
</table>

<details>
<summary><strong>More Screenshots — Profile Settings</strong></summary>
<br />
<p align="center">
  <img src="docs/assets/screenshots/profile-settings.png" alt="Profile settings dialog showing full name, email, last-seen privacy toggle, and password change form" width="85%" />
  <br /><sub><strong>Profile Settings</strong> — Update display name, toggle last-seen privacy, or change password (revokes other active sessions)</sub>
</p>
</details>

---

## Technology Stack

| Category | Technologies |
| --- | --- |
| Frontend | React 19, Vite 6, JavaScript (ES Modules), Tailwind CSS 4, DaisyUI 5, React Router 7, React Hook Form, Axios |
| Backend | Node.js (≥ 20.19, CI on Node 22), Express 5, Helmet, express-rate-limit, CORS, cookie-parser |
| Database | MongoDB Atlas (production/demo), Mongoose 8, MongoDB 7 (Docker dev/staging) |
| Real-Time Communication | Socket.IO 4.8 (WebSocket-first with `tryAllTransports` HTTP polling fallback) |
| State Management | Zustand 5 + React Context (`AuthContext`, `SocketContext`) |
| Authentication | Server-side opaque sessions (`sessions` collection), `jsonwebtoken` HS256, bcryptjs, `HttpOnly` cookies, CSRF double-submit |
| Testing | Node `node:test`, Supertest, `mongodb-memory-server`, Vitest, React Testing Library, Playwright E2E, ESLint |
| DevOps | Multi-stage Dockerfiles, Nginx reverse proxy (WebSocket upgrade + TLS template), Docker Compose, GitHub Actions CI |
| Deployment | Render single-service Blueprint (`render.yaml`, Express serves SPA + REST API + Socket.IO same-origin) |

---

## System Architecture

The application runs as a **single Node.js service** on Render (Express serves the built React SPA, REST API, and Socket.IO from the same origin), backed by MongoDB Atlas. An alternative multi-container Docker Compose + Nginx topology is also included.

```mermaid
flowchart LR
    Client["Browser / React 19 SPA"]
    Edge["Render HTTPS Edge / TLS"]

    subgraph Service["Single Node.js Web Service (Render)"]
        Express["Express 5 Server\n(SPA Static + REST API)"]
        Auth["Auth & Security Middleware\n(Session Cookie, CSRF, Origin, Rate Limit)"]
        SocketIO["Socket.IO Server\n(WebSocket + Polling Fallback)"]
    end

    subgraph DB["MongoDB Atlas (TLS)"]
        Users["Users, Conversations & Messages"]
        Sessions["Session Storage\n(TTL-indexed)"]
    end

    Client -->|"HTTPS REST API (/api/*)"| Edge
    Client <-->|"Secure WebSocket (wss:// /socket.io)"| Edge
    Edge --> Express
    Edge <--> SocketIO
    Express --> Auth
    SocketIO --> Auth
    Auth --> Sessions
    Express --> Users
    SocketIO --> Users
```

> Detailed component, authentication, message-send sequence, and security-model diagrams are documented in [`ARCHITECTURE.md`](ARCHITECTURE.md).

---

## Database Design

Simplified entity-relationship diagram verified against `Backend/models/*.model.js`:

```mermaid
erDiagram
    USERS {
        ObjectId _id PK
        string fullname
        string email UK
        string password
        date lastSeenAt
        boolean showLastSeen
        date createdAt
        date updatedAt
    }

    SESSIONS {
        string _id PK "UUID"
        ObjectId user FK
        date expiresAt "TTL index"
        date revokedAt
        string userAgent
        date createdAt
    }

    CONVERSATIONS {
        ObjectId _id PK
        ObjectId[] members FK "Exactly 2 users"
        string pairKey UK "Sorted pair unique index"
        date lastMessageAt
        date createdAt
        date updatedAt
    }

    MESSAGES {
        ObjectId _id PK
        ObjectId conversationId FK
        ObjectId senderId FK
        ObjectId receiverId FK
        string message
        string clientMessageId "Unique per sender"
        date deliveredAt
        date readAt
        date editedAt
        date deletedForEveryoneAt
        ObjectId[] deletedFor
        object replyTo "Denormalized snapshot"
        date createdAt
    }

    USERS ||--o{ SESSIONS : "authenticates"
    USERS ||--o{ CONVERSATIONS : "participates in"
    CONVERSATIONS ||--o{ MESSAGES : "contains"
    USERS ||--o{ MESSAGES : "sends / receives"
```

---

## Performance Benchmarks

> **Important:** The numbers below are **controlled local benchmarks** (Windows x64, Intel Core i5-1340P, Node v22.17.0, disposable loopback `mongodb-memory-server`, `RATE_LIMIT_DISABLED=true`, **50 simulated concurrent users**, 10 messages/user). They measure backend efficiency improvements and **do not represent live Render free-tier cross-region latency**. See [`PERFORMANCE_REPORT.md`](PERFORMANCE_REPORT.md) for full methodology, burst behavior, and limitations.

### Sustained 50-User Workload Comparison (500 messages)

| Metric | Before | After | Improvement |
| --- | ---: | ---: | --- |
| Throughput | 61.7 msg/s | **175.0 msg/s** | **2.84× higher** |
| P95 Latency | 923.73 ms | **310.96 ms** | **−66.3%** |
| DB Operations / Message | 7 | **3** | **−57.1%** |
| Workload CPU Time | 8,235 ms | **3,313 ms** | **−59.8%** |
| Process RSS Memory | 185 MB | **161 MB** | **−13.0%** |

### Key Engineering Optimizations
- **Single-round-trip session authentication:** Replaced separate session and user lookups with one native MongoDB aggregation (`$match` + `$lookup` + `$project`) and reused `KeyObject` instances for JWT sign/verify.
- **Bounded conversation-ID cache:** Added a 5,000-entry insertion-order cache keyed by canonical sorted participant pair, skipping repeated conversation lookups while keeping authorization, validation, and idempotency intact.
- **Parallel cold-path reads & native writes:** Executed idempotency lookup, conversation lookup, and reply snapshot resolution in parallel; persisted sends via native `insertOne`/`updateOne`.
- **Leaner Socket.IO handshake:** Reused the already-loaded authorized peer list during presence initialization (6 → 4 DB commands/socket; 50-user handshake P95: 919.35 → 476.91 ms).

---

## Testing and Quality

| Suite | Tooling | Count | Coverage Focus |
| --- | --- | ---: | --- |
| Backend | `node:test`, Supertest, `mongodb-memory-server` | **57** | Auth, sessions, CSRF, origin guard, rate limits, idempotency, pagination, authorization, receipts, presence, Socket.IO polling fallback, DB failures, SPA serving |
| Frontend | Vitest, React Testing Library | **42** | Store sync & feature actions, `SocketContext` transport config, search/typing hooks, API client, utilities |
| End-to-End | Playwright (headless Chromium/Chrome) | **4** | 3-user isolation, unread badges, reconnect/refresh dedupe, multi-tab presence, typing, receipts, reply/edit/delete, search, theme, profile, mobile layout, responsive overflow (`320–430 px` & tablet), light-mode WCAG contrast, and keyboard accessibility (`Escape` dialog close) |
| **Total Automated** | | **103** | **All passing locally and in GitHub Actions CI** |

Plus **12 live functional checks** verified against the deployed HTTPS Render app (`https://chatapp-jcik.onrender.com`) using disposable demo accounts (zero page errors, zero mixed-content/CORS errors).

```bash
# Backend tests (isolated in-memory MongoDB; never reads .env)
cd Backend && npm test

# Frontend lint, unit tests, and production build
cd Frontend && npm run lint && npm test && npm run build

# Playwright E2E (isolated in-memory backend + Vite dev server)
cd Frontend && npm run test:e2e
```

CI workflow: [`.github/workflows/ci.yml`](.github/workflows/ci.yml) runs backend tests, frontend lint/tests/build, and Playwright E2E on every push and pull request.

---

## Getting Started

### Prerequisites
- Node.js **≥ 20.19.0** (CI uses Node 22)
- npm **≥ 10**
- MongoDB (local instance, Docker via `docker-compose.dev.yml`, or MongoDB Atlas)

### Local Setup

```bash
# 1. Clone the repository
git clone https://github.com/rajsinghal830/Chat-App.git
cd Chat-App

# 2. Install & configure Backend
cd Backend
npm ci
cp .env.example .env    # PowerShell: Copy-Item .env.example .env

# Generate a cryptographically secure JWT_TOKEN (≥ 32 chars)
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

Update `Backend/.env` with your local placeholders (never commit real `.env` files):

```dotenv
NODE_ENV=development
PORT=5002
MONGODB_URI=YOUR_MONGODB_CONNECTION_URI
JWT_TOKEN=YOUR_GENERATED_SECRET_AT_LEAST_32_CHARS
CLIENT_ORIGIN=http://localhost:3001
SESSION_TTL_DAYS=7
TRUST_PROXY=false
```

```bash
# 3. Start Backend (Terminal 1)
npm run dev              # Development (nodemon); production uses: npm start

# 4. Install & start Frontend (Terminal 2)
cd ../Frontend
npm ci
npm run dev              # http://localhost:3001 (strictPort, proxies /api and /socket.io)
```

Production frontend build:

```bash
cd Frontend && npm run build
```

---

## Project Structure

```text
Chat-App/
├── .github/workflows/     # GitHub Actions CI (backend, frontend, Playwright E2E)
├── Backend/
│   ├── config/            # Env validation, DB connection, redacted JSON logger
│   ├── controller/        # Auth, profile, conversation, and message handlers
│   ├── lib/               # Session auth, cookies, cursors, validation, SPA mount
│   ├── middleware/        # Security headers, CSRF/origin guard, rate limits, errors
│   ├── models/            # User, Session, Conversation, Message schemas
│   ├── routes/            # REST API routers (/api/user, /api/message)
│   ├── scripts/           # Conversation migration, load test, perf benchmark
│   ├── SocketIO/          # Real-time server, presence, typing, session reaper
│   └── test/              # 57 automated integration and unit tests
├── Frontend/
│   ├── e2e/               # Playwright browser tests (desktop & mobile)
│   ├── nginx/             # Reverse proxy config for Docker Compose mode
│   └── src/               # React components, contexts, Zustand store, API client
├── deploy/                # Placeholder env templates & Nginx TLS example
├── docs/assets/           # Authentic screenshots, preview GIF, thumbnail, script
├── docker-compose.yml     # Isolated staging stack (Mongo + Backend + Nginx)
├── docker-compose.dev.yml # Isolated loopback MongoDB for local development
└── render.yaml            # Render single-service production blueprint
```

---

## API Documentation

Selected endpoints below — see [`API_DOCUMENTATION.md`](API_DOCUMENTATION.md) for complete request/response schemas, error codes, and Socket.IO event contracts.

| Method & Path | Auth | Purpose |
| --- | --- | --- |
| `GET /healthz` | None | Liveness probe (`200 {"status":"ok"}`) |
| `GET /readyz` | None | Readiness probe — pings MongoDB (`200` or `503`) |
| `POST /api/user/signup` | CSRF | Register account and issue session cookie |
| `POST /api/user/login` | CSRF | Authenticate and issue session cookie |
| `POST /api/user/logout` | Cookie + CSRF | Revoke session, clear cookies, disconnect sockets |
| `GET /api/user/me` | Cookie | Restore authenticated session identity |
| `PATCH /api/user/profile` | Cookie + CSRF | Update display name and last-seen privacy |
| `GET /api/user/allusers` | Cookie | Search users with cursor pagination |
| `POST /api/message/send/:recipientId` | Cookie + CSRF | Send message (idempotent via `clientMessageId`) |
| `GET /api/message/get/:peerId` | Cookie | Cursor-paginated history + read receipt updates |
| `GET /api/message/conversations` | Cookie | Activity-sorted list with previews & unread counts |
| `GET /api/message/search` | Cookie | Participant-scoped message search |
| `PATCH /api/message/:id` | Cookie + CSRF | Edit own message |
| `DELETE /api/message/:id?scope=me\|everyone` | Cookie + CSRF | Hide for self or tombstone for everyone |

---

## Deployment

- **Render Single-Service ([`render.yaml`](render.yaml)):** Builds `Frontend/dist` and runs `npm start --prefix Backend` with `SERVE_FRONTEND=true`, `TRUST_PROXY=true`, `NODE_ENV=production`, dynamic `PORT`, auto-generated `JWT_TOKEN`, and `/readyz` health checks. `MONGODB_URI` is injected via the Render dashboard (never committed).
- **Docker Compose & Nginx ([`docker-compose.yml`](docker-compose.yml)):** Multi-stage images run `Backend` as non-root (`node`) with `tini`, and `Frontend` via `nginx:1.27-alpine` proxying `/api` and `/socket.io` with WebSocket upgrades.
- **MongoDB Atlas:** Uses TLS (`mongodb+srv://`), a dedicated least-privilege database user (`readWrite` scoped only to the app database), and IP Access List rules restricted to authorized hosts and Render's outbound CIDRs.

Full operational instructions, backup/restore, migration, and rollback procedures are in [`DEPLOYMENT.md`](DEPLOYMENT.md).

---

## Engineering Challenges

- **Preventing messages from appearing in the wrong thread:** Scoped Zustand message state per conversation ID, discarded stale HTTP responses via generation/cursor guards and `AbortController`, and filtered incoming socket events by active conversation.
- **Handling duplicate sends and reconnects:** Paired client-generated `clientMessageId` keys with a MongoDB partial unique index `(senderId, clientMessageId)`, ensuring retries and offline reconnects never create duplicate records.
- **Accurate multi-tab online presence:** Tracked `Map<userId, Set<socketId>>` server-side so closing one tab keeps the user online until the final socket disconnects; scoped broadcasts strictly to authorized conversation peers.
- **Eliminating ghost long-polling presence (with fallback):** Abruptly closing a tab while Socket.IO is on HTTP long-polling can leave the socket online until `pingTimeout` (up to 45 s). Configured `transports: ["websocket", "polling"]`, `tryAllTransports: true`, and `closeOnBeforeunload: true` — backed by a proxy-blocked WebSocket regression test.
- **Reducing database round trips:** Aggregated session+user lookups into a single query, reused JWT `KeyObject` instances, and introduced a bounded canonical-pair cache, cutting DB operations per message from **7 → 3**.
- **Enforcing single-pair conversation integrity:** Added a sorted `pairKey` partial unique index so simultaneous first messages from both users always converge on one canonical conversation.

---

## Roadmap

- [ ] Redis-backed Socket.IO adapter and shared presence/revocation store for horizontal scaling
- [ ] Group conversations and member management
- [ ] Media and file attachments with signed object-storage URLs
- [ ] Web push notifications for offline users
- [ ] Co-locating Render and MongoDB Atlas regions to reduce cross-region RTT

---

## Documentation

- [`ARCHITECTURE.md`](ARCHITECTURE.md) — System design, auth & message flows, ER diagram, security model
- [`API_DOCUMENTATION.md`](API_DOCUMENTATION.md) — Complete REST & Socket.IO specification
- [`DEPLOYMENT.md`](DEPLOYMENT.md) — Docker, Nginx, Render, backups, migrations, and rollback
- [`PERFORMANCE_REPORT.md`](PERFORMANCE_REPORT.md) — Reproducible benchmark methodology and raw results
- [`PRODUCTION_READINESS.md`](PRODUCTION_READINESS.md) — Verification evidence, limitations, and checklists
- [`docs/assets/demo/demo-script.md`](docs/assets/demo/demo-script.md) — Walkthrough script and interview talking points

---

## Author

**Raj Singhal**  
GitHub: [@rajsinghal830](https://github.com/rajsinghal830)

---

## License

No license file is currently configured in this repository. All rights reserved by the author until a license is explicitly added.
