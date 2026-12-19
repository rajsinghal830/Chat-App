// Isolated local load test for the ChatApp API + Socket.IO server.
//
// Safety: this script refuses to target anything except a loopback address
// (localhost / 127.0.0.1 / ::1). Run it only against a disposable, isolated
// backend (for example the in-memory E2E test server started with
// NODE_ENV=test and rate limiting disabled). It never loads Backend/.env.
//
// Example:
//   # terminal 1 (isolated in-memory server on port 5099)
//   $env:E2E_BACKEND_PORT="5099"; node test/e2e-server.js
//   # terminal 2
//   $env:LOAD_TEST_URL="http://127.0.0.1:5099"
//   node scripts/load-test.js
//
// Tunables (env):
//   LOAD_TEST_URL        default http://127.0.0.1:5099
//   LOAD_TEST_USERS      default 8 (each user sends to the next, cyclic)
//   LOAD_TEST_MESSAGES   default 10 messages per sender
import { randomUUID } from "node:crypto";
import process from "node:process";
import { io } from "socket.io-client";

const baseUrl = (process.env.LOAD_TEST_URL || "http://127.0.0.1:5099").replace(/\/+$/, "");
const userCount = Math.max(2, Number.parseInt(process.env.LOAD_TEST_USERS || "8", 10));
const messagesPerSender = Math.max(1, Number.parseInt(process.env.LOAD_TEST_MESSAGES || "10", 10));
const PASSWORD = "load-test-password-123";

function assertLoopback(url) {
  const parsed = new URL(url);
  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw new Error("LOAD_TEST_URL must use http:// or https://");
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const local = host === "localhost" || host === "127.0.0.1" || host === "::1";
  if (!local) {
    if (process.env.LOAD_TEST_ALLOW_NON_LOCAL === "true") {
      console.warn(`[load] WARNING: non-local target ${host} explicitly allowed`);
      return;
    }
    throw new Error(
      `Refusing to run load test against non-local host "${host}". ` +
        "Use an isolated local server, or set LOAD_TEST_ALLOW_NON_LOCAL=true only " +
        "if you are certain the target is disposable and authorized."
    );
  }
}

function mergeCookies(jar, response) {
  const cookies = typeof response.headers.getSetCookie === "function"
    ? response.headers.getSetCookie()
    : [];
  for (const cookie of cookies) {
    const pair = cookie.split(";")[0];
    const index = pair.indexOf("=");
    if (index <= 0) continue;
    const name = pair.slice(0, index).trim();
    const value = pair.slice(index + 1).trim();
    if (value === "") delete jar[name];
    else jar[name] = value;
  }
}

function cookieHeader(jar) {
  return Object.entries(jar)
    .map(([name, value]) => `${name}=${value}`)
    .join("; ");
}

async function requestJson(jar, path, { method = "GET", body } = {}) {
  const headers = { Cookie: cookieHeader(jar) };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (jar.csrf_token && !["GET", "HEAD"].includes(method)) {
    headers["x-csrf-token"] = jar.csrf_token;
  }
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  mergeCookies(jar, response);
  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  return { status: response.status, data };
}

function percentile(sorted, fraction) {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.floor(sorted.length * fraction));
  return Number(sorted[index].toFixed(1));
}

async function main() {
  assertLoopback(baseUrl);
  console.log(
    `[load] target=${baseUrl} users=${userCount} messages/sender=${messagesPerSender} total=${userCount * messagesPerSender}`
  );
  const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const users = [];
  const sockets = [];

  try {
    // 1. Register isolated users sequentially (auth rate limiter friendly).
    for (let index = 0; index < userCount; index += 1) {
      const jar = {};
      const email = `load.${runId}.${index}@example.com`;
      const csrf = await requestJson(jar, "/api/user/csrf");
      if (csrf.status !== 200) {
        throw new Error(`csrf fetch failed with HTTP ${csrf.status} for user ${index}`);
      }
      const signup = await requestJson(jar, "/api/user/signup", {
        method: "POST",
        body: { fullname: `Load User ${index}`, email, password: PASSWORD, confirmPassword: PASSWORD },
      });
      if (signup.status !== 201) {
        throw new Error(
          `signup failed with HTTP ${signup.status} for user ${index}: ${signup.data?.code || signup.data?.message || "unknown"}`
        );
      }
      users.push({ id: String(signup.data.user._id), email, jar });
    }
    console.log(`[load] created ${users.length} users`);

    // 2. Connect one Socket.IO client per user and count delivered events.
    let deliveredEvents = 0;
    const connectPromises = users.map(
      (user) =>
        new Promise((resolve, reject) => {
          const socket = io(baseUrl, {
            transports: ["websocket"],
            reconnection: false,
            extraHeaders: { Cookie: cookieHeader(user.jar) },
          });
          sockets.push(socket);
          socket.on("newMessage", () => {
            deliveredEvents += 1;
          });
          const timer = setTimeout(() => reject(new Error("socket connect timeout")), 15_000);
          socket.once("connect", () => {
            clearTimeout(timer);
            resolve();
          });
          socket.once("connect_error", (error) => {
            clearTimeout(timer);
            reject(new Error(`socket connect failed: ${error.message}`));
          });
        })
    );
    await Promise.all(connectPromises);
    console.log(`[load] connected ${sockets.length} sockets`);

    // 3. Send messages concurrently; every user sends to the next user (cyclic).
    const latencies = [];
    let failures = 0;
    const startedAt = performance.now();
    const sends = [];
    for (let index = 0; index < users.length; index += 1) {
      const sender = users[index];
      const recipient = users[(index + 1) % users.length];
      for (let n = 0; n < messagesPerSender; n += 1) {
        const message = `load-${runId}-${index}-${n}`;
        sends.push(
          (async () => {
            const begin = performance.now();
            try {
              const result = await requestJson(
                sender.jar,
                `/api/message/send/${recipient.id}`,
                {
                  method: "POST",
                  body: { message, clientMessageId: randomUUID() },
                }
              );
              if (result.status !== 201) {
                failures += 1;
                console.error(`[load] send failed HTTP ${result.status}: ${result.data?.code || ""}`);
              }
            } catch (error) {
              failures += 1;
              console.error(`[load] send error: ${error.message}`);
            } finally {
              latencies.push(performance.now() - begin);
            }
          })()
        );
      }
    }
    await Promise.all(sends);
    const elapsedMs = performance.now() - startedAt;
    const expected = users.length * messagesPerSender;

    // 4. Wait briefly for socket fan-out to settle.
    const deadline = Date.now() + 10_000;
    while (deliveredEvents < expected && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    const sorted = [...latencies].sort((a, b) => a - b);
    const summary = {
      target: baseUrl,
      users: users.length,
      sockets: sockets.length,
      messagesRequested: expected,
      sendFailures: failures,
      sendSuccesses: expected - failures,
      socketDeliveredEvents: deliveredEvents,
      elapsedMs: Number(elapsedMs.toFixed(1)),
      throughputMessagesPerSecond: Number(((expected / elapsedMs) * 1000).toFixed(1)),
      latencyMs: {
        min: sorted.length ? Number(sorted[0].toFixed(1)) : 0,
        p50: percentile(sorted, 0.5),
        p95: percentile(sorted, 0.95),
        max: sorted.length ? Number(sorted[sorted.length - 1].toFixed(1)) : 0,
      },
      generatedAt: new Date().toISOString(),
    };
    console.log(JSON.stringify(summary, null, 2));
    if (failures > 0) process.exitCode = 1;
    if (deliveredEvents < expected) {
      console.error(
        `[load] only ${deliveredEvents}/${expected} newMessage events observed before timeout`
      );
      process.exitCode = 1;
    }
  } finally {
    for (const socket of sockets) socket.disconnect();
  }
}

main().catch((error) => {
  console.error(`[load] failed: ${error.message}`);
  process.exit(1);
});
