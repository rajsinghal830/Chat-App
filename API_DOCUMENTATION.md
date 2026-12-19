# API Documentation

Base URL: same origin as the SPA (for example `http://127.0.0.1:5002` directly or `https://chat.example.com` through Nginx). All REST endpoints live under `/api` except the health probes. All request and response bodies are JSON.

## Conventions

- **Authentication**: `chatapp_session` HttpOnly cookie (issued by signup/login). `GET /api/user/me`, `/api/user/profile`, `/api/user/allusers`, and every `/api/message/*` route require it.
- **CSRF**: every non-GET request that uses the session cookie must send header `x-csrf-token` equal to the readable `csrf_token` cookie. Obtain/rotate it with `GET /api/user/csrf`.
- **Origin**: non-GET requests must carry an `Origin` (or `Referer`) allowed by `CLIENT_ORIGIN`.
- **Content-Type**: `application/json` for requests with bodies; max body size 16 kb.
- **Errors**: JSON envelope `{ "error": "message", "code": "MACHINE_CODE" }`; 5xx add `requestId`. `429 RATE_LIMITED` is returned by the auth, send/edit/delete, and API limiters. `503 DATABASE_UNAVAILABLE` is returned when MongoDB is unavailable.
- **IDs**: Mongo ObjectId hex strings. Malformed ids return `400` (`INVALID_RECIPIENT`, `INVALID_MESSAGE_ID`, etc.).
- **Message DTO**:

```json
{
  "_id": "665f...",
  "senderId": "665f...",
  "receiverId": "665f...",
  "message": "Hello",
  "clientMessageId": "3b0c...",
  "createdAt": "2026-12-19T10:00:00.000Z",
  "deliveredAt": "2026-12-19T10:00:01.000Z",
  "readAt": null,
  "editedAt": null,
  "deletedForEveryone": false,
  "replyTo": { "_id": "665e...", "senderId": "665e...", "message": "Earlier text" }
}
```

`replyTo` is `null` when absent. Deleted-for-everyone tombstones keep the row with `deletedForEveryone: true` and `message: ""`.

- **User DTO** (`toPublicUser`): exactly `{ "_id", "fullname", "email" }`.
- **Profile DTO** (`toPublicProfile`): `{ "_id", "fullname", "email", "showLastSeen", "lastSeenAt" }`; `lastSeenAt` is `null` when hidden from the requesting viewer (on `/api/user/profile` the owner always sees their own timestamp).

## Health

### `GET /healthz`
Liveness. No auth. Response `200 { "status": "ok" }`.

### `GET /readyz`
Readiness. No auth. Pings MongoDB. Response `200 { "status": "ready" }` or `503 DATABASE_UNAVAILABLE`.

## User endpoints

### `GET /api/user/csrf`
No auth. Sets the readable `csrf_token` cookie and returns `200 { "csrfToken": "..." }`.

### `POST /api/user/signup`
No auth + CSRF (auth rate limit). Body:
```json
{ "fullname": "Alice Tester", "email": "alice@example.com", "password": "at-least-8-chars", "confirmPassword": "at-least-8-chars" }
```
- `201 { "message": "User created successfully", "user": { ...toPublicUser } }` and sets `chatapp_session`.
- `400` codes: `INVALID_BODY`, `INVALID_FULLNAME` (trimmed 1–80 chars), `INVALID_EMAIL`, `INVALID_PASSWORD` (8 chars min, max 72 bytes UTF-8), `PASSWORD_MISMATCH`.
- `409 EMAIL_TAKEN` (case-insensitive, concurrency-safe).

### `POST /api/user/login`
No auth + CSRF (auth rate limit). Body `{ "email", "password" }`.
- `200 { "message": "User logged in successfully", "user": { ...toPublicUser } }` and sets `chatapp_session`.
- `401 UNAUTHORIZED` (“Invalid email or password”) for unknown email, wrong password, or revoked/expired session; `400 INVALID_CREDENTIALS_FORMAT` / `INVALID_EMAIL` / `INVALID_PASSWORD` for malformed input.

### `POST /api/user/logout`
Cookie + CSRF. Revokes the current session, disconnects all sockets for that session with `sessionRevoked`, clears cookies. `200 { "message": "User logged out successfully" }`.

### `GET /api/user/me`
Cookie. Returns `200 { "user": { ...toPublicUser } }` for the active session; `401 UNAUTHORIZED` if the session is missing/expired/revoked.

### `GET /api/user/profile`
Cookie. Returns the extended own profile including privacy settings:
`200 { "user": { ...toPublicProfile, "lastSeenAt": "..." | null } }`.

### `PATCH /api/user/profile`
Cookie + CSRF. Body may contain `fullname` (string, trimmed 1–80) and/or `showLastSeen` (boolean). At least one supported field is required.
- `200 { "user": { ...toPublicProfile } }`.
- `400 INVALID_BODY`, `INVALID_FULLNAME`, `INVALID_SHOW_LAST_SEEN`, `NO_PROFILE_CHANGES`.

### `POST /api/user/change-password`
Cookie + CSRF. Body `{ "currentPassword", "newPassword", "confirmPassword" }`. Verifies the current password with bcrypt, validates the new password (8+ chars, max 72 bytes, confirmation match), hashes and saves it, revokes and disconnects **all other sessions** of the user (current session stays valid).
- `200 { "message": "Password changed successfully", "revokedSessions": <number> }`.
- `400 INVALID_PASSWORD`, `PASSWORD_MISMATCH`, `CURRENT_PASSWORD_INCORRECT`; `401 UNAUTHORIZED` if the session ended.

### `GET /api/user/allusers?search=&cursor=&limit=`
Cookie. Lists other users (`_id`, `fullname`, `email` only), case-insensitive escaped search on fullname/email, cursor pagination (`limit` default 20, max 50).
Response: `{ "users": [ ...toPublicUser ], "nextCursor": "<id>" | null, "hasMore": <bool> }`.
Errors: `400 INVALID_SEARCH` (non-string or >100 chars), `400 INVALID_CURSOR`.

## Message endpoints

All require the session cookie. Send/edit/delete are additionally behind the per-user message rate limiter.

### `POST /api/message/send/:recipientId`
Cookie + CSRF. Body `{ "message": "Hello", "clientMessageId": "optional 8-100 [A-Za-z0-9_-]", "replyToId": "optional message id" }`.
- Trims the message; `1–4000` characters. Idempotent per `(senderId, clientMessageId)`: an existing message to the same recipient returns `200` with the original DTO; reuse for a different recipient returns `409 CLIENT_MESSAGE_ID_CONFLICT`.
- Sets `deliveredAt` immediately when the recipient currently has an open socket; otherwise `null` until the recipient connects (delivery backfill).
- `replyToId` must reference a visible, non-deleted message between the same two participants; the server stores a snapshot (max 240 chars).
- Emits `newMessage` to both participants' rooms.
- Responses: `201 <Message DTO>` (new) or `200 <Message DTO>` (idempotent replay).
- Errors: `400 INVALID_BODY`, `INVALID_MESSAGE`, `EMPTY_MESSAGE`, `MESSAGE_TOO_LONG`, `INVALID_CLIENT_MESSAGE_ID`, `INVALID_REPLY`, `SELF_CHAT_NOT_ALLOWED`; `404 RECIPIENT_NOT_FOUND`; `403 REPLY_NOT_ALLOWED`; `400 REPLY_UNAVAILABLE` (deleted); `404 REPLY_NOT_FOUND`.

### `GET /api/message/get/:peerId?limit=&cursor=`
Cookie. Cursor-paginated history between the requester and `peerId`. `limit` default 30, max 100. Excludes rows the requester deleted for themselves (`deletedFor`); deleted-for-everyone rows appear as tombstones. Before fetching, marks the peer's messages to the requester as delivered and read and emits `messagesDelivered` / `messagesRead` to the peer.
Response: `{ "messages": [ ...Message DTO ], "nextCursor": "<opaque>" | null, "hasMore": <bool> }`. Each page is ordered oldest → newest; request the next older page with `nextCursor`.
Errors: `400 SELF_CHAT_NOT_ALLOWED`, `400 INVALID_CURSOR`, `404 USER_NOT_FOUND`.

### `GET /api/message/conversations?limit=`
Cookie. Lists the requester's conversations sorted by latest activity (`lastMessageAt` desc, `_id` desc). `limit` default 30, max 100.
Each item:
```json
{
  "_id": "<conversationId>",
  "peerId": "<userId>",
  "peer": { "_id": "...", "fullname": "...", "email": "...", "showLastSeen": true, "lastSeenAt": null },
  "lastMessage": { ...Message DTO } | null,
  "lastActivityAt": "2026-12-19T10:00:00.000Z",
  "unreadCount": 2
}
```
`lastMessage` is the newest message visible to the requester (including tombstones). Unread counts exclude `deletedFor` and `deletedForEveryoneAt` rows. Response `{ "conversations": [...] }`.

### `GET /api/message/search?q=&peerId=&cursor=&limit=`
Cookie. Content search over messages visible to the requester (all conversations or one `peerId`). `q` is required, trimmed, 1–100 chars, escaped and matched case-insensitively. Excludes `deletedFor` rows and deleted-for-everyone tombstones. Same cursor scheme and ordering as `get` (descending query, pages returned oldest→newest).
Response: `{ "messages": [...], "nextCursor": "<opaque>" | null, "hasMore": <bool> }`.
Errors: `400 INVALID_SEARCH`, `400 SELF_CHAT_NOT_ALLOWED`, `400 INVALID_CURSOR`.

### `PATCH /api/message/:id`
Cookie + CSRF (message limiter). Body `{ "message": "updated text" }` (trimmed 1–4000 chars). Only the original sender may edit; sets `editedAt`. Emits `messageUpdated` to both participants.
- `200 <Message DTO>`.
- `403 NOT_MESSAGE_OWNER` (non-owner participant), `400 MESSAGE_DELETED` (deleted for everyone), `404 MESSAGE_NOT_FOUND`, `400 INVALID_BODY`/`INVALID_MESSAGE`/`EMPTY_MESSAGE`/`MESSAGE_TOO_LONG`/`INVALID_MESSAGE_ID`.

### `DELETE /api/message/:id?scope=me|everyone`
Cookie + CSRF (message limiter). Default `scope=me`.
- `scope=me`: any participant may hide the message for themselves (`deletedFor` add). Emits `messageDeleted {messageId, scope:"me", peerId}` only to the requester's room. `200 { "messageId", "scope": "me" }`.
- `scope=everyone`: only the sender may delete for everyone. Sets `deletedForEveryoneAt`, clears the text (tombstone), emits `messageDeleted {messageId, scope:"everyone", senderId, receiverId}` to both rooms. Repeated calls are idempotent. `200 { "messageId", "scope": "everyone" }`.
- Non-participants receive `404 MESSAGE_NOT_FOUND` (no existence leak). Receiver attempting `scope=everyone` gets `403 NOT_MESSAGE_OWNER`. Invalid scope: `400 INVALID_SCOPE`.

### `POST /api/message/read/:peerId`
Cookie + CSRF. Marks the peer's messages to the requester delivered/read and emits `messagesDelivered` and `messagesRead` to the peer's room when rows changed.
Response `200 { "read": <number of unread messages before update> }`. Errors: `400 SELF_CHAT_NOT_ALLOWED`, `400 INVALID_RECIPIENT`.

### `GET /api/message/unread`
Cookie. Per-sender unread counts excluding `deletedFor` and `deletedForEveryoneAt` rows.
Response `{ "counts": { "<senderId>": <count> }, "total": <number> }`.

## Socket.IO

Endpoint: `/socket.io` (same origin, WebSocket upgrade with polling fallback). Authentication uses the `chatapp_session` cookie during the handshake; `query.userId` is ignored. Browser origins must be in `CLIENT_ORIGIN`; unauthenticated/invalid sessions are rejected with `unauthorized`; connections are throttled per IP outside tests. Sockets join `user:<userId>` and `session:<sessionId>`. A periodic reaper disconnects revoked/expired sessions.

### Client → Server

| Event | Payload | Rules |
| --- | --- | --- |
| `typing` | `{ "peerId": "<userId>", "isTyping": true\|false }` | Only accepted when a conversation exists between the socket user and `peerId`. Malformed payloads and self-targets are ignored. Trailing-throttled to ≤1 update per 400 ms per socket; latest payload wins. Ephemeral, never stored. |

### Server → Client

| Event | Payload | Audience |
| --- | --- | --- |
| `newMessage` | Message DTO | Both participants' rooms (`user:<receiverId>`, `user:<senderId>` for multi-tab sync). |
| `messageUpdated` | Message DTO | Both participants' rooms after an edit. |
| `messageDeleted` | `{ messageId, scope: "me", peerId }` or `{ messageId, scope: "everyone", senderId, receiverId }` | `scope=me`: only the requester's room. `scope=everyone`: both participants' rooms. |
| `messagesDelivered` | `{ recipientId, deliveredAt }` | Sender's room when messages are delivered (send while recipient online, recipient reads/opens, or recipient reconnects and backfill runs). |
| `messagesRead` | `{ readerId, readAt }` | Sender's room when messages are marked read. |
| `typingUpdate` | `{ userId, isTyping }` | Only the peer's room (`user:<peerId>`) for an authorized conversation peer; cleared to `false` on disconnect. |
| `onlineUsers` | `string[]` of online peer userIds | On connect after authentication (authorized conversation peers only). |
| `presenceState` | `[{ userId, online, lastSeenAt }]` | On connect, one entry per conversation peer. `lastSeenAt` is an ISO string or `null` (offline never-seen or hidden by peer's privacy setting). |
| `presenceUpdate` | `{ userId, online, lastSeenAt }` | Authorized conversation peers only. Online transitions send `lastSeenAt: null`; on the last tab disconnecting, `lastSeenAt` is the disconnect timestamp or `null` if the user disabled `showLastSeen`. Newly created conversations exchange current presence. |
| `sessionRevoked` | `{ reason: "session_expired" \| "session_revoked" }` | Session room, immediately before the server disconnects those sockets (reaper, logout, password change). |

## Status code summary

| Code | Meaning |
| --- | --- |
| `200` | Successful read/update/idempotent replay/logout. |
| `201` | Signup or new message created. |
| `400` | Validation errors and business-rule rejections (`EMPTY_MESSAGE`, `MESSAGE_DELETED`, `REPLY_UNAVAILABLE`, `INVALID_SCOPE`, `NO_PROFILE_CHANGES`, `CURRENT_PASSWORD_INCORRECT`, etc.). |
| `401` | Missing/invalid/expired/revoked session or invalid login credentials. |
| `403` | `NOT_MESSAGE_OWNER`, `REPLY_NOT_ALLOWED`, `ORIGIN_NOT_ALLOWED`, `CSRF_INVALID`. |
| `404` | Resource not found or hidden from non-participants (`RECIPIENT_NOT_FOUND`, `MESSAGE_NOT_FOUND`, `USER_NOT_FOUND`, `REPLY_NOT_FOUND`, `ROUTE_NOT_FOUND`). |
| `409` | `EMAIL_TAKEN`, `CLIENT_MESSAGE_ID_CONFLICT` (duplicate/replay races). |
| `413` | `PAYLOAD_TOO_LARGE` (body over limit). |
| `429` | `RATE_LIMITED`. |
| `500` | `INTERNAL_ERROR` (with `requestId`, internals redacted). |
| `503` | `DATABASE_UNAVAILABLE`. |
