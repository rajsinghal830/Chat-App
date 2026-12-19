import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { authHeaders, createTestContext } from "./helpers.js";

let ctx;

before(async () => {
  ctx = await createTestContext();
}, { timeout: 180000 });

after(async () => {
  await ctx.close();
});

function send(session, recipientId, body) {
  return request(ctx.baseUrl)
    .post(`/api/message/send/${recipientId}`)
    .set(authHeaders(session))
    .send(body);
}

function getMessages(session, peerId, query = "") {
  return request(ctx.baseUrl).get(`/api/message/get/${peerId}${query}`).set(authHeaders(session));
}

function uniqueClientId(prefix = "msg") {
  return `${prefix}-${Math.random().toString(36).slice(2)}-${Date.now()}`;
}

async function makeUser(label) {
  const result = await ctx.signup({ fullname: `${label} User`, email: `${label.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2)}@example.com` });
  assert.equal(result.response.status, 201);
  return result;
}

test("message endpoints require authentication", async () => {
  const user = await makeUser("NoAuth");
  const sendRes = await request(ctx.baseUrl)
    .post(`/api/message/send/${user.user._id}`)
    .send({ message: "hello" });
  const getRes = await request(ctx.baseUrl).get(`/api/message/get/${user.user._id}`);
  const unreadRes = await request(ctx.baseUrl).get("/api/message/unread");
  const readRes = await request(ctx.baseUrl).post(`/api/message/read/${user.user._id}`);
  assert.equal(sendRes.status, 401);
  assert.equal(getRes.status, 401);
  assert.equal(unreadRes.status, 401);
  assert.equal(readRes.status, 401);
});

test("message input validation covers recipient, message bounds, ids, csrf, and body size", async () => {
  const alice = await makeUser("ValAlice");
  const bob = await makeUser("ValBob");
  const ghostId = "64b7f0c2f1a2b3c4d5e6f7a8";

  const cases = [
    ["not-an-id", { message: "hi" }, 400, "INVALID_RECIPIENT"],
    [ghostId, { message: "hi" }, 404, "RECIPIENT_NOT_FOUND"],
    [alice.user._id, { message: "hi" }, 400, "SELF_CHAT_NOT_ALLOWED"],
    [bob.user._id, {}, 400, "INVALID_MESSAGE"],
    [bob.user._id, { message: 123 }, 400, "INVALID_MESSAGE"],
    [bob.user._id, { message: "    \n\t " }, 400, "EMPTY_MESSAGE"],
    [bob.user._id, { message: "x".repeat(4001) }, 400, "MESSAGE_TOO_LONG"],
    [bob.user._id, { message: "hi", clientMessageId: "short" }, 400, "INVALID_CLIENT_MESSAGE_ID"],
    [bob.user._id, { message: "hi", clientMessageId: "bad spaces in id" }, 400, "INVALID_CLIENT_MESSAGE_ID"],
    [bob.user._id, { message: "hi", clientMessageId: "a".repeat(101) }, 400, "INVALID_CLIENT_MESSAGE_ID"],
  ];

  for (const [recipient, body, expectedStatus, expectedCode] of cases) {
    const res = await send(alice, recipient, body);
    assert.equal(res.status, expectedStatus, `body: ${JSON.stringify(body).slice(0, 60)}`);
    assert.equal(res.body.code, expectedCode);
  }

  const oversized = await send(alice, bob.user._id, { message: "x".repeat(20_000) });
  assert.equal(oversized.status, 413);

  const missingCsrf = await request(ctx.baseUrl)
    .post(`/api/message/send/${bob.user._id}`)
    .set("Cookie", alice.cookieHeader)
    .send({ message: "no csrf" });
  assert.equal(missingCsrf.status, 403);
  assert.equal(missingCsrf.body.code, "CSRF_INVALID");

  const badOrigin = await request(ctx.baseUrl)
    .post(`/api/message/send/${bob.user._id}`)
    .set(authHeaders(alice))
    .set("Origin", "https://attacker.example")
    .send({ message: "bad origin" });
  assert.equal(badOrigin.status, 403);
  assert.equal(badOrigin.body.code, "ORIGIN_NOT_ALLOWED");

  const exactlyMax = await send(alice, bob.user._id, {
    message: `  ${"x".repeat(4000)}  `,
    clientMessageId: uniqueClientId(),
  });
  assert.equal(exactlyMax.status, 201);
  assert.equal(exactlyMax.body.message.length, 4000);

  const invalidSelfRead = await getMessages(alice, alice.user._id);
  assert.equal(invalidSelfRead.status, 400);
  const unknownPeerRead = await getMessages(alice, ghostId);
  assert.equal(unknownPeerRead.status, 404);
  const malformedGet = await request(ctx.baseUrl)
    .get("/api/message/get/not-an-id")
    .set(authHeaders(alice));
  assert.equal(malformedGet.status, 400);
});

test("sender identity comes from the session, message is trimmed, persisted before response", async () => {
  const alice = await makeUser("SendAlice");
  const bob = await makeUser("SendBob");
  const clientMessageId = uniqueClientId("identity");

  const response = await send(alice, bob.user._id, {
    message: "  hello bob  ",
    clientMessageId,
    senderId: alice.user._id,
    receiverId: alice.user._id,
  });

  assert.equal(response.status, 201);
  const body = response.body;
  assert.equal(body.message, "hello bob");
  assert.equal(body.senderId, alice.user._id);
  assert.equal(body.receiverId, bob.user._id);
  assert.equal(body.clientMessageId, clientMessageId);
  assert.equal(body.readAt, null);
  assert.ok(body._id);
  assert.ok(!Number.isNaN(Date.parse(body.createdAt)));

  const stored = await ctx.Message.findById(body._id).lean();
  assert.ok(stored);
  assert.equal(stored.message, "hello bob");
  assert.equal(String(stored.senderId), alice.user._id);
  assert.ok(stored.conversationId, "message is linked to a canonical conversation");

  const conversation = await ctx.Conversation.findById(stored.conversationId).lean();
  assert.ok(conversation);
  assert.equal(conversation.pairKey, [alice.user._id, bob.user._id].sort().join(":"));
  assert.ok(conversation.lastMessageAt);
});

test("private message isolation: threads and unread counts never leak across users", async () => {
  const alice = await makeUser("IsoAlice");
  const bob = await makeUser("IsoBob");
  const carol = await makeUser("IsoCarol");

  const ab1 = await send(alice, bob.user._id, { message: "A to B one", clientMessageId: uniqueClientId() });
  const ab2 = await send(alice, bob.user._id, { message: "A to B two", clientMessageId: uniqueClientId() });
  const ba1 = await send(bob, alice.user._id, { message: "B to A one", clientMessageId: uniqueClientId() });
  const ca1 = await send(carol, alice.user._id, { message: "C to A secret", clientMessageId: uniqueClientId() });
  const ca2 = await send(carol, alice.user._id, { message: "C to A second", clientMessageId: uniqueClientId() });
  for (const response of [ab1, ab2, ba1, ca1, ca2]) assert.equal(response.status, 201);

  // Unread counts right after delivery: 1 from Bob, 2 from Carol for Alice; 2 for Bob.
  const unreadBefore = await request(ctx.baseUrl).get("/api/message/unread").set(authHeaders(alice));
  assert.equal(unreadBefore.status, 200);
  assert.deepEqual(unreadBefore.body, { counts: { [bob.user._id]: 1, [carol.user._id]: 2 }, total: 3 });

  const bobUnread = await request(ctx.baseUrl).get("/api/message/unread").set(authHeaders(bob));
  assert.deepEqual(bobUnread.body, { counts: { [alice.user._id]: 2 }, total: 2 });

  const carolViewOfBob = await getMessages(carol, bob.user._id);
  assert.equal(carolViewOfBob.status, 200);
  assert.deepEqual(carolViewOfBob.body.messages, []);

  // Carol's messages to Alice are not visible in Alice<->Bob thread.
  const aliceViewOfBob = await getMessages(alice, bob.user._id);
  assert.equal(aliceViewOfBob.status, 200);
  assert.deepEqual(
    aliceViewOfBob.body.messages.map((m) => m.message),
    ["A to B one", "A to B two", "B to A one"]
  );
  assert.equal(JSON.stringify(aliceViewOfBob.body).includes("C to A"), false);

  // Opening Bob's thread marks only Bob's messages read.
  const unreadAfterBob = await request(ctx.baseUrl).get("/api/message/unread").set(authHeaders(alice));
  assert.deepEqual(unreadAfterBob.body, { counts: { [carol.user._id]: 2 }, total: 2 });

  const bobViewOfAlice = await getMessages(bob, alice.user._id);
  assert.deepEqual(
    bobViewOfAlice.body.messages.map((m) => m.message),
    ["A to B one", "A to B two", "B to A one"]
  );
  const bobUnreadAfter = await request(ctx.baseUrl).get("/api/message/unread").set(authHeaders(bob));
  assert.deepEqual(bobUnreadAfter.body, { counts: {}, total: 0 });

  const aliceViewOfCarol = await getMessages(alice, carol.user._id);
  assert.deepEqual(aliceViewOfCarol.body.messages.map((m) => m.message), ["C to A secret", "C to A second"]);

  const unreadAfterCarol = await request(ctx.baseUrl).get("/api/message/unread").set(authHeaders(alice));
  assert.deepEqual(unreadAfterCarol.body, { counts: {}, total: 0 });

  const followUp = await send(carol, alice.user._id, { message: "C follow-up", clientMessageId: uniqueClientId() });
  assert.equal(followUp.status, 201);
  const unreadFollowUp = await request(ctx.baseUrl).get("/api/message/unread").set(authHeaders(alice));
  assert.deepEqual(unreadFollowUp.body, { counts: { [carol.user._id]: 1 }, total: 1 });
  assert.equal((await ctx.Message.findById(followUp.body._id).lean()).readAt, null);

  const markRead = await request(ctx.baseUrl)
    .post(`/api/message/read/${carol.user._id}`)
    .set(authHeaders(alice));
  assert.equal(markRead.status, 200);
  assert.equal(markRead.body.read, 1);
  assert.ok((await ctx.Message.findById(followUp.body._id).lean()).readAt);
  const secondMarkRead = await request(ctx.baseUrl)
    .post(`/api/message/read/${carol.user._id}`)
    .set(authHeaders(alice));
  assert.equal(secondMarkRead.body.read, 0);

  const carolUnread = await request(ctx.baseUrl).get("/api/message/unread").set(authHeaders(carol));
  assert.deepEqual(carolUnread.body, { counts: {}, total: 0 });

  // Read receipts are visible on the stored messages.
  const storedAb1 = await ctx.Message.findById(ab1.body._id).lean();
  assert.ok(storedAb1.readAt, "Bob reading Alice's thread marked Alice's message read");
  const storedBa1 = await ctx.Message.findById(ba1.body._id).lean();
  assert.ok(storedBa1.readAt, "Alice reading Bob's thread marked Bob's message read");
});

test("concurrent first sends create exactly one canonical conversation and no message is lost", async () => {
  const dave = await makeUser("RaceDave");
  const erin = await makeUser("RaceErin");

  const requests = [];
  for (let index = 0; index < 6; index += 1) {
    requests.push(send(dave, erin.user._id, { message: `dave ${index}`, clientMessageId: uniqueClientId("d") }));
    requests.push(send(erin, dave.user._id, { message: `erin ${index}`, clientMessageId: uniqueClientId("e") }));
  }
  const responses = await Promise.all(requests);
  for (const response of responses) {
    assert.equal(response.status, 201, JSON.stringify(response.body));
  }

  const pairKey = [dave.user._id, erin.user._id].sort().join(":");
  const conversations = await ctx.Conversation.find({ pairKey }).lean();
  assert.equal(conversations.length, 1);
  assert.deepEqual(conversations[0].members.map(String), [dave.user._id, erin.user._id].sort());

  const messages = await ctx.Message.find({
    $or: [
      { senderId: dave.user._id, receiverId: erin.user._id },
      { senderId: erin.user._id, receiverId: dave.user._id },
    ],
  }).lean();
  assert.equal(messages.length, 12);
  assert.ok(messages.every((message) => String(message.conversationId) === String(conversations[0]._id)));

  const thread = await getMessages(dave, erin.user._id, "?limit=100");
  assert.equal(thread.status, 200);
  assert.equal(thread.body.messages.length, 12);
});

test("idempotent retries return the original message without duplicates, including under concurrency", async () => {
  const frank = await makeUser("RetryFrank");
  const grace = await makeUser("RetryGrace");
  const heidi = await makeUser("RetryHeidi");
  const clientMessageId = uniqueClientId("retry");

  const first = await send(frank, grace.user._id, { message: "only once", clientMessageId });
  assert.equal(first.status, 201);
  const second = await send(frank, grace.user._id, { message: "changed text on retry", clientMessageId });
  assert.equal(second.status, 200);
  assert.equal(second.body._id, first.body._id);
  assert.equal(second.body.message, "only once");

  const conflict = await send(frank, heidi.user._id, { message: "different peer", clientMessageId });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.code, "CLIENT_MESSAGE_ID_CONFLICT");

  const concurrentClientId = uniqueClientId("concurrent");
  const concurrent = await Promise.all(
    Array.from({ length: 6 }, () =>
      send(frank, grace.user._id, { message: "concurrent retry", clientMessageId: concurrentClientId })
    )
  );
  const ids = new Set(concurrent.map((response) => response.body._id));
  assert.equal(ids.size, 1);
  assert.deepEqual(
    concurrent.map((response) => response.status).sort(),
    [200, 200, 200, 200, 200, 201]
  );
  const count = await ctx.Message.countDocuments({
    senderId: frank.user._id,
    clientMessageId: concurrentClientId,
  });
  assert.equal(count, 1);
  const stored = await ctx.Message.find({ receiverId: grace.user._id }).lean();
  assert.equal(stored.length, 2);
});

test("cursor pagination returns stable, non-overlapping pages and enforces limits", async () => {
  const ivan = await makeUser("PageIvan");
  const judy = await makeUser("PageJudy");
  const total = 35;
  for (let index = 0; index < total; index += 1) {
    const response = await send(ivan, judy.user._id, {
      message: `message-${String(index).padStart(2, "0")}`,
      clientMessageId: uniqueClientId("page"),
    });
    assert.equal(response.status, 201);
  }

  const defaultPage = await getMessages(ivan, judy.user._id);
  assert.equal(defaultPage.status, 200);
  assert.equal(defaultPage.body.messages.length, 30);
  assert.equal(defaultPage.body.hasMore, true);
  assert.equal(defaultPage.body.messages[0].message, "message-05");
  assert.equal(defaultPage.body.messages[29].message, "message-34");

  const firstPage = await getMessages(ivan, judy.user._id, "?limit=10");
  assert.equal(firstPage.body.messages.length, 10);
  assert.equal(firstPage.body.messages[0].message, "message-25");
  assert.equal(firstPage.body.messages[9].message, "message-34");
  assert.equal(firstPage.body.hasMore, true);

  const secondPage = await getMessages(ivan, judy.user._id, `?limit=10&cursor=${firstPage.body.nextCursor}`);
  assert.equal(secondPage.body.messages.length, 10);
  assert.equal(secondPage.body.messages[0].message, "message-15");
  assert.equal(secondPage.body.messages[9].message, "message-24");
  assert.equal(secondPage.body.hasMore, true);

  const thirdPage = await getMessages(ivan, judy.user._id, `?limit=10&cursor=${secondPage.body.nextCursor}`);
  assert.equal(thirdPage.body.messages.length, 10);
  assert.equal(thirdPage.body.messages[0].message, "message-05");
  assert.equal(thirdPage.body.messages[9].message, "message-14");
  assert.equal(thirdPage.body.hasMore, true);

  const fourthPage = await getMessages(ivan, judy.user._id, `?limit=10&cursor=${thirdPage.body.nextCursor}`);
  assert.equal(fourthPage.body.messages.length, 5);
  assert.equal(fourthPage.body.messages[0].message, "message-00");
  assert.equal(fourthPage.body.messages[4].message, "message-04");
  assert.equal(fourthPage.body.hasMore, false);
  assert.equal(fourthPage.body.nextCursor, null);

  const ascendingPages = [fourthPage, thirdPage, secondPage, firstPage];
  const ascendingMessages = ascendingPages.flatMap((page) => page.body.messages);
  const allIds = ascendingMessages.map((message) => message._id);
  assert.equal(new Set(allIds).size, total);
  assert.deepEqual(
    ascendingMessages.map((message) => message.message),
    Array.from({ length: total }, (_, i) => `message-${String(i).padStart(2, "0")}`)
  );
  assert.equal(allIds.length, total);

  const maxPage = await getMessages(ivan, judy.user._id, "?limit=1000");
  assert.equal(maxPage.body.messages.length, total);
  assert.equal(maxPage.body.hasMore, false);

  const tinyPage = await getMessages(ivan, judy.user._id, "?limit=-5");
  assert.equal(tinyPage.body.messages.length, 1);

  const invalidLimit = await getMessages(ivan, judy.user._id, "?limit=not-a-number");
  assert.equal(invalidLimit.body.messages.length, 30);

  const invalidCursor = await getMessages(ivan, judy.user._id, "?cursor=not-a-cursor");
  assert.equal(invalidCursor.status, 400);
  assert.equal(invalidCursor.body.code, "INVALID_CURSOR");

  const tamperedCursor = Buffer.from("not-a-date|not-an-id").toString("base64url");
  const tampered = await getMessages(ivan, judy.user._id, `?cursor=${tamperedCursor}`);
  assert.equal(tampered.status, 400);
});

test("cursor tie-break is stable when multiple messages share the same createdAt", async () => {
  const kate = await makeUser("TieKate");
  const leo = await makeUser("TieLeo");
  const pairKey = [kate.user._id, leo.user._id].sort().join(":");
  const pair = await ctx.Conversation.findOneAndUpdate(
    { pairKey },
    { $setOnInsert: { members: pairKey.split(":"), pairKey } },
    { upsert: true, new: true }
  );
  const createdAt = new Date();
  const docs = Array.from({ length: 5 }, (_, index) => ({
    conversationId: pair._id,
    senderId: pair.members[0],
    receiverId: pair.members[1],
    message: `tie-${index}`,
    clientMessageId: `tie-${index}-${Date.now()}`,
    readAt: null,
    createdAt,
    updatedAt: createdAt,
  }));
  await ctx.Message.collection.insertMany(docs);
  const storedIds = (await ctx.Message.find({ message: /^tie-/ }).sort({ _id: 1 }).lean()).map((m) =>
    String(m._id)
  );

  const collected = [];
  let cursor = null;
  let guard = 0;
  while (guard < 10) {
    guard += 1;
    const query = cursor ? `?limit=2&cursor=${cursor}` : "?limit=2";
    const page = await getMessages(leo, kate.user._id, query);
    assert.equal(page.status, 200);
    collected.unshift(...page.body.messages.map((message) => message._id));
    cursor = page.body.nextCursor;
    if (!page.body.hasMore) break;
  }
  assert.equal(collected.length, 5);
  assert.equal(new Set(collected).size, 5);
  assert.deepEqual(collected, storedIds);
});
