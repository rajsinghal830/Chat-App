import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { authHeaders, createTestContext, delay, waitForConnect, waitForEvent } from "./helpers.js";

let ctx;

before(async () => {
  ctx = await createTestContext();
});

after(async () => {
  if (ctx) await ctx.close();
});

async function makeUser(name) {
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const user = await ctx.signup({
    fullname: name,
    email: `${name.toLowerCase().replace(/\s+/g, ".")}-${suffix}@example.com`,
  });
  assert.equal(user.response.status, 201);
  return user;
}

async function send(sender, recipientId, message, extra = {}) {
  return ctx
    .request()
    .post(`/api/message/send/${recipientId}`)
    .set(authHeaders(sender))
    .send({ message, clientMessageId: randomUUID(), ...extra });
}

async function getMessages(session, peerId, query = "") {
  return ctx
    .request()
    .get(`/api/message/get/${peerId}${query}`)
    .set(authHeaders(session));
}

test("profile management updates name/privacy and password change revokes other sessions only", async () => {
  const email = `profile-${Date.now()}@example.com`;
  const first = await ctx.signup({ fullname: "Profile User", email });
  const second = await ctx.login(email, "password123");
  const headers = authHeaders(first);

  const initial = await ctx.request().get("/api/user/profile").set(headers);
  assert.equal(initial.status, 200);
  assert.equal(initial.body.user.fullname, "Profile User");
  assert.equal(initial.body.user.showLastSeen, true);
  assert.equal(initial.body.user.password, undefined);

  const updated = await ctx
    .request()
    .patch("/api/user/profile")
    .set(headers)
    .send({ fullname: "Updated Name", showLastSeen: false });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.user.fullname, "Updated Name");
  assert.equal(updated.body.user.showLastSeen, false);

  const invalid = await ctx
    .request()
    .patch("/api/user/profile")
    .set(headers)
    .send({ showLastSeen: "no" });
  assert.equal(invalid.status, 400);

  const me = await ctx.request().get("/api/user/me").set("Cookie", first.cookieHeader);
  assert.equal(me.status, 200);
  assert.equal(me.body.user.fullname, "Updated Name");
  assert.deepEqual(Object.keys(me.body.user).sort(), ["_id", "email", "fullname"]);

  const wrong = await ctx
    .request()
    .post("/api/user/change-password")
    .set(headers)
    .send({ currentPassword: "wrong-password", newPassword: "new-password-123", confirmPassword: "new-password-123" });
  assert.equal(wrong.status, 400);
  assert.equal(wrong.body.code, "CURRENT_PASSWORD_INCORRECT");

  const changed = await ctx
    .request()
    .post("/api/user/change-password")
    .set(headers)
    .send({ currentPassword: "password123", newPassword: "new-password-123", confirmPassword: "new-password-123" });
  assert.equal(changed.status, 200);
  assert.equal(changed.body.revokedSessions, 1);

  const secondMe = await ctx.request().get("/api/user/me").set("Cookie", second.cookieHeader);
  assert.equal(secondMe.status, 401);
  const firstMe = await ctx.request().get("/api/user/me").set("Cookie", first.cookieHeader);
  assert.equal(firstMe.status, 200);

  const oldLogin = await ctx.login(email, "password123");
  assert.equal(oldLogin.response.status, 401);
  const newLogin = await ctx.login(email, "new-password-123");
  assert.equal(newLogin.response.status, 200);
});

test("edit/delete/reply enforce ownership and participant authorization", async () => {
  const alice = await makeUser("Feature Alice");
  const bob = await makeUser("Feature Bob");
  const carol = await makeUser("Feature Carol");

  const sent = await send(alice, bob.user._id, "  original text  ");
  assert.equal(sent.status, 201);
  const messageId = sent.body._id;

  const bobEdit = await ctx
    .request()
    .patch(`/api/message/${messageId}`)
    .set(authHeaders(bob))
    .send({ message: "hijacked" });
  assert.equal(bobEdit.status, 403);
  assert.equal(bobEdit.body.code, "NOT_MESSAGE_OWNER");

  const carolEdit = await ctx
    .request()
    .patch(`/api/message/${messageId}`)
    .set(authHeaders(carol))
    .send({ message: "hijacked" });
  assert.equal(carolEdit.status, 403);

  const edited = await ctx
    .request()
    .patch(`/api/message/${messageId}`)
    .set(authHeaders(alice))
    .send({ message: "  edited text  " });
  assert.equal(edited.status, 200);
  assert.equal(edited.body.message, "edited text");
  assert.ok(edited.body.editedAt);

  const reply = await send(bob, alice.user._id, "replying", { replyToId: messageId });
  assert.equal(reply.status, 201);
  assert.equal(reply.body.replyTo._id, messageId);
  assert.equal(reply.body.replyTo.message, "edited text");
  assert.equal(reply.body.replyTo.senderId, alice.user._id);

  const carolMessage = await send(carol, bob.user._id, "carol private");
  const badReply = await send(alice, bob.user._id, "cross reply", { replyToId: carolMessage.body._id });
  assert.equal(badReply.status, 403);
  assert.equal(badReply.body.code, "REPLY_NOT_ALLOWED");

  const carolDelete = await ctx
    .request()
    .delete(`/api/message/${messageId}`)
    .set(authHeaders(carol));
  assert.equal(carolDelete.status, 404);

  const bobDeleteEveryone = await ctx
    .request()
    .delete(`/api/message/${messageId}?scope=everyone`)
    .set(authHeaders(bob));
  assert.equal(bobDeleteEveryone.status, 403);

  const deleteEveryone = await ctx
    .request()
    .delete(`/api/message/${messageId}?scope=everyone`)
    .set(authHeaders(alice));
  assert.equal(deleteEveryone.status, 200);

  const bobView = await getMessages(bob, alice.user._id);
  const tombstone = bobView.body.messages.find((message) => message._id === messageId);
  assert.equal(tombstone.deletedForEveryone, true);
  assert.equal(tombstone.message, "");

  const editDeleted = await ctx
    .request()
    .patch(`/api/message/${messageId}`)
    .set(authHeaders(alice))
    .send({ message: "cannot edit" });
  assert.equal(editDeleted.status, 400);
  assert.equal(editDeleted.body.code, "MESSAGE_DELETED");

  // Reply itself can be deleted for me by its receiver without affecting the sender.
  const replyId = reply.body._id;
  const deleteMe = await ctx
    .request()
    .delete(`/api/message/${replyId}?scope=me`)
    .set(authHeaders(alice));
  assert.equal(deleteMe.status, 200);
  const aliceView = await getMessages(alice, bob.user._id);
  assert.equal(aliceView.body.messages.some((message) => message._id === replyId), false);
  const bobViewAfter = await getMessages(bob, alice.user._id);
  assert.equal(bobViewAfter.body.messages.some((message) => message._id === replyId), true);

  const invalidScope = await ctx
    .request()
    .delete(`/api/message/${replyId}?scope=all`)
    .set(authHeaders(alice));
  assert.equal(invalidScope.status, 400);
});

test("message search is escaped, participant-scoped, hides deleted messages, and paginates", async () => {
  const alice = await makeUser("Search Alice");
  const bob = await makeUser("Search Bob");
  const carol = await makeUser("Search Carol");

  for (let index = 0; index < 14; index += 1) {
    const res = await send(alice, bob.user._id, `needle report ${String(index).padStart(2, "0")}`);
    assert.equal(res.status, 201);
  }
  await send(alice, bob.user._id, "literal .* chars");
  const deleted = await send(alice, bob.user._id, "needle to delete");
  await ctx.request().delete(`/api/message/${deleted.body._id}?scope=everyone`).set(authHeaders(alice));
  await send(carol, bob.user._id, "needle carol private");

  const first = await ctx
    .request()
    .get(`/api/message/search?q=needle&peerId=${bob.user._id}&limit=5`)
    .set(authHeaders(alice));
  assert.equal(first.status, 200);
  assert.equal(first.body.messages.length, 5);
  assert.equal(first.body.hasMore, true);
  assert.ok(first.body.nextCursor);

  const seen = new Set(first.body.messages.map((message) => message._id));
  let cursor = first.body.nextCursor;
  let pages = 1;
  while (cursor) {
    const page = await ctx
      .request()
      .get(`/api/message/search?q=needle&peerId=${bob.user._id}&limit=5&cursor=${encodeURIComponent(cursor)}`)
      .set(authHeaders(alice));
    assert.equal(page.status, 200);
    pages += 1;
    for (const message of page.body.messages) {
      assert.equal(seen.has(message._id), false);
      assert.notEqual(message._id, deleted.body._id);
      seen.add(message._id);
    }
    cursor = page.body.nextCursor;
  }
  assert.equal(seen.size, 14);
  assert.equal(pages, 3);

  const escaped = await ctx
    .request()
    .get("/api/message/search?q=.*")
    .set(authHeaders(alice));
  assert.equal(escaped.status, 200);
  assert.equal(escaped.body.messages.length, 1);
  assert.equal(escaped.body.messages[0].message, "literal .* chars");

  const carolResults = await ctx
    .request()
    .get(`/api/message/search?q=needle&peerId=${bob.user._id}`)
    .set(authHeaders(carol));
  assert.equal(carolResults.status, 200);
  assert.equal(carolResults.body.messages.length, 1);
  assert.equal(carolResults.body.messages[0].message, "needle carol private");

  const emptyQuery = await ctx.request().get("/api/message/search?q=").set(authHeaders(alice));
  assert.equal(emptyQuery.status, 400);
  const selfPeer = await ctx
    .request()
    .get(`/api/message/search?q=x&peerId=${alice.user._id}`)
    .set(authHeaders(alice));
  assert.equal(selfPeer.status, 400);
});

test("conversation list is sorted by latest activity and includes previews and unread counts", async () => {
  const alice = await makeUser("Conv Alice");
  const bob = await makeUser("Conv Bob");
  const carol = await makeUser("Conv Carol");

  await send(alice, bob.user._id, "older message to Bob");
  await delay(15);
  await send(alice, carol.user._id, "middle message to Carol");
  await delay(15);
  await send(bob, alice.user._id, "newest message from Bob");

  const list = await ctx.request().get("/api/message/conversations").set(authHeaders(alice));
  assert.equal(list.status, 200);
  assert.equal(list.body.conversations.length, 2);
  assert.equal(list.body.conversations[0].peerId, bob.user._id);
  assert.equal(list.body.conversations[1].peerId, carol.user._id);
  assert.equal(list.body.conversations[0].lastMessage.message, "newest message from Bob");
  assert.equal(list.body.conversations[0].unreadCount, 1);
  assert.equal(list.body.conversations[1].lastMessage.message, "middle message to Carol");
  assert.equal(list.body.conversations[1].unreadCount, 0);
  assert.equal(list.body.conversations[0].peer.password, undefined);
  assert.equal(typeof list.body.conversations[0].peer.showLastSeen, "boolean");

  const read = await getMessages(alice, bob.user._id);
  assert.equal(read.status, 200);
  const listAfterRead = await ctx.request().get("/api/message/conversations").set(authHeaders(alice));
  assert.equal(listAfterRead.body.conversations.find((c) => c.peerId === bob.user._id).unreadCount, 0);
});

test("delivery/read receipts and typing indicators respect participants", async () => {
  const alice = await makeUser("Receipt Alice");
  const bob = await makeUser("Receipt Bob");
  const carol = await makeUser("Receipt Carol");

  const aliceSocket = ctx.connectSocket(alice.cookieHeader);
  const bobSocket = ctx.connectSocket(bob.cookieHeader);
  const carolSocket = ctx.connectSocket(carol.cookieHeader);
  await Promise.all([waitForConnect(aliceSocket), waitForConnect(bobSocket), waitForConnect(carolSocket)]);

  const sent = await send(alice, bob.user._id, "delivered while online");
  assert.equal(sent.status, 201);
  assert.ok(sent.body.deliveredAt, "online recipient receives a delivery timestamp");

  const readPromise = waitForEvent(aliceSocket, "messagesRead");
  const bobRead = await getMessages(bob, alice.user._id);
  assert.equal(bobRead.status, 200);
  assert.ok(bobRead.body.messages.find((message) => message._id === sent.body._id).readAt);
  const readEvent = await readPromise;
  assert.equal(readEvent.readerId, bob.user._id);
  assert.ok(readEvent.readAt);

  const typingPromise = waitForEvent(bobSocket, "typingUpdate");
  const carolTyping = [];
  carolSocket.on("typingUpdate", (payload) => carolTyping.push(payload));
  aliceSocket.emit("typing", { peerId: bob.user._id, isTyping: true });
  const typingEvent = await typingPromise;
  assert.deepEqual(typingEvent, { userId: alice.user._id, isTyping: true });

  // Carol is not a conversation peer and must not receive Alice's typing state.
  const spoof = waitForEvent(carolSocket, "typingUpdate", 400).then(
    () => true,
    () => false
  );
  bobSocket.emit("typing", { peerId: carol.user._id, isTyping: true });
  assert.equal(await spoof, false);
  await delay(100);
  assert.equal(carolTyping.length, 0);

  const stopPromise = waitForEvent(bobSocket, "typingUpdate");
  await delay(450);
  aliceSocket.emit("typing", { peerId: bob.user._id, isTyping: false });
  assert.equal((await stopPromise).isTyping, false);

  aliceSocket.disconnect();
  bobSocket.disconnect();
  carolSocket.disconnect();
  await delay(150);

  // Offline recipient: message starts undelivered and is backfilled on connect.
  const offlineSent = await send(alice, bob.user._id, "delivered after reconnect");
  assert.equal(offlineSent.body.deliveredAt, null);
  const aliceReconnect = ctx.connectSocket(alice.cookieHeader);
  await waitForConnect(aliceReconnect);
  const deliveredPromise = waitForEvent(aliceReconnect, "messagesDelivered");
  const bobReconnect = ctx.connectSocket(bob.cookieHeader);
  await waitForConnect(bobReconnect);
  const deliveredEvent = await deliveredPromise;
  assert.equal(deliveredEvent.recipientId, bob.user._id);
  assert.ok(deliveredEvent.deliveredAt);
  bobReconnect.disconnect();
  aliceReconnect.disconnect();
});

test("last-seen privacy controls what peers receive on disconnect", async () => {
  const alice = await makeUser("Seen Alice");
  const bob = await makeUser("Seen Bob");
  const carol = await makeUser("Seen Carol");

  await send(alice, bob.user._id, "create Seen conversation");
  await send(alice, carol.user._id, "create Seen conversation with Carol");

  const aliceSocket = ctx.connectSocket(alice.cookieHeader);
  const bobSocket = ctx.connectSocket(bob.cookieHeader);
  await Promise.all([waitForConnect(aliceSocket), waitForConnect(bobSocket)]);

  // Bob hides last seen before disconnecting.
  const hidden = await ctx
    .request()
    .patch("/api/user/profile")
    .set(authHeaders(bob))
    .send({ showLastSeen: false });
  assert.equal(hidden.status, 200);

  const offlinePromise = waitForEvent(aliceSocket, "presenceUpdate");
  bobSocket.disconnect();
  const offline = await offlinePromise;
  assert.equal(offline.userId, bob.user._id);
  assert.equal(offline.online, false);
  assert.equal(offline.lastSeenAt, null, "hidden last seen is never disclosed");

  const stored = await ctx.User.findById(bob.user._id).lean();
  assert.ok(stored.lastSeenAt, "server still records last seen for the user's own profile");

  const bobProfile = await ctx.request().get("/api/user/profile").set(authHeaders(bob));
  assert.equal(bobProfile.status, 200);
  assert.ok(bobProfile.body.user.lastSeenAt);

  aliceSocket.disconnect();
});

test("large synthetic conversation paginates stably at default page size", async () => {
  const alice = await makeUser("Large Alice");
  const bob = await makeUser("Large Bob");
  const first = await send(alice, bob.user._id, "large-000");
  assert.equal(first.status, 201);
  const stored = await ctx.Message.findById(first.body._id).lean();
  const base = Date.now() - 200000;
  const docs = [];
  for (let index = 1; index < 125; index += 1) {
    docs.push({
      conversationId: stored.conversationId,
      senderId: index % 2 === 0 ? alice.user._id : bob.user._id,
      receiverId: index % 2 === 0 ? bob.user._id : alice.user._id,
      message: `large-${String(index).padStart(3, "0")}`,
      clientMessageId: `large-${index}-${randomUUID()}`,
      createdAt: new Date(base + index * 1000),
      updatedAt: new Date(base + index * 1000),
    });
  }
  await ctx.Message.insertMany(docs);

  const ids = new Set();
  let cursor = null;
  let pages = 0;
  let previousOldest = null;
  do {
    const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
    const response = await getMessages(alice, bob.user._id, query);
    assert.equal(response.status, 200);
    pages += 1;
    assert.ok(response.body.messages.length <= 30);
    assert.equal(response.body.hasMore, response.body.messages.length === 30);
    for (const message of response.body.messages) {
      assert.equal(ids.has(message._id), false);
      ids.add(message._id);
    }
    if (previousOldest && response.body.messages.length > 0) {
      assert.ok(new Date(response.body.messages[response.body.messages.length - 1].createdAt) <= previousOldest);
    }
    if (response.body.messages.length > 0) {
      previousOldest = new Date(response.body.messages[response.body.messages.length - 1].createdAt);
    }
    cursor = response.body.nextCursor;
  } while (cursor);
  assert.equal(ids.size, 125);
  assert.equal(pages, 5);
});
