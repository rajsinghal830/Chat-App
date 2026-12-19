// Isolated performance benchmark for ChatApp (HTTP API + Socket.IO + MongoDB).
//
// What it does:
//   1. Starts a disposable mongodb-memory-server instance on a random port.
//   2. Starts Backend/scripts/perf-server.js (the real app + instrumentation)
//      as a child process on a random loopback port.
//   3. Creates N fresh users, connects one Socket.IO client per user, measures
//      socket handshake cost, then runs sequential / sustained / burst message
//      workloads for each requested user count.
//   4. For every workload it records HTTP latency percentiles, throughput,
//      error rate, Socket.IO delivery correctness, database-persisted message
//      counts, server-side DB commands (from MongoDB command monitoring),
//      connection-pool usage, event-loop delay, CPU and RSS.
//   5. Measures unloaded endpoint latency (/healthz, /csrf, /me, ...) and a
//      concurrent auth/session lookup run, plus a separate MongoDB server-side
//      profiler pass for actual execution time.
//
// Safety: only ever talks to the disposable memory-server MongoDB and the
// child server bound to 127.0.0.1. Never reads Backend/.env or touches the
// system MongoDB service (27017).
//
// Usage: npm run perf:benchmark -- [--out=path.json] [--label=before]
//          [--users=5,10,25,50] [--messages=10] [--modes=sequential,sustained,burst]
//          [--pool=100,0,2]   (maxPoolSize,minPoolSize,maxConnecting for the child)
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import mongoose from "mongoose";
import { io as ioClient } from "socket.io-client";
import { MongoMemoryServer } from "mongodb-memory-server";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BACKEND_DIR = path.resolve(__dirname, "..");
const PERF_DB = "chatapp_perf";
const BENCH_PASSWORD = "perf-benchmark-password-123";
const RUN_TOKEN = randomBytes(4).toString("hex");

function parseArgs(argv) {
  const options = {
    out: null,
    label: "benchmark",
    users: "5,10,25,50",
    messages: "10",
    modes: "sequential,sustained,burst",
    pool: null,
    cpuProfile: null,
  };
  for (const arg of argv) {
    if (!arg.startsWith("--")) continue;
    const body = arg.slice(2);
    const eq = body.indexOf("=");
    const rawKey = eq === -1 ? body : body.slice(0, eq);
    const key = rawKey.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
    const value = eq === -1 ? "true" : body.slice(eq + 1);
    if (key in options) options[key] = value;
  }
  return options;
}

const options = parseArgs(process.argv.slice(2));
const userSizes = options.users
  .split(",")
  .map((value) => Number.parseInt(value.trim(), 10))
  .filter((value) => Number.isInteger(value) && value >= 2);
const messagesPerUser = Math.max(1, Number.parseInt(options.messages, 10) || 10);
const modes = options.modes
  .split(",")
  .map((value) => value.trim())
  .filter((value) => ["sequential", "sustained", "burst"].includes(value));
if (userSizes.length === 0) throw new Error("--users must contain integers >= 2");
if (modes.length === 0) throw new Error("--modes must include sequential, sustained and/or burst");

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function round(value, digits = 2) {
  if (!Number.isFinite(value)) return null;
  return Number(value.toFixed(digits));
}

function summarize(values, digits = 2) {
  if (!values || values.length === 0) {
    return { count: 0, min: null, mean: null, p50: null, p95: null, p99: null, max: null };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const pick = (fraction) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * fraction) - 1))];
  const mean = sorted.reduce((sum, value) => sum + value, 0) / sorted.length;
  return {
    count: sorted.length,
    min: round(sorted[0], digits),
    mean: round(mean, digits),
    p50: round(pick(0.5), digits),
    p95: round(pick(0.95), digits),
    p99: round(pick(0.99), digits),
    max: round(sorted[sorted.length - 1], digits),
  };
}

function mergeSetCookies(jar, setCookieHeaders) {
  for (const cookie of setCookieHeaders || []) {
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

// Persistent keep-alive HTTP client. A realistic browser/client keeps a pool
// of open connections; on Windows, creating hundreds of new loopback TCP
// connections in the same instant can hit SYN backlog drops (ECONNREFUSED)
// that are unrelated to application behavior. Each workload therefore
// pre-opens its connection pool through /healthz before the measured window
// starts; those warm-up requests are excluded from all reported metrics.
const httpAgent = new http.Agent({
  keepAlive: true,
  maxSockets: 1000,
  maxFreeSockets: 1000,
  keepAliveMsecs: 1000,
});

function agentSocketCounts() {
  let free = 0;
  let active = 0;
  for (const list of Object.values(httpAgent.freeSockets)) free += list.length;
  for (const list of Object.values(httpAgent.sockets)) active += list.length;
  return { free, active };
}

function apiRequest(baseUrl, jar, urlPath, { method = "GET", body, origin = baseUrl, timeoutMs = 30_000 } = {}) {
  const headers = { Origin: origin };
  const cookies = cookieHeader(jar);
  if (cookies) headers.Cookie = cookies;
  const bodyText = body === undefined ? null : JSON.stringify(body);
  if (bodyText !== null) {
    headers["Content-Type"] = "application/json";
    headers["Content-Length"] = Buffer.byteLength(bodyText);
  }
  if (!["GET", "HEAD"].includes(method) && jar.csrf_token) headers["x-csrf-token"] = jar.csrf_token;

  const startedAt = performance.now();
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    const fail = (error) => {
      const endedAt = performance.now();
      finish({
        status: 0,
        data: null,
        startedAt,
        endedAt,
        latencyMs: endedAt - startedAt,
        error: `${error?.code ? `${error.code} ` : ""}${error?.message || String(error)}`,
      });
    };
    const req = http.request(`${baseUrl}${urlPath}`, { method, headers, agent: httpAgent }, (res) => {
      mergeSetCookies(jar, res.headers["set-cookie"]);
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("error", fail);
      res.on("end", () => {
        const endedAt = performance.now();
        const text = Buffer.concat(chunks).toString("utf8");
        let data = null;
        try {
          data = text ? JSON.parse(text) : null;
        } catch {
          data = null;
        }
        finish({ status: res.statusCode, data, startedAt, endedAt, latencyMs: endedAt - startedAt, error: null });
      });
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error("request timeout")));
    req.on("error", fail);
    if (bodyText !== null) req.write(bodyText);
    req.end();
  });
}

async function warmHttpPool(baseUrl, count) {
  let attempts = 0;
  let lastOk = 0;
  let counts = agentSocketCounts();
  while (attempts < 20) {
    attempts += 1;
    const results = await Promise.all(Array.from({ length: count }, () => apiRequest(baseUrl, {}, "/healthz")));
    lastOk = results.filter((result) => result.status === 200).length;
    // Let response 'end' handlers finish returning sockets to the free list.
    await delay(25);
    counts = agentSocketCounts();
    if (lastOk === count && counts.free >= count) {
      return { requestedSockets: count, attempts, lastAttemptHealthy: lastOk, freeSockets: counts.free };
    }
  }
  throw new Error(
    `HTTP keep-alive pool warm-up failed: wanted ${count} sockets, free=${counts.free}, healthy=${lastOk}, attempts=${attempts}`
  );
}

async function getFreePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function startPerfServer(env) {
  const child = spawn(process.execPath, [path.join(__dirname, "perf-server.js")], {
    cwd: BACKEND_DIR,
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdoutBuffer = "";
  let stderrText = "";
  let ready = false;

  const readyPromise = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`perf server startup timeout\n${stderrText}`)), 45_000);
    const fail = (error) => {
      clearTimeout(timer);
      reject(error);
    };
    child.once("error", fail);
    child.once("exit", (code) => {
      if (!ready) fail(new Error(`perf server exited early with code ${code}\n${stderrText}`));
    });
    child.stdout.on("data", (chunk) => {
      stdoutBuffer += chunk.toString();
      let newline;
      while ((newline = stdoutBuffer.indexOf("\n")) !== -1) {
        const line = stdoutBuffer.slice(0, newline).trim();
        stdoutBuffer = stdoutBuffer.slice(newline + 1);
        if (line.startsWith("PERF_SERVER_READY")) {
          ready = true;
          clearTimeout(timer);
          resolve();
        }
      }
    });
    child.stderr.on("data", (chunk) => {
      stderrText += chunk.toString();
      if (stderrText.length > 8000) stderrText = stderrText.slice(-8000);
    });
  });

  await readyPromise;
  return child;
}

async function stopChild(child) {
  if (!child || child.exitCode !== null) return;
  child.kill();
  await Promise.race([once(child, "exit"), delay(3000)]);
  if (child.exitCode === null) {
    try {
      child.kill("SIGKILL");
    } catch {
      // already gone
    }
  }
}

function buildCookieHeaderForUser(user) {
  return cookieHeader(user.jar);
}

function connectOneSocket(baseUrl, user, onNewMessage) {
  return new Promise((resolve, reject) => {
    const startedAt = performance.now();
    const socket = ioClient(baseUrl, {
      transports: ["websocket"],
      reconnection: false,
      forceNew: true,
      timeout: 15_000,
      extraHeaders: { Cookie: buildCookieHeaderForUser(user), Origin: baseUrl },
    });
    const timer = setTimeout(() => reject(new Error("socket connect timeout")), 16_000);
    socket.on("newMessage", (payload) => onNewMessage(user, payload, performance.now()));
    socket.once("connect", () => {
      clearTimeout(timer);
      resolve({ socket, connectMs: performance.now() - startedAt });
    });
    socket.once("connect_error", (error) => {
      clearTimeout(timer);
      reject(new Error(`socket connect failed: ${error?.message || error}`));
    });
  });
}

class DeliveryTracker {
  constructor(prefix, users) {
    this.prefix = prefix;
    this.users = users;
    this.expected = new Map();
    this.recipientArrivals = new Map();
    this.recipientCounts = new Map();
    this.echoCounts = new Map();
    this.unexpected = 0;
    this.misrouted = 0;
    this.payloadMismatch = 0;
    this.duplicateRecipientEvents = 0;
  }

  expect(id, entry) {
    this.expected.set(id, entry);
  }

  onSocketEvent(user, payload, arrivedAt) {
    const id = payload?.clientMessageId;
    if (typeof id !== "string" || !id.startsWith(this.prefix)) return;
    const exp = this.expected.get(id);
    if (!exp) {
      this.unexpected += 1;
      return;
    }
    const socketUser = user.id;
    const receiverId = String(payload.receiverId);
    const senderId = String(payload.senderId);
    if (receiverId === socketUser) {
      if (receiverId !== exp.receiverId || senderId !== exp.senderId || payload.message !== exp.message) {
        this.payloadMismatch += 1;
      }
      const previous = this.recipientCounts.get(id) || 0;
      this.recipientCounts.set(id, previous + 1);
      if (previous === 0) this.recipientArrivals.set(id, arrivedAt);
      else this.duplicateRecipientEvents += 1;
      if (receiverId !== exp.receiverId) this.misrouted += 1;
    } else if (senderId === socketUser) {
      if (senderId !== exp.senderId || receiverId !== exp.receiverId || payload.message !== exp.message) {
        this.payloadMismatch += 1;
      }
      this.echoCounts.set(id, (this.echoCounts.get(id) || 0) + 1);
    } else {
      this.misrouted += 1;
    }
  }

  summary(sendsById) {
    let deliveredExactlyOnce = 0;
    let recipientMissing = 0;
    let duplicateRecipients = 0;
    let senderEchoDelivered = 0;
    const socketFromStart = [];
    const socketAfterHttp = [];
    for (const id of this.expected.keys()) {
      const count = this.recipientCounts.get(id) || 0;
      if (count === 1) deliveredExactlyOnce += 1;
      else if (count === 0) recipientMissing += 1;
      else duplicateRecipients += 1;
      if ((this.echoCounts.get(id) || 0) >= 1) senderEchoDelivered += 1;
      const arrival = this.recipientArrivals.get(id);
      const send = sendsById.get(id);
      if (arrival !== undefined && send) {
        socketFromStart.push(arrival - send.startedAt);
        socketAfterHttp.push(arrival - send.endedAt);
      }
    }
    return {
      expectedRecipientDeliveries: this.expected.size,
      deliveredExactlyOnce,
      recipientMissing,
      duplicateRecipients,
      duplicateRecipientEvents: this.duplicateRecipientEvents,
      senderEchoDelivered,
      expectedSenderEchoes: this.expected.size,
      unexpectedEvents: this.unexpected,
      misroutedEvents: this.misrouted,
      payloadMismatches: this.payloadMismatch,
      socketDeliveryFromSendStartMs: summarize(socketFromStart),
      socketArrivalRelativeToHttpEndMs: summarize(socketAfterHttp),
    };
  }
}

function buildPlannedSends(users, messages, runId, prefix) {
  const plan = [];
  const count = users.length;
  for (let senderIndex = 0; senderIndex < count; senderIndex += 1) {
    const sender = users[senderIndex];
    const receiverIndex = (senderIndex + 1) % count;
    const receiver = users[receiverIndex];
    for (let m = 0; m < messages; m += 1) {
      const clientMessageId = `${prefix}u${senderIndex}-m${m}-${RUN_TOKEN}`;
      plan.push({
        senderIndex,
        receiverIndex,
        sender,
        receiver,
        clientMessageId,
        message: `[${runId}:${senderIndex}:${m}] perf payload`,
      });
    }
  }
  return plan;
}

async function runWorkload({ baseUrl, users, sockets, mode, messages, runId, verifyCollection }) {
  const prefix = `perf-${runId}-`;
  const tracker = new DeliveryTracker(prefix, users);
  const plan = buildPlannedSends(users, messages, runId, prefix);
  for (const send of plan) {
    tracker.expect(send.clientMessageId, {
      senderId: send.sender.id,
      receiverId: send.receiver.id,
      message: send.message,
    });
  }
  activeTracker = tracker;

  // Pre-open the keep-alive connection pool for this workload's concurrency,
  // then reset the server-side measurement window so warm-up is excluded.
  const concurrency = mode === "sequential" ? 1 : mode === "sustained" ? users.length : plan.length;
  const httpPoolWarmup = await warmHttpPool(baseUrl, concurrency);
  const resetResult = await fetch(`${baseUrl}/__perf/reset`, { method: "POST" });
  if (resetResult.status !== 200) throw new Error(`perf reset failed: ${resetResult.status}`);

  const latencies = [];
  const successLatencies = [];
  const sendsById = new Map();
  const errors = [];
  let successes = 0;
  let duplicates = 0;

  async function sendOne(send) {
    const result = await apiRequest(baseUrl, send.sender.jar, `/api/message/send/${send.receiver.id}`, {
      method: "POST",
      body: { message: send.message, clientMessageId: send.clientMessageId },
    });
    latencies.push(result.latencyMs);
    const record = { startedAt: result.startedAt, endedAt: result.endedAt, status: result.status };
    if (result.status === 201) {
      successes += 1;
      successLatencies.push(result.latencyMs);
      if (result.data?._id) sendsById.set(send.clientMessageId, record);
    } else if (result.status === 200) {
      duplicates += 1;
      if (errors.length < 10) errors.push({ clientMessageId: send.clientMessageId, status: 200, code: "UNEXPECTED_DUPLICATE_RESPONSE" });
    } else if (errors.length < 10) {
      errors.push({
        status: result.status,
        code: result.data?.code || null,
        error: result.error || result.data?.error || null,
      });
    }
  }

  const sendStartedAt = performance.now();
  if (mode === "sequential") {
    for (const send of plan) {
      await sendOne(send);
    }
  } else if (mode === "sustained") {
    const perUser = new Map();
    for (const send of plan) {
      if (!perUser.has(send.senderIndex)) perUser.set(send.senderIndex, []);
      perUser.get(send.senderIndex).push(send);
    }
    await Promise.all(
      [...perUser.values()].map(async (list) => {
        for (const send of list) await sendOne(send);
      })
    );
  } else {
    await Promise.all(plan.map((send) => sendOne(send)));
  }
  const sendElapsedMs = performance.now() - sendStartedAt;

  // Wait for Socket.IO fan-out for every expected message (or timeout).
  const waitStartedAt = performance.now();
  const deadline = performance.now() + 10_000;
  while (performance.now() < deadline) {
    let complete = 0;
    for (const send of plan) {
      if ((tracker.recipientCounts.get(send.clientMessageId) || 0) >= 1) complete += 1;
    }
    let echoes = 0;
    for (const send of plan) {
      if ((tracker.echoCounts.get(send.clientMessageId) || 0) >= 1) echoes += 1;
    }
    if (complete === plan.length && echoes === plan.length) break;
    await delay(20);
  }
  // Short settle window to catch duplicate or late deliveries.
  await delay(60);
  const deliveryWaitMs = performance.now() - waitStartedAt;
  const delivery = tracker.summary(sendsById);
  activeTracker = null;

  const statsResult = await fetch(`${baseUrl}/__perf/stats`);
  const stats = await statsResult.json();
  const totalElapsedMs = sendElapsedMs + deliveryWaitMs;

  // Verify persistence independently of the API process.
  const persisted = await verifyCollection.countDocuments({
    clientMessageId: { $regex: `^perf-${runId}-` },
  });
  const persistedDeliveredAtMissing = await verifyCollection.countDocuments({
    clientMessageId: { $regex: `^perf-${runId}-` },
    deliveredAt: null,
  });

  const expectedCount = plan.length;
  const failureCount = latencies.length - successes - duplicates;
  const dbCommands = stats.db.totalCommands;
  return {
    users: users.length,
    socketsConnected: sockets.length,
    mode,
    messagesPerUser: messages,
    messagesRequested: expectedCount,
    sendSuccesses: successes,
    sendFailures: failureCount,
    unexpectedDuplicateResponses: duplicates,
    errorRatePercent: round((failureCount / expectedCount) * 100, 3),
    errorSamples: errors,
    httpPoolWarmup,
    sendElapsedMs: round(sendElapsedMs, 1),
    deliveryWaitMs: round(deliveryWaitMs, 1),
    totalElapsedMs: round(totalElapsedMs, 1),
    throughputMessagesPerSecond: round(successes / (sendElapsedMs / 1000), 1),
    overallThroughputMessagesPerSecond: round(successes / (totalElapsedMs / 1000), 1),
    latencyMs: summarize(latencies),
    successfulLatencyMs: summarize(successLatencies),
    delivery,
    persistence: {
      messagesPersisted: persisted,
      matchesSuccessfulSends: persisted === successes,
      messagesMissingDeliveredAtWhileReceiverOnline: persistedDeliveredAtMissing,
    },
    database: {
      totalCommands: dbCommands,
      commandsPerSuccessfulSend: successes > 0 ? round(dbCommands / successes, 2) : null,
      totalCommandMs: stats.db.totalCommandMs,
      commandMsPerSuccessfulSend: successes > 0 ? round(stats.db.totalCommandMs / successes, 2) : null,
      maxConcurrentCommands: stats.db.maxConcurrentCommands,
      failures: stats.db.totalCommandFailures,
      byCommand: stats.db.byCommand,
    },
    pool: {
      maxPoolSize: stats.pool.maxPoolSize,
      minPoolSize: stats.pool.minPoolSize,
      maxConnecting: stats.pool.maxConnecting,
      connectionCreated: stats.pool.connectionCreated,
      connectionClosed: stats.pool.connectionClosed,
      connectionCheckOutStarted: stats.pool.connectionCheckOutStarted,
      connectionCheckedOut: stats.pool.connectionCheckedOut,
      connectionCheckOutFailed: stats.pool.connectionCheckOutFailed,
      maxConcurrentCheckedOut: stats.pool.maxConcurrentCheckedOut,
      utilizationPercent: round((stats.pool.maxConcurrentCheckedOut / stats.pool.maxPoolSize) * 100, 1),
      checkoutWaitMs: stats.pool.checkoutWaitMs,
    },
    server: {
      eventLoopDelayMs: stats.eventLoopDelayMs,
      cpu: stats.cpu,
      memoryMb: stats.memoryMb,
    },
  };
}

async function measureEndpoint({ baseUrl, jar, urlPath, requests = 100, warmup = 5 }) {
  for (let i = 0; i < warmup; i += 1) await apiRequest(baseUrl, jar, urlPath);
  await warmHttpPool(baseUrl, 1);
  const resetResult = await fetch(`${baseUrl}/__perf/reset`, { method: "POST" });
  if (resetResult.status !== 200) throw new Error("perf reset failed");
  const latencies = [];
  const statuses = {};
  for (let i = 0; i < requests; i += 1) {
    const result = await apiRequest(baseUrl, jar, urlPath);
    latencies.push(result.latencyMs);
    const key = String(result.status);
    statuses[key] = (statuses[key] || 0) + 1;
  }
  const stats = await (await fetch(`${baseUrl}/__perf/stats`)).json();
  return {
    path: urlPath,
    requests,
    statuses,
    latencyMs: summarize(latencies),
    databaseCommandsPerRequest: round(stats.db.totalCommands / requests, 2),
    database: {
      totalCommands: stats.db.totalCommands,
      byCommand: stats.db.byCommand,
    },
    server: {
      eventLoopDelayMs: stats.eventLoopDelayMs,
      cpu: stats.cpu,
    },
  };
}

async function measureAuthConcurrency({ baseUrl, jar, workers = 20, requestsPerWorker = 5 }) {
  for (let i = 0; i < 5; i += 1) await apiRequest(baseUrl, jar, "/api/user/me");
  await warmHttpPool(baseUrl, workers);
  const resetResult = await fetch(`${baseUrl}/__perf/reset`, { method: "POST" });
  if (resetResult.status !== 200) throw new Error("perf reset failed");
  const latencies = [];
  const statuses = {};
  const startedAt = performance.now();
  await Promise.all(
    Array.from({ length: workers }, async () => {
      for (let i = 0; i < requestsPerWorker; i += 1) {
        const result = await apiRequest(baseUrl, jar, "/api/user/me");
        latencies.push(result.latencyMs);
        const key = String(result.status);
        statuses[key] = (statuses[key] || 0) + 1;
      }
    })
  );
  const elapsedMs = performance.now() - startedAt;
  const stats = await (await fetch(`${baseUrl}/__perf/stats`)).json();
  const total = workers * requestsPerWorker;
  return {
    path: "/api/user/me",
    concurrencyWorkers: workers,
    requestsPerWorker,
    totalRequests: total,
    totalConcurrency: total,
    statuses,
    elapsedMs: round(elapsedMs, 1),
    throughputRequestsPerSecond: round(total / (elapsedMs / 1000), 1),
    latencyMs: summarize(latencies),
    databaseCommandsPerRequest: round(stats.db.totalCommands / total, 2),
    database: { totalCommands: stats.db.totalCommands, byCommand: stats.db.byCommand },
    server: { eventLoopDelayMs: stats.eventLoopDelayMs, cpu: stats.cpu },
  };
}

async function measureRawNodeHttpFloor() {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end('{"status":"ok"}');
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const url = `http://127.0.0.1:${port}/healthz`;
  const fetchOnce = async () => {
    const startedAt = performance.now();
    const response = await fetch(url);
    await response.text();
    return performance.now() - startedAt;
  };
  try {
    for (let i = 0; i < 20; i += 1) await fetchOnce();
    const sequential = [];
    for (let i = 0; i < 200; i += 1) sequential.push(await fetchOnce());
    const bursts = [];
    for (const concurrency of [10, 25, 50, 80, 100]) {
      const latencies = [];
      const startedAt = performance.now();
      await Promise.all(
        Array.from({ length: concurrency }, async () => {
          latencies.push(await fetchOnce());
        })
      );
      const elapsedMs = performance.now() - startedAt;
      bursts.push({
        concurrency,
        elapsedMs: round(elapsedMs, 1),
        throughputRequestsPerSecond: round(concurrency / (elapsedMs / 1000), 1),
        latencyMs: summarize(latencies),
      });
    }
    return { description: "Bare Node http.createServer JSON response in the harness process (loopback + undici client floor)", sequential: summarize(sequential), bursts };
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
}

function printSummary(result) {
  console.log(`\n[perf] label=${result.label} generatedAt=${result.generatedAt}`);
  console.log(`[perf] node=${result.environment.node} cpus=${result.environment.logicalCpus} mongo=${result.environment.mongoVersion} pool=${result.serverConfig.maxPoolSize}/${result.serverConfig.minPoolSize}/${result.serverConfig.maxConnecting}`);
  console.log("[perf] Socket handshake:", JSON.stringify(result.socketConnect.latencyMs));
  console.log("[perf] Workloads:");
  console.log(
    "  mode       users  req  ok  err%  throughput/s  p50ms  p95ms  p99ms  dbOps/msg  dbMs/msg  el.mean  el.p95  rssMB"
  );
  for (const workload of result.workloads) {
    console.log(
      `  ${workload.mode.padEnd(10)} ${String(workload.users).padEnd(6)} ${String(workload.messagesRequested).padEnd(4)} ${String(workload.sendSuccesses).padEnd(3)} ${String(workload.errorRatePercent).padEnd(5)} ${String(workload.throughputMessagesPerSecond).padEnd(13)} ${String(workload.latencyMs.p50).padEnd(6)} ${String(workload.latencyMs.p95).padEnd(6)} ${String(workload.latencyMs.p99).padEnd(6)} ${String(workload.database.commandsPerSuccessfulSend).padEnd(10)} ${String(workload.database.commandMsPerSuccessfulSend).padEnd(9)} ${String(workload.server.eventLoopDelayMs?.mean).padEnd(7)} ${String(workload.server.eventLoopDelayMs?.p95).padEnd(7)} ${workload.server.memoryMb.rss}`
    );
  }
  console.log("[perf] Micro benchmarks:");
  for (const endpoint of result.microBenchmarks.endpoints) {
    console.log(
      `  ${endpoint.path.padEnd(28)} p50=${endpoint.latencyMs.p50}ms p95=${endpoint.latencyMs.p95}ms dbOps/req=${endpoint.databaseCommandsPerRequest}`
    );
  }
  console.log(
    `  auth concurrent ${result.microBenchmarks.authLookupConcurrent.totalRequests} req @ totalConcurrency=${result.microBenchmarks.authLookupConcurrent.totalConcurrency}: p50=${result.microBenchmarks.authLookupConcurrent.latencyMs.p50}ms p95=${result.microBenchmarks.authLookupConcurrent.latencyMs.p95}ms dbOps/req=${result.microBenchmarks.authLookupConcurrent.databaseCommandsPerRequest}`
  );
}

let activeTracker = null;

async function main() {
  const benchmarkStartedAt = performance.now();
  const result = {
    schemaVersion: 1,
    label: options.label,
    generatedAt: new Date().toISOString(),
    environment: {
      node: process.version,
      platform: `${os.type()} ${os.release()} ${os.arch()}`,
      cpuModel: os.cpus()[0]?.model || "unknown",
      logicalCpus: os.cpus().length,
      totalMemoryMb: round(os.totalmem() / 1024 / 1024, 0),
      // Never record an absolute local workspace path (which can contain a
      // username) in committed benchmark evidence.
      backendDir: "<local-workspace>/Backend",
    },
    methodology: {
      workloadModes: {
        sequential: "One in-flight request at a time across all planned messages (unloaded latency / single-connection ceiling).",
        sustained: "One closed-loop worker per user; each user sends its messages one after another, so concurrency = user count.",
        burst: "Every message request is fired simultaneously (concurrency = users * messages per user), matching the original load-test pattern.",
      },
      latencyPercentiles: "Nearest-rank over client-observed HTTP request durations (node:http request start until response body consumed) through a persistent keep-alive Agent, including failures.",
      throughput: "Successful send responses divided by the send-phase wall time (from first request start until all send requests settle).",
      deliveryCorrectness: "Every expected recipient socket event is deduplicated by clientMessageId and checked for sender/receiver/message match; sender tabs also receive an echo event by design.",
      databaseMetrics: "MongoDB driver command monitoring (commandStarted/Succeeded) on the app's connection, excluding admin/heartbeat/metadata commands; includes network + pool wait + server time as observed by the driver.",
      poolMetrics: "Driver connection-pool events; checkout wait time is FIFO-approximated.",
      httpClientConnectionPool: "All HTTP requests use one persistent node:http keep-alive Agent. Before each measured window, concurrency-many /healthz requests pre-open the TCP connections (retried until settled) and the server metrics window is then reset, so warm-up connections are excluded from throughput, latency, DB and server metrics.",
      eventLoopDelay: "perf_hooks.monitorEventLoopDelay histogram (10ms resolution) active only during each measured window.",
      rateLimiting: "Benchmark server runs with NODE_ENV=production and RATE_LIMIT_DISABLED=true so high-volume benchmark traffic is not throttled (existing project load-test convention); rate-limit behavior is covered by functional tests.",
    },
    serverConfig: null,
    socketConnect: null,
    workloads: [],
    microBenchmarks: null,
    profiling: null,
    limitations: [],
  };
  console.log(`[perf] run=${RUN_TOKEN} users=[${userSizes.join(",")}] messages/user=${messagesPerUser} modes=[${modes.join(",")}]`);

  const mongo = await MongoMemoryServer.create({ instance: { dbName: PERF_DB } });
  const mongoUri = mongo.getUri(PERF_DB);
  let child = null;
  let verifyConnection = null;
  const sockets = [];
  let users = [];

  try {
    const port = await getFreePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    const childEnv = {
      NODE_ENV: "production",
      PORT: String(port),
      CLIENT_ORIGIN: baseUrl,
      TRUST_PROXY: "false",
      MONGODB_URI: mongoUri,
      MONGODB_SERVER_SELECTION_TIMEOUT_MS: "5000",
      JWT_TOKEN: randomBytes(48).toString("hex"),
      RATE_LIMIT_DISABLED: "true",
      PERF_INSTRUMENT: "1",
    };
    if (options.cpuProfile) {
      childEnv.PERF_CPU_PROFILE_FILE = path.resolve(process.cwd(), options.cpuProfile);
    }
    let poolOverride = null;
    if (options.pool) {
      const parts = options.pool.split(",").map((value) => Number.parseInt(value.trim(), 10));
      if (parts.length !== 3 || parts.some((value) => !Number.isInteger(value))) {
        throw new Error("--pool must be maxPoolSize,minPoolSize,maxConnecting");
      }
      poolOverride = { maxPoolSize: parts[0], minPoolSize: parts[1], maxConnecting: parts[2] };
      childEnv.MONGODB_MAX_POOL_SIZE = String(parts[0]);
      childEnv.MONGODB_MIN_POOL_SIZE = String(parts[1]);
      childEnv.MONGODB_MAX_CONNECTING = String(parts[2]);
    }

    verifyConnection = await mongoose.createConnection(mongoUri).asPromise();
    const mongoInfo = await verifyConnection.db.admin().serverInfo();
    result.environment.mongoVersion = mongoInfo.version;
    result.environment.mongoStorageEngine = mongoInfo.storageEngine?.name || null;

    child = await startPerfServer(childEnv);
    result.serverConfig = await (await fetch(`${baseUrl}/__perf/config`)).json();
    if (poolOverride) {
      result.serverConfig.requestedPoolOverride = poolOverride;
    }
    console.log(
      `[perf] server ready on ${baseUrl}; mongod ${mongoInfo.version} (${result.environment.mongoStorageEngine}); rateLimitEnabled=${result.serverConfig.rateLimitEnabled}; pool=${result.serverConfig.maxPoolSize}/${result.serverConfig.minPoolSize}/${result.serverConfig.maxConnecting}`
    );

    const verifyCollection = verifyConnection.collection("messages");

    // 1. Register users sequentially.
    const setupStartedAt = performance.now();
    const maxUsers = Math.max(...userSizes);
    for (let index = 0; index < maxUsers; index += 1) {
      const jar = {};
      const csrf = await apiRequest(baseUrl, jar, "/api/user/csrf");
      if (csrf.status !== 200) throw new Error(`csrf failed (${csrf.status})`);
      const email = `perf-${RUN_TOKEN}-${index}@example.com`;
      const signup = await apiRequest(baseUrl, jar, "/api/user/signup", {
        method: "POST",
        body: {
          fullname: `Perf User ${index}`,
          email,
          password: BENCH_PASSWORD,
          confirmPassword: BENCH_PASSWORD,
        },
      });
      if (signup.status !== 201) {
        throw new Error(`signup failed (${signup.status}): ${JSON.stringify(signup.data)}`);
      }
      users.push({ index, id: String(signup.data.user._id), email, jar });
    }
    result.setupMs = round(performance.now() - setupStartedAt, 1);
    console.log(`[perf] signup complete: ${users.length} users in ${result.setupMs}ms`);

    // 2. Measure Socket.IO handshake for all users concurrently.
    const resetBeforeSockets = await fetch(`${baseUrl}/__perf/reset`, { method: "POST" });
    if (resetBeforeSockets.status !== 200) throw new Error("perf reset failed");
    const connectStartedAt = performance.now();
    const connectResults = await Promise.all(
      users.map((user) =>
        connectOneSocket(baseUrl, user, (eventUser, payload, arrivedAt) => {
          activeTracker?.onSocketEvent(eventUser, payload, arrivedAt);
        })
      )
    );
    const connectWallMs = performance.now() - connectStartedAt;
    for (let index = 0; index < users.length; index += 1) {
      users[index].socket = connectResults[index].socket;
      sockets.push(connectResults[index].socket);
    }
    // Let asynchronous presence/pending-delivery work triggered by connection settle.
    await delay(800);
    const socketConnectStats = await (await fetch(`${baseUrl}/__perf/stats`)).json();
    result.socketConnect = {
      users: users.length,
      wallMs: round(connectWallMs, 1),
      latencyMs: summarize(connectResults.map((item) => item.connectMs)),
      database: {
        totalCommands: socketConnectStats.db.totalCommands,
        commandsPerSocket: round(socketConnectStats.db.totalCommands / users.length, 2),
        totalCommandMs: socketConnectStats.db.totalCommandMs,
        byCommand: socketConnectStats.db.byCommand,
      },
      pool: {
        maxConcurrentCheckedOut: socketConnectStats.pool.maxConcurrentCheckedOut,
        checkoutWaitMs: socketConnectStats.pool.checkoutWaitMs,
      },
      server: {
        eventLoopDelayMs: socketConnectStats.eventLoopDelayMs,
        cpu: socketConnectStats.cpu,
        memoryMb: socketConnectStats.memoryMb,
      },
    };
    console.log(
      `[perf] sockets connected: ${sockets.length} in ${result.socketConnect.wallMs}ms (p50=${result.socketConnect.latencyMs.p50}ms p95=${result.socketConnect.latencyMs.p95}ms; dbOps/socket=${result.socketConnect.database.commandsPerSocket})`
    );

    // 3. Message workloads.
    if (options.cpuProfile) {
      const started = await fetch(`${baseUrl}/__perf/profile/start`, { method: "POST" });
      if (started.status !== 200) throw new Error("failed to start CPU profile");
    }
    let runCounter = 0;
    for (const userCount of userSizes) {
      const activeUsers = users.slice(0, userCount);
      for (const mode of modes) {
        runCounter += 1;
        const runId = `r${runCounter}`;
        const workload = await runWorkload({
          baseUrl,
          users: activeUsers,
          sockets: activeUsers.map((user) => user.socket),
          mode,
          messages: messagesPerUser,
          runId,
          verifyCollection,
        });
        result.workloads.push(workload);
        if (workload.errorSamples.length > 0) {
          console.log(`[perf] error samples: ${JSON.stringify(workload.errorSamples.slice(0, 3))}`);
        }
        console.log(
          `[perf] ${mode.padEnd(10)} users=${String(userCount).padEnd(2)} req=${String(workload.messagesRequested).padEnd(3)} ok=${String(workload.sendSuccesses).padEnd(3)} err%=${String(workload.errorRatePercent).padEnd(5)} throughput=${workload.throughputMessagesPerSecond}/s p50=${workload.latencyMs.p50}ms p95=${workload.latencyMs.p95}ms dbOps/msg=${workload.database.commandsPerSuccessfulSend} delivered=${workload.delivery.deliveredExactlyOnce}/${workload.delivery.expectedRecipientDeliveries} persisted=${workload.persistence.messagesPersisted}`
        );
      }
    }

    // 4. Unloaded endpoint / middleware measurements after data exists.
    if (options.cpuProfile) {
      const stopped = await fetch(`${baseUrl}/__perf/profile/stop`, { method: "POST" });
      const body = await stopped.json();
      result.cpuProfileFile = body.saved ? options.cpuProfile : null;
      console.log(`[perf] CPU profile saved: ${result.cpuProfileFile}`);
    }
    await delay(300);
    const probeJar = users[0].jar;
    const rawHttpFloor = await measureRawNodeHttpFloor();
    const endpoints = [];
    for (const urlPath of [
      "/healthz",
      "/readyz",
      "/api/user/csrf",
      "/api/user/me",
      "/api/user/allusers",
      "/api/message/conversations",
      "/api/message/unread",
    ]) {
      endpoints.push(await measureEndpoint({ baseUrl, jar: probeJar, urlPath }));
    }
    const authLookupConcurrent = await measureAuthConcurrency({ baseUrl, jar: probeJar });
    result.microBenchmarks = { rawHttpFloor, endpoints, authLookupConcurrent };

    // 5. Separate MongoDB server-side profiler pass (not part of latency numbers).
    const profilerUsers = users.slice(0, Math.min(10, users.length));
    const profilerClient = await fetch(`${baseUrl}/__perf/config`); // keep connection warm, ignored
    await profilerClient.text();
    const profileStart = new Date();
    await verifyConnection.db.command({ profile: 2 });
    let profiledRequests = 0;
    const profiledRunId = "profile";
    const profiledPlan = buildPlannedSends(profilerUsers, 5, profiledRunId, "perf-profile-");
    const profiledStartedAt = performance.now();
    await Promise.all(
      profilerUsers.map(async (user) => {
        const list = profiledPlan.filter((send) => send.sender.id === user.id);
        for (const send of list) {
          const resultSend = await apiRequest(baseUrl, user.jar, `/api/message/send/${send.receiver.id}`, {
            method: "POST",
            body: { message: send.message, clientMessageId: send.clientMessageId },
          });
          if (resultSend.status === 201) profiledRequests += 1;
        }
      })
    );
    const profiledElapsedMs = performance.now() - profiledStartedAt;
    await delay(200);
    await verifyConnection.db.command({ profile: 0 });
    const profileRows = await verifyConnection.db
      .collection("system.profile")
      .aggregate([
        {
          $match: {
            ts: { $gte: profileStart },
            ns: { $regex: `^${PERF_DB}\\.(?!system\\.profile)` },
          },
        },
        {
          $group: {
            _id: { ns: "$ns", op: "$op" },
            count: { $sum: 1 },
            totalMillis: { $sum: "$millis" },
            avgMillis: { $avg: "$millis" },
            maxMillis: { $max: "$millis" },
          },
        },
        { $sort: { count: -1 } },
      ])
      .toArray();
    await verifyConnection.collection("system.profile").drop().catch(() => {});
    result.profiling = {
      description:
        "Separate pass with MongoDB profiler level 2 enabled on the disposable benchmark database; not part of the latency measurements. Server-side millis resolution is 1ms.",
      users: profilerUsers.length,
      mode: "sustained",
      messagesPerUser: 5,
      sendSuccesses: profiledRequests,
      sendElapsedMs: round(profiledElapsedMs, 1),
      operations: profileRows.map((row) => ({
        namespace: row._id.ns,
        op: row._id.op,
        count: row.count,
        totalServerMillis: row.totalMillis,
        avgServerMillis: round(row.avgMillis, 3),
        maxServerMillis: row.maxMillis,
      })),
    };

    result.limitations = [
      "Single-machine loopback benchmark: client, backend child process and mongod share the same CPU/RAM/disk.",
      "Rate limiting is disabled for the benchmark run (RATE_LIMIT_DISABLED=true, NODE_ENV=production); rate-limit enforcement is covered by functional tests instead.",
      "mongodb-memory-server runs a standalone mongod (no replica set): writes use the driver default write concern for standalone (w:1); replica-set majority acknowledgement latency is not represented.",
      "Latency numbers include client-side node:http/JSON overhead; they represent end-to-end client-observed latency, not isolated server processing time.",
      "HTTP requests use a pre-warmed persistent keep-alive connection pool. This avoids a Windows loopback SYN-backlog/port-allocation artifact seen when hundreds of new sockets are created in the same instant (ECONNREFUSED on a bare Node HTTP server), and it favors throughput versus each request opening a fresh TCP connection.",
      "Burst mode holds messagesPerUser*users known requests open at once through the pre-opened pool (concurrency = users * messages per user); the effective send concurrency during ramp-up is not separately throttled or rate-limited on the client.",
      "Benchmark instrumentation adds overhead: MongoDB command monitoring events, pool listeners, and the 10ms event-loop-delay histogram run inside the measured backend process, so absolute CPU numbers include instrumentation and throughput is a conservative lower bound.",
      "Conversations are created on first use per sender/receiver pair and then cached in process by the bounded conversationId cache; the 5-user, 10-user and 25-user runs warm pairs used by later larger runs. First-contact cold-path cost is therefore measured mainly in the smallest user run and is noted separately from steady-state sends.",
      "The raw Node HTTP floor is measured inside the harness process using global fetch and only serves as a sanity bound; it is not directly comparable one-to-one with the pre-warmed raw node:http agent used for application latency.",
      "Several earlier exploratory runs under the same Windows host hit loopback ECONNREFUSED at 500 simultaneous new connections with a bare Node server as well as the app; those artifacts were diagnosed separately and are not part of the final before/after numbers.",
      "Results are specific to this machine, OS, Node version and mongod version; compare before/after on the same machine.",
    ];
    result.totalDurationMs = round(performance.now() - benchmarkStartedAt, 1);

    if (options.out) {
      const outPath = path.resolve(process.cwd(), options.out);
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, `${JSON.stringify(result, null, 2)}\n`, "utf8");
      console.log(`[perf] wrote ${outPath}`);
    }
    printSummary(result);

    const incorrect =
      result.workloads.some(
        (workload) =>
          workload.sendFailures > 0 ||
          workload.unexpectedDuplicateResponses > 0 ||
          workload.persistence.messagesPersisted !== workload.sendSuccesses ||
          workload.delivery.deliveredExactlyOnce !== workload.delivery.expectedRecipientDeliveries
      );
    if (incorrect) {
      console.error("[perf] one or more correctness assertions failed; see JSON output");
      process.exitCode = 1;
    }
  } finally {
    activeTracker = null;
    for (const socket of sockets) {
      socket.removeAllListeners();
      socket.disconnect();
    }
    if (verifyConnection) await verifyConnection.close().catch(() => {});
    await stopChild(child);
    await mongo.stop().catch(() => {});
  }
}

main().catch((error) => {
  console.error(`[perf] failed: ${error?.stack || error}`);
  process.exit(1);
});
