import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import {
  authHeaders,
  createTestContext,
  delay,
  waitForEvent,
} from "./helpers.js";

let ctx;

before(async () => {
  ctx = await createTestContext();
});

after(async () => {
  if (ctx) await ctx.close();
});

test("presence is exchanged only between the two participants once their first message creates the conversation", async () => {
  const alice = await ctx.signup({ fullname: "Alice Presence", email: "alice.presence@example.com" });
  const bob = await ctx.signup({ fullname: "Bob Presence", email: "bob.presence@example.com" });
  const cara = await ctx.signup({ fullname: "Cara Presence", email: "cara.presence@example.com" });
  assert.equal(alice.response.status, 201);
  assert.equal(bob.response.status, 201);
  assert.equal(cara.response.status, 201);

  // All three connect before any conversation exists.
  const socketA = ctx.connectSocket(alice.cookieHeader);
  const socketB = ctx.connectSocket(bob.cookieHeader);
  const socketC = ctx.connectSocket(cara.cookieHeader);
  const initialA = waitForEvent(socketA, "onlineUsers");
  const initialB = waitForEvent(socketB, "onlineUsers");
  const initialC = waitForEvent(socketC, "onlineUsers");
  assert.deepEqual(await initialA, []);
  assert.deepEqual(await initialB, []);
  assert.deepEqual(await initialC, []);

  const caraEvents = [];
  socketC.on("presenceUpdate", (payload) => caraEvents.push(payload));
  socketC.on("newMessage", (payload) => caraEvents.push(payload));

  const presenceForA = waitForEvent(socketA, "presenceUpdate");
  const presenceForB = waitForEvent(socketB, "presenceUpdate");

  const sent = await ctx
    .request()
    .post(`/api/message/send/${bob.user._id}`)
    .set(authHeaders(alice))
    .send({ message: "hello Bob", clientMessageId: randomUUID() });
  assert.equal(sent.status, 201);

  // Both participants learn each other's presence; nobody else is notified.
  const presenceA = await presenceForA;
  assert.equal(presenceA.userId, bob.user._id);
  assert.equal(presenceA.online, true);
  const presenceB = await presenceForB;
  assert.equal(presenceB.userId, alice.user._id);
  assert.equal(presenceB.online, true);

  await delay(200);
  assert.deepEqual(caraEvents, []);
});

test("presence sync reports a peer without an open socket as offline", async () => {
  const alice = await ctx.signup({ fullname: "Alice Sync", email: "alice.sync@example.com" });
  const bob = await ctx.signup({ fullname: "Bob Sync", email: "bob.sync@example.com" });

  const socketA = ctx.connectSocket(alice.cookieHeader);
  const initialA = waitForEvent(socketA, "onlineUsers");
  assert.deepEqual(await initialA, []);

  const presenceForA = waitForEvent(socketA, "presenceUpdate");
  const sent = await ctx
    .request()
    .post(`/api/message/send/${bob.user._id}`)
    .set(authHeaders(alice))
    .send({ message: "hello offline Bob", clientMessageId: randomUUID() });
  assert.equal(sent.status, 201);
  const offlinePresence = await presenceForA;
  assert.equal(offlinePresence.userId, bob.user._id);
  assert.equal(offlinePresence.online, false);
});
