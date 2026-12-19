# ChatApp Performance Report

**Date:** 2026-12-19
**Repository:** `ChatApp-Production`, branch `production-upgrade`, base commit `a63fd78`
**Scope:** Phase 2 performance investigation and optimization of the message-send, session-auth, and Socket.IO connection paths, with reproducible before/after benchmarks. No production system, live database, or secret was used.

> **Result summary:** sequential and sustained messaging at 5/10/25/50 users now meets the sub-500 ms P95 target on this machine (sustained 50-user P95 **310.96 ms**, previously **923.73 ms**). Sustained throughput at 50 users increased from **61.7 to 175.0 messages/s** (2.84×), and database operations per message dropped from **7 to 3**. A 500-request burst is much faster (**P95 2.88 s**, previously **8.32 s**) but remains above 500 ms because the single Node process is saturated; see [Burst behavior](#burst-behavior).

## Environment and method

| Item | Value |
| --- | --- |
| Host | Windows 10.0.26300 x64, Intel Core i5-1340P, 16 logical CPUs, 16,069 MB RAM |
| Node.js | v22.17.0 (npm 11.6.2) |
| MongoDB | disposable `mongodb-memory-server` 8.3.16 (standalone, loopback, random port) |
| Mongoose | 8.16.1 |
| Driver pool | max 100 / min 0 / maxConnecting 2 (defaults, also benchmarked) |
| Backend mode | `NODE_ENV=production`, `RATE_LIMIT_DISABLED=true` (functional tests cover rate limits) |
| Client | Node `node:http` with one persistent keep-alive agent, pre-warmed before each measured window |
| Baseline | base commit `a63df78` in a temporary git worktree, identical benchmark harness and instrumentation-only monitoring hook |

### What is measured

`Backend/scripts/perf-server.js` runs the real Express app and real Socket.IO server with instrumentation:

- MongoDB driver command monitoring (command, duration, namespace) and connection-pool events.
- Event-loop delay histogram (`monitorEventLoopDelay`, 10 ms resolution) and process CPU/RSS.
- Per-workload HTTP latency (all requests and successful requests), throughput, error rate.
- Delivery correctness: every recipient receives every message exactly once, sender receives its echo, no misrouted/unexpected events, no payload mismatches, persisted message count matches successful sends, and `deliveredAt` is set when the receiver is online.
- Socket.IO handshake latency and its database operations.
- Unloaded endpoint microbenchmarks and a 100-request concurrent session-auth run.
- A separate MongoDB profiler (`profile=2`) pass for server-side execution time (not part of latency samples).

`Backend/scripts/perf-benchmark.js` starts the disposable MongoDB and the instrumented backend child process, creates fresh users, connects one Socket.IO client per user, and runs:

- **Sequential:** one in-flight send at a time (unloaded latency / single-connection ceiling).
- **Sustained:** one closed-loop sender per user, concurrency = user count.
- **Burst:** all `users × messages/user` requests fired at once.

Each workload sends 10 messages per user, with `clientMessageId` idempotency and exact-once delivery verification. Results are stored in [`benchmarks/results/final-before.json`](benchmarks/results/final-before.json) and [`benchmarks/results/final-after.json`](benchmarks/results/final-after.json).

### Connection warm-up (important for reproducibility)

All application HTTP requests use a persistent `node:http` keep-alive agent (`maxSockets/maxFreeSockets=1000`). Before each measured workload, the harness opens exactly the concurrency-many TCP connections through `/healthz` (retrying until they are established), then resets the server metrics window. Warm-up traffic is excluded from every reported metric.

This is required on this Windows host: firing hundreds of brand-new loopback connections in the same instant with global `fetch`/undici can produce `ECONNREFUSED` even against a bare Node `http.createServer` that does no application work. That was reproduced independently and diagnosed as a client/OS loopback connection-storm artifact, not an application failure. The final runs below completed **500/500** burst requests with zero errors on both baseline and optimized code. A browser or production reverse proxy also reuses pooled connections rather than opening hundreds of fresh ones per message.

### Reproduce

```powershell
cd Backend
npm ci
npm run perf:benchmark -- `
  --users=5,10,25,50 --messages=10 --modes=sequential,sustained,burst `
  --label=after --out=../benchmarks/results/final-after.json
```

The harness refuses to use the application `.env`, starts only an ephemeral `mongodb-memory-server` instance, and exits non-zero if any delivery/persistence check fails. The baseline file was produced by running the same scripts against a temporary worktree of commit `a63fd78`; that worktree was removed after the run.

## Results

### Message workloads (10 messages/user)

| Mode | Users | Before msg/s | After msg/s | Before P50 / P95 / P99 (ms) | After P50 / P95 / P99 (ms) | Before DB ops/msg | After DB ops/msg |
| --- | ---: | ---: | ---: | --- | --- | ---: | ---: |
| Sequential | 5 | 33.2 | **69.2** | 29.82 / 39.63 / 42.09 | **12.55 / 31.22 / 47.99** | 7.2 | **3.5** |
| Sequential | 10 | 38.0 | **70.6** | 28.03 / 36.24 / 39.16 | **14.39 / 24.35 / 32.29** | 7.12 | **3.3** |
| Sequential | 25 | 53.7 | **118.8** | 17.08 / 29.22 / 34.77 | **6.94 / 14.59 / 29.03** | 7.13 | **3.32** |
| Sequential | 50 | 49.1 | **88.3** | 21.11 / 29.07 / 32.21 | **10.96 / 17.98 / 25.65** | 7.1 | **3.26** |
| Sustained | 5 | 43.5 | **130.5** | 122.40 / 137.07 / 137.49 | **43.72 / 50.61 / 52.55** | 7 | **3** |
| Sustained | 10 | 49.4 | **143.7** | 211.12 / 219.51 / 220.31 | **76.53 / 88.13 / 89.57** | 7 | **3** |
| Sustained | 25 | 59.6 | **152.7** | 432.66 / 449.72 / 463.57 | **160.22 / 292.39 / 296.29** | 7 | **3** |
| Sustained | 50 | 61.7 | **175.0** | 821.64 / 923.73 / 926.17 | **292.15 / 310.96 / 312.58** | 7 | **3** |
| Burst | 5 | 44.2 | **157.4** | 975.32 / 1100.60 / 1123.33 | **261.43 / 310.68 / 316.25** | 7 | **3** |
| Burst | 10 | 50.3 | **135.7** | 1818.29 / 1951.43 / 1975.94 | **620.68 / 707.67 / 728.89** | 7 | **3** |
| Burst | 25 | 55.8 | **150.4** | 4149.92 / 4414.03 / 4440.48 | **1404.99 / 1593.18 / 1612.45** | 7 | **3** |
| Burst | 50 (500 concurrent) | 59.3 | **167.3** | 7835.23 / 8318.22 / 8387.08 | **2544.97 / 2879.79 / 2912.75** | 7 | **3** |

Every workload in both runs had **0 failures, 0% error rate, 500/500 burst success at 50 users**, exact-once delivery, sender echoes, matching persisted message counts, and no missing `deliveredAt` while the receiver was online.

Key changes:

- Sequential P95 stays below **32 ms** at every user count.
- Sustained P95 at 50 users falls from **923.73 ms to 310.96 ms** (−66.3%) while throughput rises **2.84×**.
- Burst P95 at 500 simultaneous requests falls from **8.32 s to 2.88 s** (−65.4%). Burst latency remains queueing-bound; see below.

### Socket.IO connection cost (50 users, WebSocket)

| Metric | Before | After |
| --- | ---: | ---: |
| Wall time for 50 connections | 931.1 ms | **592.5 ms** |
| Handshake mean | 642.62 ms | **388.27 ms** |
| Handshake P50 | 603.27 ms | **388.37 ms** |
| Handshake P95 | 919.35 ms | **476.91 ms** |
| DB commands per socket | 6 | **4** |
| Total socket DB command time | 8016.6 ms | **5439.0 ms** |
| Connect CPU (of one core) | 105.7% | **64.8%** |
| Event-loop delay mean / P95 | 36.8 / 157.8 ms | **22.0 / 56.6 ms** |

The connect path no longer repeats the authorized-peer lookup when it already loaded the peer list, and session authentication is one aggregation instead of separate session + user queries.

### Session authentication and endpoint microbenchmarks

| Endpoint | Before P50 / P95 (ms) | After P50 / P95 (ms) | Before DB ops/request | After DB ops/request |
| --- | --- | --- | ---: | ---: |
| `GET /healthz` | 1.49 / 3.09 | 1.48 / 2.57 | 0 | 0 |
| `GET /readyz` | 2.03 / 2.85 | 2.59 / 3.19 | 0 | 0 |
| `GET /api/user/csrf` | 0.99 / 2.01 | 1.13 / 2.88 | 0 | 0 |
| `GET /api/user/me` | 6.73 / 14.57 | **5.66 / 9.99** | 2 | **1** |
| `GET /api/user/allusers` | 7.08 / 12.44 | 12.13 / 15.32 | 3 | **2** |
| `GET /api/message/conversations` | 20.15 / 32.96 | 25.24 / 33.76 | 6 | **5** |
| `GET /api/message/unread` | 13.40 / 18.34 | **10.17 / 15.77** | 3 | **2** |
| 100 concurrent `/api/user/me` | 145.29 / 172.57 | **57.06 / 71.38** | 2 | **1** |

These are single unloaded 100-request passes; sub-millisecond and low-millisecond differences are within host noise and were not treated as controlled improvements. The authenticated session path is the clear improvement: one round trip instead of two, and the concurrent P95 fell by **58.6%**. No endpoint exceeded ~34 ms P95 in this pass.

### Resource usage (sustained, 50 users, 500 messages)

| Metric | Before | After |
| --- | ---: | ---: |
| DB command time per message | 647.83 ms | **197.70 ms** |
| DB commands per message | 7 | **3** |
| Event-loop delay mean / P95 | 94.72 / 195.43 ms | **61.93 / 106.76 ms** |
| CPU time for the workload | 8,235 ms | **3,313 ms** |
| CPU utilization (one core) | 100.8% | 113.3% (faster completion) |
| RSS | 185 MB | 161 MB |
| Max concurrent pool checkouts | 50 | 50 |
| Pool checkout wait mean / P95 | 0.13 / 0.06 ms | **0.03 / 0.04 ms** |

Pool capacity was never the bottleneck: waits were well below 1 ms and only 2 physical connections existed in these runs. Pool-size tuning experiments (including higher `maxConnecting`/min pool) produced no reliable throughput gain, so the driver defaults remain (now configurable through environment variables).

### Burst behavior

Burst mode is intentionally harsher than a normal chat workload: at 50 users it holds **500 send requests open simultaneously**. The optimized single Node process reaches ~167–175 messages/s, so 500 requests need roughly 2.9 s to drain even though per-request service time is only ~10–20 ms at lower concurrency. The result is a queueing P95 of **2.88 s**, not a regression: the baseline needed **8.32 s**. The raw bare-Node HTTP floor on this machine measured ~394–452 requests/s for simple JSON responses (100 concurrent), so application-level burst throughput is already near the single-process host ceiling.

Meeting sub-500 ms P95 for 500 truly simultaneous sends would require horizontal capacity (multiple backend instances with a shared Socket.IO adapter/presence store and a load balancer), or deliberate client-side backpressure/queueing. The current application is documented as single-instance because presence, rate limits, and the session reaper are in-memory. The P95 target is met for sequential and sustained traffic through 50 users, which is the normal messaging pattern this project targets.

## What was optimized

1. **Session authentication (`Backend/lib/session.js`)**
   - Replaced separate session and user lookups with one native-driver aggregation (`$match` + `$limit` + `$lookup` + `$project`) that returns only the public user fields.
   - Reused `KeyObject` instances for JWT sign/verify instead of recreating them per call (a CPU profile showed ~10.8% self time in `createPublicKey`).
   - Session expiry/revocation is still checked on every request; no session or user caching was added.

2. **Message send hot path (`Backend/controller/message.controller.js`)**
   - Added a bounded (5,000-entry, insertion-order) conversation-id cache keyed by the canonical user pair. It only skips the conversation lookup; authorization, validation, idempotency, and persistence still run on every send.
   - On a cold pair, existing-message idempotency lookup, conversation lookup, and reply snapshot resolution run in parallel; recipient existence is checked before creating a new conversation.
   - Persisted the message and updated `Conversation.lastMessageAt` with native driver `insertOne`/`updateOne` instead of Mongoose document creation and hooks, while preserving every field, duplicate-key (`E11000`) retry semantics, response codes, socket payloads, and persistence behavior.
   - Result: 7 → 3 database operations per message; sustained 50-user P95 923.73 → 310.96 ms.

3. **Socket.IO connection (`Backend/SocketIO/server.js`)**
   - Presence initialization reuses the authorized peer list it already loaded instead of querying it twice.
   - Result: 6 → 4 database operations per socket; handshake P95 919.35 → 476.91 ms.

4. **Configuration (`Backend/config/env.js`, `Backend/config/db.js`)**
   - Pool size/connecting limits are validated and configurable (`MONGODB_MAX_POOL_SIZE`, `MONGODB_MIN_POOL_SIZE`, `MONGODB_MAX_CONNECTING`) with unchanged defaults.
   - Added a benchmark-only command-monitoring option used by the instrumented server; production behavior is unchanged.

5. **Benchmark harness**
   - Persistent keep-alive connections with concurrency-matched pre-warming, manual cookie handling, identical client semantics, delivery/persistence assertions, DB/pool/event-loop/CPU/RSS capture, and separate MongoDB profiler pass.
   - The final before/after runs use the identical harness, so the comparison is apples-to-apples.

## Correctness and regression evidence

- 12/12 workloads in each final run: exactly-once recipient delivery, sender echo, no unexpected/misrouted/payload-mismatch events, persisted count equals successful sends, and online receivers have `deliveredAt`.
- Backend suite: **56/56 tests pass** after a clean `npm ci` (includes auth, CSRF, origin, rate limiting, session revocation, message idempotency/pagination/authorization, delivery/read receipts, presence, Socket.IO, database-failure behavior, configuration, static SPA serving, and startup).
- Frontend: lint clean, **41/41 unit tests pass**, production build passes.
- Playwright E2E: **3/3 pass** (desktop and mobile chat features, reconnect/recovery, authorization).
- Docker: backend/frontend images build; isolated staging stack healthy; Nginx routing, WebSocket upgrade, health/readiness, auth + messaging through Nginx, and container restart verified; images contain no staging secrets; isolated dev Mongo stack healthy on 127.0.0.1:27018.
- Render-style single-service mode: production configuration validated locally against the real Vite build (secure cookies, origin fallback, SPA fallback, JSON API 404s, same-origin WebSocket, live delivery) and a real browser smoke run (signup, chat, read receipts, no CSP violations).

## Limitations

- **Single machine, loopback only.** Client, backend child process, and `mongod` share the same CPU/RAM/disk; no network latency, TLS, proxy, or container overhead is represented. Absolute numbers are not cloud-capacity predictions.
- **Instrumentation overhead.** MongoDB command monitoring, pool listeners, and the event-loop histogram run inside the measured backend process, making throughput a conservative lower bound.
- **Rate limiting disabled** (`RATE_LIMIT_DISABLED=true`) so auth/message rate limits do not distort capacity measurements. Rate-limit enforcement is covered by functional tests instead.
- **Standalone MongoDB.** `mongodb-memory-server` runs a standalone mongod without a replica set; writes use the standalone driver default write concern (w:1). Replica-set majority acknowledgement latency is not represented.
- **Single backend instance.** Presence, connection throttling, and session reaper state are in-memory; multi-instance behavior and shared adapters were not tested. Burst throughput is bounded by one process.
- **First-contact cold path.** The 5-user run creates each user pair's conversation; later runs reuse cached conversation IDs. Cold-path cost is included mainly in the smallest run and is not separately isolated in the final numbers.
- **Client-side timing.** Latency includes Node HTTP/JSON client overhead and is end-to-end client-observed, not pure server processing time. Raw-floor measurements use the harness's global-fetch path and are only a sanity bound.
- **Run-to-run variance.** Exploratory runs on this Windows host showed meaningful variance (especially burst and sustained at 50 users). The reported final run is a single controlled run per code version, not a statistical distribution; no failed/noisy run was cherry-picked into the tables. Earlier exploratory runs that hit loopback `ECONNREFUSED` with global fetch are excluded because the artifact was reproduced against a bare Node server and the final harness pre-opens connections.
- **MongoDB profiler resolution** is 1 ms, so server-side times below 1 ms are reported as 0 and are not a precise per-operation breakdown.
- **No production infrastructure benchmark.** Render, Docker containers, managed Atlas MongoDB, HTTPS/TLS, and real network conditions were not load-tested. The local Docker and single-service checks verify correctness, not production capacity.
- **Not a soak/leak test.** No multi-hour memory-leak or long-lived WebSocket soak was run.

## Related documents

- [`PRODUCTION_READINESS.md`](PRODUCTION_READINESS.md) — verified checks, remaining release gates, operator actions.
- [`DEPLOYMENT.md`](DEPLOYMENT.md) — Docker/Nginx/Render deployment, environment, rollback.
- [`benchmarks/results/final-before.json`](benchmarks/results/final-before.json), [`benchmarks/results/final-after.json`](benchmarks/results/final-after.json) — raw machine-readable results.
- `Backend/scripts/perf-server.js`, `Backend/scripts/perf-benchmark.js` — benchmark implementation (`npm run perf:benchmark`).
