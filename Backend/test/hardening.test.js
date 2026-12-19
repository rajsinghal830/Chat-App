import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { authHeaders, createTestContext } from "./helpers.js";

let ctx;
let alice;
let bob;

before(async () => {
  ctx = await createTestContext({ configOverride: { rateLimitEnabled: true } });
  alice = await ctx.signup({ fullname: "Rate Alice", email: `rate-alice-${Date.now()}@example.com` });
  bob = await ctx.signup({ fullname: "Rate Bob", email: `rate-bob-${Date.now()}@example.com` });
  assert.equal(alice.response.status, 201);
  assert.equal(bob.response.status, 201);
}, { timeout: 180000 });

after(async () => {
  await ctx.close();
});

test("security headers, request IDs, CORS allow-list, and health endpoints behave as configured", async () => {
  const health = await request(ctx.baseUrl).get("/healthz").set("Origin", ctx.config.origins[0]);
  assert.equal(health.status, 200);
  assert.deepEqual(health.body, { status: "ok" });
  assert.equal(health.headers["x-content-type-options"], "nosniff");
  assert.equal(health.headers["x-frame-options"], "SAMEORIGIN");
  assert.equal(health.headers["x-powered-by"], undefined);
  assert.match(health.headers["x-request-id"], /^[0-9a-f-]{36}$/);
  assert.equal(health.headers["access-control-allow-origin"], ctx.config.origins[0]);
  assert.equal(health.headers["access-control-allow-credentials"], "true");

  const ready = await request(ctx.baseUrl).get("/readyz");
  assert.equal(ready.status, 200);
  assert.deepEqual(ready.body, { status: "ready" });

  const evilOrigin = await request(ctx.baseUrl).get("/healthz").set("Origin", "https://evil.example");
  assert.equal(evilOrigin.headers["access-control-allow-origin"], undefined);
  assert.equal(evilOrigin.headers["access-control-allow-credentials"], undefined);

  const preflight = await request(ctx.baseUrl)
    .options(`/api/message/send/${bob.user._id}`)
    .set("Origin", ctx.config.origins[0])
    .set("Access-Control-Request-Method", "POST")
    .set("Access-Control-Request-Headers", "content-type,x-csrf-token");
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers["access-control-allow-origin"], ctx.config.origins[0]);
  assert.match(preflight.headers["access-control-allow-headers"].toLowerCase(), /x-csrf-token/);

  const notFound = await request(ctx.baseUrl).get("/api/does-not-exist");
  assert.equal(notFound.status, 404);
  assert.deepEqual(notFound.body, { error: "Route not found", code: "ROUTE_NOT_FOUND" });
  assert.ok(notFound.headers["x-request-id"]);
});

test("authentication endpoints are rate limited with a structured 429", async () => {
  let rateLimitedAt = null;
  let lastResponse = null;
  for (let attempt = 1; attempt <= 25; attempt += 1) {
    const response = await request(ctx.baseUrl)
      .post("/api/user/login")
      .set("Origin", ctx.config.origins[0])
      .send({ email: `nobody-${Date.now()}@example.com`, password: "wrong-password" });
    lastResponse = response;
    if (response.status === 429) {
      rateLimitedAt = attempt;
      break;
    }
    assert.equal(response.status, 401);
  }
  assert.ok(rateLimitedAt !== null, "expected a 429 response");
  assert.ok(rateLimitedAt <= 20, `two signups already consumed two of the 20 attempts (429 at ${rateLimitedAt})`);
  assert.equal(lastResponse.body.code, "RATE_LIMITED");
  assert.equal(typeof lastResponse.body.error, "string");
  assert.equal(JSON.stringify(lastResponse.body).includes("wrong-password"), false);
});

test("message sending is rate limited per authenticated user", async () => {
  const clientPrefix = `rate-${Date.now()}`;
  for (let index = 0; index < 120; index += 1) {
    const response = await request(ctx.baseUrl)
      .post(`/api/message/send/${bob.user._id}`)
      .set(authHeaders(alice))
      .send({ message: `rate message ${index}`, clientMessageId: `${clientPrefix}-${index}` });
    assert.equal(response.status, 201, `message ${index}: ${JSON.stringify(response.body)}`);
  }

  const blocked = await request(ctx.baseUrl)
    .post(`/api/message/send/${bob.user._id}`)
    .set(authHeaders(alice))
    .send({ message: "one too many", clientMessageId: `${clientPrefix}-blocked` });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.body.code, "RATE_LIMITED");

  // Limiter is keyed per user, so Bob's writes are unaffected.
  const bobSend = await request(ctx.baseUrl)
    .post(`/api/message/send/${alice.user._id}`)
    .set(authHeaders(bob))
    .send({ message: "bob still allowed", clientMessageId: `${clientPrefix}-bob` });
  assert.equal(bobSend.status, 201);
});
