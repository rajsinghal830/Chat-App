# Real-Time Chat Application — Demo Script

**Author:** Raj Singhal  
**Repository:** https://github.com/rajsinghal830/Chat-App  
**Live Demo:** https://chatapp-jcik.onrender.com  
**Target Duration:** ~80–85 seconds (1920×1080, 30 FPS, H.264 MP4)

---

## Storyboard & Optional Voiceover Script

### 0:00 – 0:05 — Opening
- **On screen:** Minimal dark title card over blurred desktop hero screenshot: *Real-Time Chat Application · Full-Stack MERN Project · Developed by Raj Singhal*.
- **Narration:** "Hi, I'm Raj Singhal. This is my full-stack real-time chat application built with React, Node.js, Express, MongoDB Atlas, and Socket.IO."

### 0:05 – 0:13 — Authentication
- **On screen:** Login screen; demo account (`alex.morgan@example.com`) authenticates with masked password and lands directly on the Chats workspace.
- **Narration:** "Authentication uses opaque server-side sessions paired with HttpOnly, SameSite=Strict cookies, CSRF double-submit protection, and automatic origin validation—no JWTs or tokens are stored in localStorage."

### 0:13 – 0:30 — Real-Time Messaging (Side-by-Side)
- **On screen:** Two isolated authenticated browser sessions side by side (Alex Morgan on the left, Priya Sharma on the right). Priya types, Alex sees the live typing indicator, messages arrive instantly, and Read receipts update in real time.
- **Narration:** "Every message is persisted to MongoDB before emitting over Socket.IO. Clients connect WebSocket-first with automatic HTTP polling fallback, showing live typing indicators, online presence, and read receipts across isolated sessions."

### 0:30 – 0:57 — Advanced Messaging & User Experience
- **On screen:** Unread count badge arrives from Daniel Wilson; Alex replies with a quoted message, edits it (showing `· edited`), deletes a disposable message for everyone (showing the tombstone), searches for `deployment`, toggles dark and light themes, opens Profile Settings (name, last-seen privacy toggle, password change), and opens Daniel's unread conversation.
- **Narration:** "Beyond live chat, the app supports quoted replies, message editing, delete-for-me and delete-for-everyone tombstones, debounced full-conversation search, unread counts, persistent dark and light themes, and privacy-aware profile settings."

### 0:57 – 1:10 — Responsive Design
- **On screen:** Mobile viewport (`390×844`) showing the conversation list, opening Priya's chat, sending a live message, and navigating back.
- **Narration:** "On mobile viewports, the layout adapts with single-pane conversation navigation and accessible touch targets so messaging works cleanly on any screen size."

### 1:10 – 1:18 — Engineering Highlights
- **On screen:** Clean technical summary card:
  - MERN Stack + Socket.IO
  - 102 Automated Tests (57 backend · 42 frontend · 3 Playwright E2E)
  - 175 Messages/Second — Local Benchmark (50 users, P95 310.96 ms, 3 DB ops/msg)
  - Docker + GitHub Actions CI
  - Deployed on Render
- **Narration:** "The project is verified by 102 automated tests in GitHub Actions CI, Docker and Nginx deployment configs, and reproducible local benchmarks reaching 175 messages per second across 50 simulated users."

### 1:18 – 1:24 — Closing
- **On screen:** Closing card with `github.com/rajsinghal830/Chat-App` and `chatapp-jcik.onrender.com`.
- **Narration:** "Thanks for watching. You can explore the code, architecture docs, and live demo linked on GitHub."

---

## Interview Talking Points (Optional Follow-Up)
- **Idempotency & dedupe:** Every send carries a `clientMessageId` backed by a partial unique index `(senderId, clientMessageId)` so retries and reconnects never duplicate messages.
- **Canonical conversations:** A unique sorted `pairKey` index guarantees concurrent first messages create exactly one conversation.
- **Socket.IO reliability:** `transports: ["websocket", "polling"]`, `tryAllTransports: true`, and `closeOnBeforeunload: true` prevent ghost long-polling presence while preserving HTTP polling fallback behind restrictive proxies.
- **Query optimization:** Aggregating session+user lookup into one DB round trip and caching bounded conversation IDs reduced DB operations per send from **7 → 3** and local sustained 50-user P95 latency by **66.3%**.
- **Scaling honesty:** Presence, connection throttling, rate limits, and session reaping are currently in-memory for a single instance; Redis-backed horizontal scaling is on the roadmap.
