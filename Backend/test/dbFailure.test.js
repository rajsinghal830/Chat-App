import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import request from "supertest";
import { authHeaders, createTestContext } from "./helpers.js";

let ctx;

before(async () => {
  ctx = await createTestContext();
}, { timeout: 180000 });

after(async () => {
  if (mongoose.connection.readyState === 0) {
    const { connectDatabase } = await import("../config/db.js");
    await connectDatabase(ctx.config);
  }
  await ctx.close();
});

test("/readyz reports 503 while disconnecting never happens silently, liveness stays up", async () => {
  const ready = await request(ctx.baseUrl).get("/readyz");
  assert.equal(ready.status, 200);
  const health = await request(ctx.baseUrl).get("/healthz");
  assert.equal(health.status, 200);
});

test("database outages surface as 503 DATABASE_UNAVAILABLE without leaking internals", async () => {
  const alice = await ctx.signup({ fullname: "Db Alice", email: `db-alice-${Date.now()}@example.com` });
  const bob = await ctx.signup({ fullname: "Db Bob", email: `db-bob-${Date.now()}@example.com` });
  assert.equal(alice.response.status, 201);
  assert.equal(bob.response.status, 201);

  const sentBefore = await request(ctx.baseUrl)
    .post(`/api/message/send/${bob.user._id}`)
    .set(authHeaders(alice))
    .send({ message: "before outage", clientMessageId: `before-outage-${Date.now()}` });
  assert.equal(sentBefore.status, 201);

  const entriesBeforeOutage = ctx.logger.entries.length;
  await mongoose.disconnect();
  assert.equal(mongoose.connection.readyState, 0);

  const checks = [
    request(ctx.baseUrl).get("/api/user/me").set("Cookie", alice.cookieHeader),
    request(ctx.baseUrl).get("/api/user/allusers").set(authHeaders(alice)),
    request(ctx.baseUrl).get(`/api/message/get/${bob.user._id}`).set(authHeaders(alice)),
    request(ctx.baseUrl).get("/api/message/unread").set(authHeaders(alice)),
    request(ctx.baseUrl)
      .post(`/api/message/send/${bob.user._id}`)
      .set(authHeaders(alice))
      .send({ message: "during outage", clientMessageId: `during-outage-${Date.now()}` }),
    request(ctx.baseUrl).post("/api/user/logout").set(authHeaders(alice)),
    request(ctx.baseUrl)
      .post("/api/user/login")
      .send({ email: `db-alice-${Date.now()}@example.com`, password: "password123" }),
  ];

  const responses = await Promise.all(checks);
  for (const response of responses) {
    assert.equal(response.status, 503, `expected 503 got ${response.status}: ${JSON.stringify(response.body)}`);
    assert.equal(response.body.code, "DATABASE_UNAVAILABLE");
    assert.equal(response.body.error, "Service temporarily unavailable");
    assert.equal(typeof response.body.requestId, "string");
    const serialized = JSON.stringify(response.body);
    assert.equal(serialized.includes("mongodb://"), false);
    assert.equal(serialized.includes("before outage"), false);
    assert.equal(serialized.includes("password123"), false);
    assert.equal(serialized.includes("stack"), false);
  }

  const readyDown = await request(ctx.baseUrl).get("/readyz");
  assert.equal(readyDown.status, 503);
  assert.equal(readyDown.body.code, "DATABASE_UNAVAILABLE");

  const healthUp = await request(ctx.baseUrl).get("/healthz");
  assert.equal(healthUp.status, 200);

  // Server logs during the outage must not contain message text, credentials, or user lists.
  const outageLogs = JSON.stringify(ctx.logger.entries.slice(entriesBeforeOutage));
  for (const forbidden of ["during outage", "before outage", "password123", "db-alice-", "db-bob-", "mongodb://"]) {
    assert.equal(outageLogs.includes(forbidden), false, `logs must not contain ${forbidden}`);
  }
  for (const entry of ctx.logger.entries.slice(entriesBeforeOutage)) {
    if (entry.event === "request_failed") {
      assert.equal(entry.fields.status, 503);
      assert.equal(entry.fields.error.message, undefined, "error messages are not logged");
    }
  }

  const { connectDatabase } = await import("../config/db.js");
  await connectDatabase(ctx.config);

  const readyAgain = await request(ctx.baseUrl).get("/readyz");
  assert.equal(readyAgain.status, 200);
  const meAgain = await request(ctx.baseUrl).get("/api/user/me").set("Cookie", alice.cookieHeader);
  assert.equal(meAgain.status, 200);
  assert.equal(meAgain.body.user._id, alice.user._id);
  const allUsersAgain = await request(ctx.baseUrl).get("/api/user/allusers").set(authHeaders(alice));
  assert.equal(allUsersAgain.status, 200);
});
