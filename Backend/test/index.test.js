import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { MongoMemoryServer } from "mongodb-memory-server";
import { TEST_JWT_SECRET } from "./helpers.js";

const INDEX_PATH = fileURLToPath(new URL("../index.js", import.meta.url));

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function runIndex(env, timeoutMs = 30000) {
  const child = spawn(process.execPath, [INDEX_PATH], {
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => {
    stdout += chunk.toString();
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk.toString();
  });
  const exitPromise = new Promise((resolve) => {
    child.on("exit", (code, signal) => resolve({ code, signal }));
  });
  const timer = setTimeout(() => child.kill(), timeoutMs);
  return {
    child,
    exit: async () => {
      const result = await exitPromise;
      clearTimeout(timer);
      return result;
    },
    output: () => ({ stdout, stderr }),
  };
}

// Startup can be slow on cold filesystems (e.g. Windows antivirus/OneDrive
// scanning node_modules), so allow up to 20 s for the child HTTP server.
async function waitForHttp(url, attempts = 200) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const response = await fetch(url);
      if (response.ok) return response;
    } catch {
      // server not listening yet
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

test("node index.js exits safely with redacted logs when configuration is invalid", async () => {
  const secretValue = "SECRET_VALUE_THAT_MUST_NOT_BE_LOGGED_1234567890";
  const run = runIndex({
    NODE_ENV: "test",
    PORT: "5002",
    MONGODB_URI: "",
    JWT_TOKEN: secretValue,
    CLIENT_ORIGIN: "http://localhost:3001",
  });
  const result = await run.exit();
  const { stdout, stderr } = run.output();
  assert.equal(result.code, 1);
  assert.match(stderr, /"event":"startup_failed"/);
  assert.match(stderr, /"stage":"config"/);
  assert.match(stderr, /"name":"ConfigError"/);
  assert.equal((stdout + stderr).includes(secretValue), false);
});

test("node index.js awaits MongoDB before listening and fails safely when it is unreachable", async () => {
  const run = runIndex({
    NODE_ENV: "test",
    PORT: String(await getFreePort()),
    MONGODB_URI: "mongodb://127.0.0.1:1/unreachable",
    JWT_TOKEN: TEST_JWT_SECRET,
    CLIENT_ORIGIN: "http://localhost:3001",
    MONGODB_SERVER_SELECTION_TIMEOUT_MS: "250",
  });
  const result = await run.exit();
  const { stdout, stderr } = run.output();
  assert.equal(result.code, 1);
  assert.match(stderr, /"event":"startup_failed"/);
  assert.match(stderr, /"stage":"database"/);
  assert.equal(stdout.includes("server_started"), false);
  assert.equal((stdout + stderr).includes("mongodb://127.0.0.1:1"), false);
  assert.equal((stdout + stderr).includes(TEST_JWT_SECRET), false);
});

test("node index.js starts after connecting, serves liveness/readiness, and skips dotenv in test mode", async () => {
  const mongod = await MongoMemoryServer.create();
  const port = await getFreePort();
  let run;
  try {
    run = runIndex({
      NODE_ENV: "test",
      PORT: String(port),
      MONGODB_URI: mongod.getUri("startup_test"),
      JWT_TOKEN: TEST_JWT_SECRET,
      CLIENT_ORIGIN: "http://localhost:3001",
      MONGODB_SERVER_SELECTION_TIMEOUT_MS: "5000",
    });

    const health = await waitForHttp(`http://127.0.0.1:${port}/healthz`);
    assert.equal(health.status, 200);
    const ready = await waitForHttp(`http://127.0.0.1:${port}/readyz`);
    assert.equal(ready.status, 200);
    assert.deepEqual(await ready.json(), { status: "ready" });

    const logs = run.output();
    assert.match(logs.stdout, /"event":"database_connected"/);
    assert.match(logs.stdout, /"event":"server_started"/);
    assert.match(logs.stdout, /"serveFrontend":false/);
    assert.equal((logs.stdout + logs.stderr).includes(TEST_JWT_SECRET), false);
  } finally {
    if (run) {
      run.child.kill();
      await run.exit();
    }
    await mongod.stop();
  }
});

test("node index.js fails safely at startup when SERVE_FRONTEND points at a missing build", async () => {
  const mongod = await MongoMemoryServer.create();
  const missingDir = path.join(os.tmpdir(), `chatapp-index-missing-${Date.now()}`);
  try {
    const run = runIndex({
      NODE_ENV: "test",
      PORT: String(await getFreePort()),
      MONGODB_URI: mongod.getUri("startup_missing_frontend"),
      JWT_TOKEN: TEST_JWT_SECRET,
      CLIENT_ORIGIN: "http://localhost:3001",
      SERVE_FRONTEND: "true",
      FRONTEND_DIST_PATH: missingDir,
    });
    const result = await run.exit();
    const { stdout, stderr } = run.output();
    assert.equal(result.code, 1);
    assert.match(stderr, /"event":"startup_failed"/);
    assert.match(stderr, /"stage":"frontend"/);
    assert.match(stderr, /"name":"ConfigError"/);
    // Logger summarizes errors to name/code/status only (never paths or values).
    assert.equal(stderr.includes("SERVE_FRONTEND"), false);
    assert.equal(stdout.includes("server_started"), false);
    assert.equal((stdout + stderr).includes(missingDir), false);
    assert.equal((stdout + stderr).includes(TEST_JWT_SECRET), false);
  } finally {
    await mongod.stop();
  }
});

test("node index.js serves the built SPA and JSON API 404s on one port when SERVE_FRONTEND=true", async () => {
  const mongod = await MongoMemoryServer.create();
  const port = await getFreePort();
  const distDir = fs.mkdtempSync(path.join(os.tmpdir(), "chatapp-index-dist-"));
  fs.mkdirSync(path.join(distDir, "assets"), { recursive: true });
  fs.writeFileSync(path.join(distDir, "index.html"), '<!doctype html><html><body><div id="root">single-service build</div></body></html>');
  fs.writeFileSync(path.join(distDir, "assets", "index-test.js"), "console.log('single service');\n");
  let run;
  try {
    run = runIndex({
      NODE_ENV: "test",
      PORT: String(port),
      MONGODB_URI: mongod.getUri("startup_frontend"),
      JWT_TOKEN: TEST_JWT_SECRET,
      CLIENT_ORIGIN: "http://localhost:3001",
      SERVE_FRONTEND: "true",
      FRONTEND_DIST_PATH: distDir,
    });

    const health = await waitForHttp(`http://127.0.0.1:${port}/healthz`);
    assert.equal(health.status, 200);
    const ready = await waitForHttp(`http://127.0.0.1:${port}/readyz`);
    assert.equal(ready.status, 200);

    const root = await waitForHttp(`http://127.0.0.1:${port}/`);
    assert.match(await root.text(), /single-service build/);
    assert.equal(root.headers.get("cache-control"), "no-cache");
    assert.match(root.headers.get("content-security-policy") || "", /default-src 'self'/);

    const deepLink = await waitForHttp(`http://127.0.0.1:${port}/chat/demo`);
    assert.match(await deepLink.text(), /single-service build/);

    const asset = await waitForHttp(`http://127.0.0.1:${port}/assets/index-test.js`);
    assert.equal(asset.headers.get("cache-control"), "public, max-age=31536000, immutable");

    const apiMissing = await fetch(`http://127.0.0.1:${port}/api/does-not-exist`, { headers: { Accept: "text/html" } });
    assert.equal(apiMissing.status, 404);
    assert.deepEqual(await apiMissing.json(), { error: "Route not found", code: "ROUTE_NOT_FOUND" });

    const logs = run.output();
    assert.match(logs.stdout, /"event":"server_started"/);
    assert.match(logs.stdout, /"serveFrontend":true/);
    assert.equal((logs.stdout + logs.stderr).includes(TEST_JWT_SECRET), false);
  } finally {
    if (run) {
      run.child.kill();
      await run.exit();
    }
    fs.rmSync(distDir, { recursive: true, force: true });
    await mongod.stop();
  }
});
