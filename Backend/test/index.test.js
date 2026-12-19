import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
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

function runIndex(env, timeoutMs = 15000) {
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

async function waitForHttp(url, attempts = 60) {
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
    assert.equal((logs.stdout + logs.stderr).includes(TEST_JWT_SECRET), false);
  } finally {
    if (run) {
      run.child.kill();
      await run.exit();
    }
    await mongod.stop();
  }
});
