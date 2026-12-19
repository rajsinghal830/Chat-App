// Disposable benchmark server used ONLY by scripts/perf-benchmark.js.
//
// It boots the real ChatApp app (same middleware, routes, controllers, models
// and Socket.IO server) against an isolated, disposable MongoDB instance and
// adds read-only loopback instrumentation endpoints under /__perf/*. Nothing
// here is loaded by the production entrypoint (index.js).
import http from "node:http";
import process from "node:process";
import fs from "node:fs";
import path from "node:path";
import inspector from "node:inspector";
import { monitorEventLoopDelay } from "node:perf_hooks";
import mongoose from "mongoose";
import { getConfig } from "../config/env.js";
import { connectDatabase } from "../config/db.js";
import { createApp } from "../app.js";
import { createSocketServer, closeSocketServer } from "../SocketIO/server.js";

const IGNORED_COMMANDS = new Set([
  "hello",
  "isMaster",
  "ismaster",
  "ping",
  "buildInfo",
  "saslStart",
  "saslContinue",
  "getParameter",
  "createIndexes",
  "listIndexes",
  "listCollections",
  "collStats",
  "drop",
  "dropDatabase",
  "killCursors",
  "killSessions",
  "endSessions",
  "refreshSessions",
  "whatsmyuri",
  "getLastError",
  "connectionStatus",
  "hostInfo",
  "getCmdLineOpts",
]);

function round(value, digits = 2) {
  if (!Number.isFinite(value)) return null;
  return Number(value.toFixed(digits));
}

function summarizeSamples(samples) {
  if (samples.length === 0) return { count: 0, min: null, mean: null, p50: null, p95: null, max: null };
  const sorted = [...samples].sort((a, b) => a - b);
  const pick = (q) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))];
  return {
    count: sorted.length,
    min: round(sorted[0]),
    mean: round(sorted.reduce((sum, value) => sum + value, 0) / sorted.length),
    p50: round(pick(0.5)),
    p95: round(pick(0.95)),
    max: round(sorted[sorted.length - 1]),
  };
}

async function main() {
  if (process.env.PERF_INSTRUMENT !== "1") {
    throw new Error("perf-server.js is a benchmark-only entrypoint (set PERF_INSTRUMENT=1)");
  }

  const config = getConfig();
  const logger = { info() {}, warn() {}, error() {}, debug() {} };

  await connectDatabase(config, { monitorCommands: true });
  const User = (await import("../models/user.model.js")).default;
  const Session = (await import("../models/session.model.js")).default;
  const Conversation = (await import("../models/conversation.model.js")).default;
  const Message = (await import("../models/message.model.js")).default;
  await Promise.all([User.init(), Session.init(), Conversation.init(), Message.init()]);

  const client = mongoose.connection.getClient();
  const dbName = mongoose.connection.name;
  const elHist = monitorEventLoopDelay({ resolution: 10 });
  let elEnabled = false;

  const pool = {
    connectionCreated: 0,
    connectionClosed: 0,
    connectionCheckOutStarted: 0,
    connectionCheckOutFailed: 0,
    connectionCheckedOut: 0,
    connectionCheckedIn: 0,
    liveCheckedOut: 0,
    maxCheckedOut: 0,
    waitSamplesMs: [],
  };
  const checkoutQueue = [];

  const resetWindow = () => {
    for (const key of [
      "connectionCreated",
      "connectionClosed",
      "connectionCheckOutStarted",
      "connectionCheckOutFailed",
      "connectionCheckedOut",
      "connectionCheckedIn",
    ]) {
      pool[key] = 0;
    }
    pool.maxCheckedOut = pool.liveCheckedOut;
    pool.waitSamplesMs = [];
    checkoutQueue.length = 0;

    const now = performance.now();
    stats.resetAt = now;
    stats.cpuBase = process.cpuUsage();
    stats.startedAt = new Date();
    stats.commands = new Map();
    stats.inflight.clear();
    stats.outstanding = 0;
    stats.maxOutstanding = 0;
    stats.failed = 0;
    stats.cpuBaseMem = process.memoryUsage();
    if (!elEnabled) {
      elHist.enable();
      elEnabled = true;
    }
    elHist.reset();
  };

  const stats = {
    resetAt: performance.now(),
    cpuBase: process.cpuUsage(),
    startedAt: new Date(),
    commands: new Map(),
    inflight: new Map(),
    outstanding: 0,
    maxOutstanding: 0,
    failed: 0,
    cpuBaseMem: process.memoryUsage(),
  };
  resetWindow();

  client.on("connectionCreated", () => {
    pool.connectionCreated += 1;
  });
  client.on("connectionClosed", () => {
    pool.connectionClosed += 1;
  });
  client.on("connectionCheckOutStarted", () => {
    pool.connectionCheckOutStarted += 1;
    checkoutQueue.push(performance.now());
  });
  client.on("connectionCheckOutFailed", () => {
    pool.connectionCheckOutFailed += 1;
    if (checkoutQueue.length > 0) checkoutQueue.shift();
  });
  client.on("connectionCheckedOut", () => {
    pool.connectionCheckedOut += 1;
    const started = checkoutQueue.shift();
    if (started !== undefined) pool.waitSamplesMs.push(performance.now() - started);
    pool.liveCheckedOut += 1;
    if (pool.liveCheckedOut > pool.maxCheckedOut) pool.maxCheckedOut = pool.liveCheckedOut;
  });
  client.on("connectionCheckedIn", () => {
    pool.connectionCheckedIn += 1;
    pool.liveCheckedOut = Math.max(0, pool.liveCheckedOut - 1);
  });

  client.on("commandStarted", (event) => {
    if (event.databaseName !== dbName || IGNORED_COMMANDS.has(event.commandName)) return;
    stats.inflight.set(event.requestId, { name: event.commandName, started: performance.now() });
    stats.outstanding += 1;
    if (stats.outstanding > stats.maxOutstanding) stats.maxOutstanding = stats.outstanding;
  });

  const finishCommand = (event, failed) => {
    const entry = stats.inflight.get(event.requestId);
    if (!entry) return;
    stats.inflight.delete(event.requestId);
    stats.outstanding = Math.max(0, stats.outstanding - 1);
    const durationMs = performance.now() - entry.started;
    let bucket = stats.commands.get(entry.name);
    if (!bucket) {
      bucket = { count: 0, totalMs: 0, maxMs: 0, failures: 0 };
      stats.commands.set(entry.name, bucket);
    }
    bucket.count += 1;
    bucket.totalMs += durationMs;
    if (durationMs > bucket.maxMs) bucket.maxMs = durationMs;
    if (failed) {
      bucket.failures += 1;
      stats.failed += 1;
    }
  };
  client.on("commandSucceeded", (event) => finishCommand(event, false));
  client.on("commandFailed", (event) => finishCommand(event, true));

  function readWindow() {
    const now = performance.now();
    if (elEnabled) {
      elHist.disable();
      elEnabled = false;
    }
    const elMeanNs = elHist.mean;
    // An empty histogram reports the maximum safe integer; treat as null.
    const elEmpty = !Number.isFinite(elMeanNs) || elMeanNs > 1e15;
    const cpu = process.cpuUsage(stats.cpuBase);
    const mem = process.memoryUsage();

    const byName = {};
    let totalOps = 0;
    let totalMs = 0;
    let totalFailures = 0;
    for (const [name, bucket] of [...stats.commands.entries()].sort((a, b) => b[1].count - a[1].count)) {
      totalOps += bucket.count;
      totalMs += bucket.totalMs;
      totalFailures += bucket.failures;
      byName[name] = {
        count: bucket.count,
        totalMs: round(bucket.totalMs, 1),
        avgMs: round(bucket.totalMs / bucket.count, 3),
        maxMs: round(bucket.maxMs, 2),
        failures: bucket.failures,
      };
    }

    return {
      windowMs: round(now - stats.resetAt, 1),
      sampledAt: new Date().toISOString(),
      db: {
        totalCommands: totalOps,
        totalCommandMs: round(totalMs, 1),
        totalCommandFailures: totalFailures,
        maxConcurrentCommands: stats.maxOutstanding,
        byCommand: byName,
      },
      pool: {
        maxPoolSize: config.mongodbMaxPoolSize,
        minPoolSize: config.mongodbMinPoolSize,
        maxConnecting: config.mongodbMaxConnecting,
        connectionCreated: pool.connectionCreated,
        connectionClosed: pool.connectionClosed,
        connectionCheckOutStarted: pool.connectionCheckOutStarted,
        connectionCheckedOut: pool.connectionCheckedOut,
        connectionCheckedIn: pool.connectionCheckedIn,
        connectionCheckOutFailed: pool.connectionCheckOutFailed,
        maxConcurrentCheckedOut: pool.maxCheckedOut,
        currentCheckedOut: pool.liveCheckedOut,
        checkoutWaitMs: summarizeSamples(pool.waitSamplesMs),
      },
      eventLoopDelayMs: elEmpty
        ? null
        : {
            mean: round(elHist.mean / 1e6, 3),
            p50: round(elHist.percentile(50) / 1e6, 3),
            p95: round(elHist.percentile(95) / 1e6, 3),
            p99: round(elHist.percentile(99) / 1e6, 3),
            max: round(elHist.max / 1e6, 3),
          },
      cpu: {
        userMs: round(cpu.user / 1000, 1),
        systemMs: round(cpu.system / 1000, 1),
        totalMs: round((cpu.user + cpu.system) / 1000, 1),
        utilizationPercentOfOneCore: round(((cpu.user + cpu.system) / 1000 / (now - stats.resetAt)) * 100, 1),
      },
      memoryMb: {
        rss: round(mem.rss / 1024 / 1024, 1),
        heapUsed: round(mem.heapUsed / 1024 / 1024, 1),
        heapTotal: round(mem.heapTotal / 1024 / 1024, 1),
        rssDelta: round((mem.rss - stats.cpuBaseMem.rss) / 1024 / 1024, 1),
      },
    };
  }

  const app = createApp({ config, logger });

  // Optional CPU profiling controlled by perf-benchmark.js (--cpu-profile=file).
  let profileSession = null;
  function startProfile() {
    if (profileSession) return;
    profileSession = new inspector.Session();
    profileSession.connect();
    profileSession.post("Profiler.enable", () => {
      profileSession.post("Profiler.start");
    });
  }
  function stopProfile() {
    if (!profileSession) return Promise.resolve(false);
    const session = profileSession;
    profileSession = null;
    return new Promise((resolve) => {
      session.post("Profiler.stop", (error, result) => {
        try {
          session.disconnect();
        } catch {
          // ignore
        }
        if (error || !result?.profile) return resolve(false);
        const file = process.env.PERF_CPU_PROFILE_FILE;
        if (file) {
          fs.mkdirSync(path.dirname(file), { recursive: true });
          fs.writeFileSync(file, JSON.stringify(result.profile), "utf8");
        }
        resolve(true);
      });
    });
  }

  const httpServer = http.createServer((req, res) => {
    if (req.url && req.url.startsWith("/__perf/")) {
      if (req.url === "/__perf/profile/start" && req.method === "POST") {
        startProfile();
        res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
        res.end(JSON.stringify({ profiling: true }));
        return;
      }
      if (req.url === "/__perf/profile/stop" && req.method === "POST") {
        void stopProfile().then((saved) => {
          res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
          res.end(JSON.stringify({ saved }));
        });
        return;
      }
      if (req.url === "/__perf/reset" && req.method === "POST") {
        resetWindow();
        res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
        res.end(JSON.stringify({ reset: true }));
        return;
      }
      if (req.url === "/__perf/stats" && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
        res.end(JSON.stringify(readWindow()));
        return;
      }
      if (req.url === "/__perf/config" && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
        res.end(
          JSON.stringify({
            nodeEnv: config.nodeEnv,
            rateLimitEnabled: config.rateLimitEnabled,
            maxPoolSize: config.mongodbMaxPoolSize,
            minPoolSize: config.mongodbMinPoolSize,
            maxConnecting: config.mongodbMaxConnecting,
            node: process.version,
            mongoose: mongoose.version,
          })
        );
        return;
      }
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "UNKNOWN_PERF_ENDPOINT" }));
      return;
    }
    app(req, res);
  });
  const io = createSocketServer(httpServer, { config, logger, sessionCheckIntervalMs: 60 * 60 * 1000 });

  await new Promise((resolve, reject) => {
    httpServer.once("error", reject);
    // Benchmarks fire hundreds of concurrent client connections. Raise the
    // accept backlog above Node's 511 default so Windows does not refuse SYNs
    // during a burst (harness-only server; the production entrypoint is unchanged).
    httpServer.listen({ port: config.port, host: "127.0.0.1", backlog: 2048 }, () => {
      httpServer.off("error", reject);
      resolve();
    });
  });

  process.stdout.write(`PERF_SERVER_READY ${JSON.stringify({ port: httpServer.address().port })}\n`);

  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    try {
      await closeSocketServer(io);
    } catch {
      // ignore during benchmark teardown
    }
    try {
      if (httpServer.listening) await new Promise((resolve) => httpServer.close(resolve));
    } catch {
      // ignore
    }
    try {
      await mongoose.disconnect();
    } catch {
      // ignore
    }
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown());
  process.on("SIGINT", () => void shutdown());
}

main().catch((error) => {
  process.stderr.write(`PERF_SERVER_ERROR ${error?.stack || error}\n`);
  process.exit(1);
});
