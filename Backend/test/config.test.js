import test from "node:test";
import assert from "node:assert/strict";
import { loadConfig, ConfigError } from "../config/env.js";
import { logger } from "../config/logger.js";
import {
  clearSessionCookieOptions,
  csrfCookieOptions,
  sessionCookieOptions,
  timingSafeEqualStrings,
} from "../lib/cookies.js";
import { decodeMessageCursor, encodeMessageCursor } from "../lib/cursor.js";

const BASE_ENV = {
  NODE_ENV: "development",
  PORT: "5002",
  MONGODB_URI: "mongodb://127.0.0.1:27017/chatapp_test",
  JWT_TOKEN: "a-valid-test-secret-that-is-long-enough-1234567890",
  CLIENT_ORIGIN: "http://localhost:3001",
  SESSION_TTL_DAYS: "7",
};

test("loadConfig applies safe development defaults and normalizes origins", () => {
  const config = loadConfig({
    MONGODB_URI: "mongodb://127.0.0.1:27017/chatapp_test",
    JWT_TOKEN: BASE_ENV.JWT_TOKEN,
    NODE_ENV: "development",
  });
  assert.equal(config.port, 5002);
  assert.deepEqual(config.origins, ["http://localhost:3001"]);
  assert.equal(config.sessionTtlDays, 7);
  assert.equal(config.sessionTtlMs, 7 * 24 * 60 * 60 * 1000);
  assert.equal(config.cookieName, "chatapp_session");
  assert.equal(config.csrfHeaderName, "x-csrf-token");
  assert.equal(config.rateLimitEnabled, true);
  assert.equal(config.serveFrontend, false);
  assert.equal(config.frontendDistPath, null);
  assert.equal(Object.isFrozen(config), true);

  const render = loadConfig({
    ...BASE_ENV,
    NODE_ENV: "production",
    CLIENT_ORIGIN: undefined,
    RENDER_EXTERNAL_URL: "https://chatapp-demo.onrender.com/",
  });
  assert.deepEqual(render.origins, ["https://chatapp-demo.onrender.com"]);

  const explicitOrigin = loadConfig({
    ...BASE_ENV,
    NODE_ENV: "production",
    CLIENT_ORIGIN: "https://chat.example.com",
    RENDER_EXTERNAL_URL: "https://chatapp-demo.onrender.com",
  });
  assert.deepEqual(explicitOrigin.origins, ["https://chat.example.com"]);

  const singleService = loadConfig({
    ...BASE_ENV,
    SERVE_FRONTEND: "true",
    FRONTEND_DIST_PATH: " /tmp/frontend-dist ",
    MONGODB_MAX_POOL_SIZE: "150",
    MONGODB_MIN_POOL_SIZE: "5",
    MONGODB_MAX_CONNECTING: "4",
  });
  assert.equal(singleService.serveFrontend, true);
  assert.equal(singleService.frontendDistPath, "/tmp/frontend-dist");
  assert.equal(singleService.mongodbMaxPoolSize, 150);
  assert.equal(singleService.mongodbMinPoolSize, 5);
  assert.equal(singleService.mongodbMaxConnecting, 4);

  const multiple = loadConfig({
    ...BASE_ENV,
    CLIENT_ORIGIN: "https://app.example.com/path, https://app.example.com, http://localhost:3001/",
  });
  assert.deepEqual(multiple.origins, ["https://app.example.com", "http://localhost:3001"]);

  const disabled = loadConfig({ ...BASE_ENV, RATE_LIMIT_DISABLED: "true" });
  assert.equal(disabled.rateLimitEnabled, false);
  const testing = loadConfig({ ...BASE_ENV, NODE_ENV: "test" });
  assert.equal(testing.rateLimitEnabled, false);
});

test("loadConfig rejects missing, placeholder, and malformed settings without echoing values", () => {
  const secretValue = "SUPER_SECRET_VALUE_SHOULD_NEVER_APPEAR_1234567890";
  const mongoValue = "postgres://user:MongoPasswordShouldNotLeak@example.com/db";

  const invalidCases = [
    [{ ...BASE_ENV, JWT_TOKEN: undefined }, "JWT_TOKEN"],
    [{ ...BASE_ENV, JWT_TOKEN: "short" }, "JWT_TOKEN"],
    [{ ...BASE_ENV, JWT_TOKEN: "replace-with-at-least-32-random-characters" }, "JWT_TOKEN"],
    [{ ...BASE_ENV, MONGODB_URI: undefined }, "MONGODB_URI"],
    [{ ...BASE_ENV, MONGODB_URI: mongoValue }, "MONGODB_URI"],
    [{ ...BASE_ENV, PORT: "70000" }, "PORT"],
    [{ ...BASE_ENV, PORT: "not-a-port" }, "PORT"],
    [{ ...BASE_ENV, CLIENT_ORIGIN: "ftp://example.com" }, "CLIENT_ORIGIN"],
    [{ ...BASE_ENV, CLIENT_ORIGIN: "not a url" }, "CLIENT_ORIGIN"],
    [{ ...BASE_ENV, SESSION_TTL_DAYS: "0" }, "SESSION_TTL_DAYS"],
    [{ ...BASE_ENV, SESSION_TTL_DAYS: "31" }, "SESSION_TTL_DAYS"],
    [{ ...BASE_ENV, MONGODB_SERVER_SELECTION_TIMEOUT_MS: "10" }, "MONGODB_SERVER_SELECTION_TIMEOUT_MS"],
    [{ ...BASE_ENV, MONGODB_MAX_POOL_SIZE: "0" }, "MONGODB_MAX_POOL_SIZE"],
    [{ ...BASE_ENV, MONGODB_MAX_POOL_SIZE: "201" }, "MONGODB_MAX_POOL_SIZE"],
    [{ ...BASE_ENV, MONGODB_MIN_POOL_SIZE: "101" }, "MONGODB_MIN_POOL_SIZE"],
    [{ ...BASE_ENV, MONGODB_MAX_POOL_SIZE: "10", MONGODB_MIN_POOL_SIZE: "11" }, "MONGODB_MIN_POOL_SIZE"],
    [{ ...BASE_ENV, MONGODB_MAX_CONNECTING: "0" }, "MONGODB_MAX_CONNECTING"],
    [{ ...BASE_ENV, MONGODB_MAX_CONNECTING: "101" }, "MONGODB_MAX_CONNECTING"],
    [{ ...BASE_ENV, NODE_ENV: "production", CLIENT_ORIGIN: "" }, "CLIENT_ORIGIN"],
    [{ ...BASE_ENV, NODE_ENV: "production", CLIENT_ORIGIN: undefined, RENDER_EXTERNAL_URL: "not a url" }, "CLIENT_ORIGIN"],
  ];

  for (const [env, expectedSetting] of invalidCases) {
    assert.throws(
      () => loadConfig(env),
      (error) => {
        assert.ok(error instanceof ConfigError);
        assert.match(error.message, new RegExp(expectedSetting));
        assert.equal(error.message.includes("SUPER_SECRET_VALUE"), false);
        assert.equal(error.message.includes("MongoPasswordShouldNotLeak"), false);
        return true;
      }
    );
  }

  assert.throws(
    () =>
      loadConfig({
        NODE_ENV: "production",
        PORT: "99999",
        MONGODB_URI: "mongodb://127.0.0.1:27017/chatapp_test",
        JWT_TOKEN: secretValue,
        CLIENT_ORIGIN: "https://app.example.com",
      }),
    (error) => {
      assert.match(error.message, /PORT/);
      assert.equal(error.message.includes(secretValue), false);
      return true;
    }
  );
});

test("cookie options are HttpOnly, SameSite=Strict, Secure in production, and aligned on clear", () => {
  const prod = { isProduction: true, sessionTtlMs: 12345 };
  const dev = { isProduction: false, sessionTtlMs: 12345 };

  assert.deepEqual(sessionCookieOptions(prod), {
    sameSite: "strict",
    path: "/",
    httpOnly: true,
    secure: true,
    maxAge: 12345,
  });
  assert.deepEqual(clearSessionCookieOptions(prod), {
    sameSite: "strict",
    path: "/",
    httpOnly: true,
    secure: true,
  });
  assert.deepEqual(csrfCookieOptions(prod), {
    sameSite: "strict",
    path: "/",
    httpOnly: false,
    secure: true,
    maxAge: 12345,
  });
  assert.equal(sessionCookieOptions(dev).secure, false);
  assert.equal(clearSessionCookieOptions(dev).secure, false);

  assert.equal(timingSafeEqualStrings("same-token", "same-token"), true);
  assert.equal(timingSafeEqualStrings("same-token", "diff-token"), false);
  assert.equal(timingSafeEqualStrings("short", "longer-string"), false);
  assert.equal(timingSafeEqualStrings(null, "x"), false);
});

test("message cursors round-trip and reject malformed input", () => {
  const message = { createdAt: new Date("2026-01-02T03:04:05.678Z"), _id: "64b7f0c2f1a2b3c4d5e6f7a8" };
  const cursor = encodeMessageCursor(message);
  const decoded = decodeMessageCursor(cursor);
  assert.equal(decoded.id, message._id);
  assert.equal(decoded.createdAt.toISOString(), message.createdAt.toISOString());

  for (const bad of ["", "not-a-cursor", Buffer.from("bad|id").toString("base64url"), "a".repeat(300), null]) {
    assert.throws(() => decodeMessageCursor(bad), (error) => error.status === 400 && error.code === "INVALID_CURSOR");
  }
});

test("structured logger redacts sensitive fields and never serializes error messages", () => {
  const captured = [];
  const originalStdout = process.stdout.write;
  const originalStderr = process.stderr.write;
  process.stdout.write = (chunk) => {
    captured.push(String(chunk));
    return true;
  };
  process.stderr.write = (chunk) => {
    captured.push(String(chunk));
    return true;
  };

  try {
    logger.info("unit_test_event", {
      requestId: "req-1",
      password: "plain-password-value",
      confirmPassword: "plain-password-value",
      token: "jwt-token-value",
      authorization: "Bearer abc",
      cookie: "chatapp_session=secret",
      message: "private message body",
      messages: [{ message: "private message body" }],
      email: "private@example.com",
      fullname: "Private Person",
      clientMessageId: "client-id-secret",
      csrfToken: "csrf-secret",
      nested: { safe: "visible", secret: "hidden-secret" },
      error: new Error("error-message-should-not-leak"),
      userId: "user-123",
    });
    logger.error("unit_error_event", {
      error: new Error("sensitive failure detail"),
      requestId: "req-2",
    });
  } finally {
    process.stdout.write = originalStdout;
    process.stderr.write = originalStderr;
  }

  const lines = captured.join("").trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(lines.length, 2);
  const info = lines.find((entry) => entry.event === "unit_test_event");
  assert.equal(info.level, "info");
  assert.equal(info.userId, "user-123");
  assert.equal(info.safe, undefined);
  assert.equal(info.nested.safe, "visible");
  assert.equal(info.nested.secret, "[redacted]");
  for (const key of ["password", "confirmPassword", "token", "authorization", "cookie", "message", "messages", "email", "fullname", "clientMessageId", "csrfToken"]) {
    assert.equal(info[key], "[redacted]", `${key} should be redacted`);
  }
  assert.deepEqual(info.error, { name: "Error" });
  const serialized = JSON.stringify(lines);
  for (const forbidden of [
    "plain-password-value",
    "jwt-token-value",
    "private message body",
    "private@example.com",
    "Private Person",
    "client-id-secret",
    "csrf-secret",
    "hidden-secret",
    "error-message-should-not-leak",
    "sensitive failure detail",
  ]) {
    assert.equal(serialized.includes(forbidden), false, `log output must not contain ${forbidden}`);
  }
});
