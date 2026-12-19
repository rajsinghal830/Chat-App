# Architecture

This document describes how the ChatApp frontend, backend, Socket.IO layer, and MongoDB fit together, including the data model, authentication flow, realtime message flow, and known single-instance limits.

## System overview

```mermaid
flowchart LR
  subgraph Browser["Browser (same-origin)"]
    UI["React 19 + Tailwind/DaisyUI UI"]
    Store["Zustand conversation store"]
    APIClient["axios client (/api, CSRF)"]
    SocketClient["socket.io-client"]
    UI --> Store
    UI --> APIClient
    UI --> SocketClient
  end

  subgraph Edge["Nginx / Vite dev proxy"]
    Static["Static SPA build"]
    ProxyAPI["/api reverse proxy"]
    ProxyWS["/socket.io WebSocket upgrade"]
  end

  subgraph Backend["Node.js 22 backend (single instance)"]
    Express["Express 5 app"]
    Security["Helmet, CORS allow-list, CSRF, origin guard, rate limits"]
    Routes["/api/user + /api/message routers"]
    Controllers["Controllers"]
    SocketIO["Socket.IO server (cookie auth, rooms, presence, typing)"]
    Logger["Structured JSON logger + request IDs"]
    Express --> Security --> Routes --> Controllers
    SocketIO --> Controllers
  end

  Mongo["MongoDB (users, sessions, conversations, messages, migration_checkpoints)"]

  Static --> UI
  APIClient --> ProxyAPI --> Express
  SocketClient --> ProxyWS --> SocketIO
  Controllers --> Mongo
  SocketIO --> Mongo
  Controllers -. "emit via lib/realtime.js" .-> SocketIO
  Express --> Logger
  SocketIO --> Logger
```

### Frontend (`Frontend/`)

- **React 19 + Vite 6 + Tailwind CSS 4 + DaisyUI 5** with a dark-first UI and a persisted light/dark toggle (`src/utils/theme.js` applies `.theme-light` and `data-theme` on `<html>`).
- **Zustand store** (`src/statemanage/useConversation.js`): messages keyed by peer, pagination cursors/hasMore, drafts, pending/failed sends, unread counts, conversation metadata (`conversationMeta`), typing (`typingByUser`), last-seen (`lastSeenByUser`), reply targets (`replyTo`), and connection status. Messages are deduplicated by `_id` and `(senderId, clientMessageId)` and sorted by `(createdAt, _id)`.
- **Realtime subscription** (`src/context/useRealtimeEvents.js`): subscribed once at `App` level per authenticated socket so events arrive even with no conversation open. Handles `newMessage`, `messageUpdated`, `messageDeleted`, `messagesRead`, `messagesDelivered`, `typingUpdate`, `connect` (reconcile unread + active thread). Active-thread incoming messages call `markConversationRead`.
- **Hooks**:
  - `useGetAllUsers` – cursor-paginated user search.
  - `useGetMessage` – paginated message history, scroll-safe prepend, retry/failed states.
  - `useSendMessage` – optimistic pending message, `clientMessageId` reused on retry, optional `replyToId`.
  - `useConversationList` – `GET /api/message/conversations`, refreshed on socket reconnect.
  - `useMessageSearch` – debounced (300 ms), abortable, cursor-paginated `GET /api/message/search`.
  - `useTyping` – throttled typing emit with auto-stop and unmount cleanup.
- **Components**: `Left` (sidebar with recent conversations, people search, theme toggle, profile settings, connection banner), `Right` (chat header with last-seen/typing status and message search toggle, message log, composer), `Message` (bubbles, reply snapshots, edited label, delivery/read ticks, edit mode, reply/delete actions), `ConversationList`, `MessageSearch`, `ProfileDialog`.
- **No auth material in Web Storage.** Session lives only in the HttpOnly cookie; `localStorage` is used solely for the theme preference.

### Backend (`Backend/`)

- **Express 5** app created in `app.js`: request ID + structured request logging, Helmet, CORS allow-list (`CLIENT_ORIGIN`), JSON body limit, `originGuard`, double-submit CSRF protection, API rate limiter, `/healthz`, `/readyz`, routers, 404 + centralized error handler.
- **Config** (`config/env.js`): validated at startup, rejects placeholder/malformed values without echoing them. `index.js` loads `.env` only when `NODE_ENV !== "test"`, connects MongoDB before listening, closes Socket.IO/HTTP/DB gracefully on `SIGINT`/`SIGTERM` (10 s force timeout), logs structured redacted JSON.
- **Auth** (`lib/session.js`, `controller/user.controller.js`): bcrypt password hashing (cost 10), opaque server-side session document + short-lived session-bound JWT, single HttpOnly `SameSite=Strict` cookie (`Secure` in production). Logout revokes the session and disconnects its sockets. Password change revokes all *other* sessions and disconnects their sockets; current session stays valid.
- **Message controller** (`controller/message.controller.js`): idempotent send, cursor-paginated history, mark read, edit, delete (me/everyone), search, conversations list, unread counts. Every path checks participant ownership; sender identity always comes from the session.
- **Realtime** (`SocketIO/server.js`): handshake authenticates the session cookie and origin; sockets join `user:<id>` and `session:<id>` rooms; periodic reaper disconnects expired/revoked sessions (`sessionRevoked`). In-memory `onlineSockets: Map<userId, Set<socketId>>` tracks presence across tabs. `lib/realtime.js` exposes `getIo/setIo/emitToUser` for controllers.

## Authentication and session flow

```mermaid
sequenceDiagram
  participant B as Browser
  participant A as Express API
  participant S as MongoDB sessions
  participant W as Socket.IO

  B->>A: GET /api/user/csrf
  A-->>B: Set csrf_token cookie + token JSON
  B->>A: POST /api/user/signup (+ x-csrf-token)
  A->>S: create session {_id, user, expiresAt}
  A-->>B: 201 user {_id, fullname, email} + Set chatapp_session (HttpOnly, SameSite=Strict)
  B->>A: POST /api/message/send/:id (cookie + x-csrf-token)
  A->>A: verify origin + CSRF + session/JWT + participant
  A-->>B: 201 message (persisted before emit)
  B->>W: Socket.IO handshake (cookie, origin)
  W->>S: verifySessionToken
  W-->>B: connected; onlineUsers, presenceState
  B->>W: typing {peerId, isTyping}
  W->>A: (via Conversation) isAuthorizedPeer check
  W-->>B: typingUpdate to peer room only
```

- **CSRF**: cookie-authenticated non-GET requests must send `x-csrf-token` equal to the readable `csrf_token` cookie (timing-safe compare). Origin/Referer must be in the allow-list.
- **Rate limits**: auth 20 requests / 15 min / IP; message sends/edits/deletes 120 / min / user; API 600 / 15 min; Socket.IO connections 60 / min / IP. Disabled only in `NODE_ENV=test`.
- **Error envelope**: `{ error, code, requestId? }`; common codes include `VALIDATION_ERROR`, `INVALID_EMAIL`, `INVALID_PASSWORD`, `PASSWORD_MISMATCH`, `EMAIL_TAKEN`, `UNAUTHORIZED`, `CSRF_INVALID`, `ORIGIN_NOT_ALLOWED`, `FORBIDDEN`, `NOT_FOUND`, `RATE_LIMITED`, `DATABASE_UNAVAILABLE`, `INTERNAL_ERROR`.

## Realtime messaging sequence

```mermaid
sequenceDiagram
  participant A as Alice (sender)
  participant API as Express API
  participant DB as MongoDB
  participant IO as Socket.IO
  participant B as Bob (receiver)

  A->>API: POST /api/message/send/:bobId {message, clientMessageId, replyToId?}
  API->>DB: find existing (senderId, clientMessageId)
  API->>DB: verify recipient, reply snapshot, get/create canonical conversation
  API->>DB: insert Message (deliveredAt set if Bob online)
  API->>DB: $max conversation.lastMessageAt
  API->>IO: emit newMessage to user:<bob> and user:<alice>
  IO-->>B: newMessage
  alt Bob has the thread open
    B->>API: POST /api/message/read/:aliceId
    API->>DB: update deliveredAt/readAt for unread rows
    API->>IO: messagesDelivered + messagesRead to user:<alice>
    IO-->>A: messagesDelivered / messagesRead
  else Bob is offline
    Note over IO: On Bob's next connect, deliverPendingMessages backfills deliveredAt and emits messagesDelivered to each sender room
  end
```

- **Ordering/dedupe**: persisted first; sender tab deduplicates socket echo by `_id`/`clientMessageId`; retries with the same `clientMessageId` either return the existing row (HTTP 200) or win/lose the unique partial index race safely.
- **Delivery states**: Sent = no `deliveredAt`, Delivered = `deliveredAt` set, Read = `readAt` set. When a recipient is already online at send time `deliveredAt` is set immediately; otherwise the reconnect backfill sets it.
- **Delete semantics**: `scope=me` adds the user to `deletedFor` and emits `messageDeleted {messageId, scope:"me", peerId}` only to that user's room; `scope=everyone` is sender-only, clears the text, sets `deletedForEveryoneAt`, leaves a tombstone, and emits `messageDeleted {messageId, scope:"everyone", senderId, receiverId}` to both participants.
- **Replies**: server stores a snapshot `{_id, senderId, message (<=240 chars)}` after validating both participants and that the original is visible/not deleted for the replier.
- **Search**: case-insensitive escaped-regex search, participant-scoped, excludes `deletedFor` and `deletedForEveryoneAt`, descending cursor pagination returned in ascending page order.
- **Typing**: ephemeral, never stored, trailing-throttled to at most one update per 400 ms per socket (latest payload wins, so true→false transitions are never lost), authorized only for existing conversation peers, emitted only to the peer's room, and cleared on disconnect.

## Data model

```mermaid
erDiagram
  USER ||--o{ SESSION : "has"
  USER ||--o{ CONVERSATION : "member of (2 per conversation)"
  CONVERSATION ||--o{ MESSAGE : "contains"
  USER ||--o{ MESSAGE : "sends"
  USER ||--o{ MESSAGE : "receives"
  MESSAGE ||--o| MESSAGE : "replyTo snapshot"

  USER {
    ObjectId _id PK
    string fullname
    string email UK "lowercase, unique"
    string password "bcrypt hash, select:false"
    Date lastSeenAt
    boolean showLastSeen "default true"
    Date createdAt
    Date updatedAt
  }
  SESSION {
    string _id PK "UUID"
    ObjectId user FK
    Date expiresAt "TTL index"
    Date revokedAt
    string userAgent
    Date createdAt
    Date updatedAt
  }
  CONVERSATION {
    ObjectId _id PK
    ObjectId[] members "exactly 2"
    string pairKey UK "sorted ids joined by ':'"
    Date lastMessageAt
    Date createdAt
    Date updatedAt
  }
  MESSAGE {
    ObjectId _id PK
    ObjectId conversationId FK
    ObjectId senderId FK
    ObjectId receiverId FK
    string message "0..4000, empty for tombstone"
    string clientMessageId "unique per sender (partial)"
    Date deliveredAt
    Date readAt
    Date editedAt
    Date deletedForEveryoneAt
    ObjectId[] deletedFor
    object replyTo "{_id, senderId, message<=240}"
    Date createdAt
    Date updatedAt
  }
```

### Indexes

- `users`: unique `email`.
- `sessions`: TTL on `expiresAt`; `(user, revokedAt, expiresAt)`.
- `conversations`: unique partial `pairKey` (string only, legacy-safe); `(members, lastMessageAt:-1)`.
- `messages`: `(conversationId, createdAt:-1, _id:-1)`, `(conversationId, deletedForEveryoneAt, createdAt:-1)`, `(senderId, receiverId, createdAt:-1, _id:-1)`, `(receiverId, senderId, createdAt:-1, _id:-1)`, `(receiverId, readAt, senderId)`, `(receiverId, deliveredAt)`, unique partial `(senderId, clientMessageId)` for string client IDs.
- Cursors are opaque base64url of `(createdAt, _id)`; pagination is deterministic even when timestamps tie.

### Legacy compatibility

Older databases may have conversation documents with a `messages: [ObjectId]` array and messages without `conversationId`. Reads and sends still work; `Backend/scripts/migrate-conversations.js` performs a resumable, idempotent, verified migration (`migration_checkpoints` collection) with dry-run default and `--apply`. See `README.md` and `DEPLOYMENT.md` for backup/rollback.

## Security model summary

- Credentials never returned; `toPublicUser` is exactly `{_id, fullname, email}`. `GET /api/user/profile` adds `showLastSeen` and privacy-aware `lastSeenAt`.
- Profile and conversations expose peer last-seen only when the peer's `showLastSeen` is true; hidden timestamps are `null` in `presenceState`, `presenceUpdate` and conversation peers.
- Socket identity comes only from the verified cookie session; query `userId` is ignored. Socket CORS/origin allow-list enforced; unauthenticated handshakes fail with `unauthorized`.
- Edit is owner-only (`403 NOT_MESSAGE_OWNER`); delete-for-everyone is owner-only; non-participants get `404` for messages they cannot see; reply snapshots require both participants.
- Every message read/write path filters by requesting user; conversation list/unread counts/search never leak third-party messages.
- Rate limiters, security headers, request IDs, body size limit, and structured redaction are applied globally.

## Single-instance limitations

Presence (`onlineSockets` and `isUserOnline`), the Socket.IO connection throttle, and session-reaper bookkeeping are **in-memory**. The deployment assumes **one backend instance**. Running multiple instances requires:

1. A shared Socket.IO adapter (e.g. Redis) so room emits reach all instances.
2. A shared presence store (e.g. Redis) backing `isUserOnline`, `onlineUsers`, `presenceState`, and disconnect last-seen updates.
3. Shared session revocation disconnect handling (pub/sub), since logout/password-change currently disconnect sockets only on the local instance.
4. A shared rate-limit store if limits must be enforced globally.

Do not run multiple backend replicas behind a plain load balancer without these.
