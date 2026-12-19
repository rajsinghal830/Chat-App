import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import request from "supertest";
import { createApp } from "../app.js";
import { ConfigError, loadConfig } from "../config/env.js";
import { TEST_JWT_SECRET, createSilentLogger, createTestContext } from "./helpers.js";

const INDEX_HTML =
  '<!doctype html><html><head><title>ChatApp Test Shell</title></head><body><div id="root"></div><script type="module" src="/assets/app-abc123.js"></script></body></html>';

function unitConfig() {
  return loadConfig({
    NODE_ENV: "test",
    MONGODB_URI: "mongodb://127.0.0.1:27017/chatapp_test",
    JWT_TOKEN: TEST_JWT_SECRET,
    CLIENT_ORIGIN: "http://localhost:3001",
  });
}

function createDistFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chatapp-dist-"));
  fs.mkdirSync(path.join(dir, "assets"), { recursive: true });
  fs.writeFileSync(path.join(dir, "index.html"), INDEX_HTML);
  fs.writeFileSync(path.join(dir, "assets", "app-abc123.js"), "console.log('app');\n");
  fs.writeFileSync(path.join(dir, "favicon.ico"), "icon");
  return dir;
}

test("SERVE_FRONTEND fails fast when the built index.html is missing without leaking paths", () => {
  const missingDir = path.join(os.tmpdir(), `chatapp-missing-dist-${crypto.randomUUID()}`);
  assert.throws(
    () =>
      createApp({
        config: { ...unitConfig(), serveFrontend: true, frontendDistPath: missingDir },
        logger: createSilentLogger(),
      }),
    (error) => {
      assert.ok(error instanceof ConfigError);
      assert.match(error.message, /SERVE_FRONTEND/);
      assert.equal(error.message.includes(missingDir), false);
      return true;
    }
  );
});

test("single-service mode serves the SPA build, SPA fallback, and APIs on the same origin", async () => {
  const distDir = createDistFixture();
  const ctx = await createTestContext({
    configOverride: { serveFrontend: true, frontendDistPath: distDir },
  });
  try {
    const root = await request(ctx.baseUrl).get("/");
    assert.equal(root.status, 200);
    assert.match(root.headers["content-type"], /text\/html/);
    assert.match(root.text, /<div id="root"><\/div>/);
    assert.equal(root.headers["cache-control"], "no-cache");
    assert.equal(root.headers["x-content-type-options"], "nosniff");
    assert.equal(root.headers["x-powered-by"], undefined);
    assert.match(root.headers["content-security-policy"], /default-src 'self'/);

    const deepLink = await request(ctx.baseUrl).get("/chats/demo-thread?tab=info").set("Accept", "text/html");
    assert.equal(deepLink.status, 200);
    assert.match(deepLink.text, /ChatApp Test Shell/);
    assert.equal(deepLink.headers["cache-control"], "no-cache");

    const asset = await request(ctx.baseUrl).get("/assets/app-abc123.js");
    assert.equal(asset.status, 200);
    assert.match(asset.headers["content-type"], /javascript/);
    assert.equal(asset.headers["cache-control"], "public, max-age=31536000, immutable");

    const icon = await request(ctx.baseUrl).get("/favicon.ico");
    assert.equal(icon.status, 200);
    assert.equal(icon.headers["cache-control"] === "public, max-age=31536000, immutable", false);

    const missingAsset = await request(ctx.baseUrl).get("/assets/missing-chunk.js").set("Accept", "text/html");
    assert.equal(missingAsset.status, 404);
    assert.deepEqual(missingAsset.body, { error: "Route not found", code: "ROUTE_NOT_FOUND" });

    const reservedApi = await request(ctx.baseUrl).get("/api/does-not-exist").set("Accept", "text/html");
    assert.equal(reservedApi.status, 404);
    assert.deepEqual(reservedApi.body, { error: "Route not found", code: "ROUTE_NOT_FOUND" });

    const nonHtmlClient = await request(ctx.baseUrl).get("/chats/demo-thread").set("Accept", "application/json");
    assert.equal(nonHtmlClient.status, 404);
    assert.equal(nonHtmlClient.body.code, "ROUTE_NOT_FOUND");

    const postToSpaPath = await request(ctx.baseUrl)
      .post("/chats/demo-thread")
      .set("Origin", ctx.config.origins[0])
      .send({ hello: "world" });
    assert.equal(postToSpaPath.status, 404);
    assert.equal(postToSpaPath.body.code, "ROUTE_NOT_FOUND");

    const health = await request(ctx.baseUrl).get("/healthz");
    assert.equal(health.status, 200);
    assert.deepEqual(health.body, { status: "ok" });
    const ready = await request(ctx.baseUrl).get("/readyz");
    assert.equal(ready.status, 200);
    assert.deepEqual(ready.body, { status: "ready" });

    // API and CSRF flows remain same-origin relative paths alongside static files.
    const csrf = await request(ctx.baseUrl).get("/api/user/csrf");
    assert.equal(csrf.status, 200);
    assert.ok(csrf.body.csrfToken);

    const alice = await ctx.signup({ fullname: "Single Alice", email: `single-alice-${Date.now()}@example.com` });
    const bob = await ctx.signup({ fullname: "Single Bob", email: `single-bob-${Date.now()}@example.com` });
    assert.equal(alice.response.status, 201);
    assert.equal(bob.response.status, 201);

    const sent = await request(ctx.baseUrl)
      .post(`/api/message/send/${bob.user._id}`)
      .set("Cookie", alice.cookieHeader)
      .set("x-csrf-token", alice.cookies.csrf_token)
      .send({ message: "hello single service", clientMessageId: `single-${Date.now()}` });
    assert.equal(sent.status, 201);
    assert.equal(sent.body.message, "hello single service");
  } finally {
    await ctx.close();
    fs.rmSync(distDir, { recursive: true, force: true });
  }
});
