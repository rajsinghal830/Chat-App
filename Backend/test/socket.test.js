import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import request from "supertest";
import { io as ioClient } from "socket.io-client";
import {
  authHeaders,
  createTestContext,
  delay,
  waitForConnect,
  waitForEvent,
} from "./helpers.js";

let ctx;

before(async () => {
  ctx = await createTestContext({ sessionCheckIntervalMs: 150 });
}, { timeout: 180000 });

after(async () => {
  await ctx.close();
});

async function makeUser(label) {
  const result = await ctx.signup({
    fullname: `${label} User`,
    email: `${label.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2)}@example.com`,
  });
  assert.equal(result.response.status, 201);
  return result;
}

async function send(session, recipientId, message) {
  const response = await request(ctx.baseUrl)
    .post(`/api/message/send/${recipientId}`)
    .set(authHeaders(session))
    .send({ message, clientMessageId: `sock-${Math.random().toString(36).slice(2)}-${Date.now()}` });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return response.body;
}

function expectNoEvent(socket, event, durationMs = 350) {
  const received = [];
  const listener = (payload) => received.push(payload);
  socket.on(event, listener);
  return delay(durationMs).then(() => {
    socket.off(event, listener);
    return received;
  });
}

test("socket handshake rejects missing/invalid sessions even when query.userId is supplied", async () => {
  const alice = await makeUser("SockUnauthAlice");

  for (const [cookie, query] of [
    ["", { userId: alice.user._id }],
    ["chatapp_session=forged-token", { userId: alice.user._id }],
    ["", {}],
  ]) {
    const socket = ctx.connectSocket(cookie, {}, { query });
    const error = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("expected connection rejection")), 4000);
      socket.once("connect", () => {
        clearTimeout(timer);
        reject(new Error("socket unexpectedly connected"));
      });
      socket.once("connect_error", (err) => {
        clearTimeout(timer);
        resolve(err);
      });
    });
    assert.match(error.message, /unauthorized/i);
    assert.equal(socket.connected, false);
    socket.disconnect();
  }
});

test("socket handshake rejects browser origins that are not explicitly trusted", async () => {
  const alice = await makeUser("SockOriginAlice");

  const evil = ctx.connectSocket(alice.cookieHeader, { Origin: "https://evil.example" });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("expected origin rejection")), 4000);
    evil.once("connect", () => {
      clearTimeout(timer);
      reject(new Error("socket from evil origin unexpectedly connected"));
    });
    evil.once("connect_error", () => {
      clearTimeout(timer);
      resolve();
    });
  });
  assert.equal(evil.connected, false);
  evil.disconnect();

  const trusted = ctx.connectSocket(alice.cookieHeader, { Origin: ctx.config.origins[0] });
  await waitForConnect(trusted);
  assert.equal(trusted.connected, true);
  const serverSocket = ctx.io.sockets.sockets.get(trusted.id);
  assert.ok(serverSocket.rooms.has(`user:${alice.user._id}`));
  assert.ok([...serverSocket.rooms].some((room) => room.startsWith("session:")));
  trusted.disconnect();
});

test("socket identity comes from the verified session, not query.userId", async () => {
  const alice = await makeUser("SockIdentityAlice");
  const bob = await makeUser("SockIdentityBob");

  const aliceSocket = ctx.connectSocket(alice.cookieHeader, {}, { query: { userId: bob.user._id } });
  const bobSocket = ctx.connectSocket(bob.cookieHeader);
  await Promise.all([waitForConnect(aliceSocket), waitForConnect(bobSocket)]);

  const bobMessages = [];
  bobSocket.on("newMessage", (message) => bobMessages.push(message));

  // Sent by Alice's HTTP session. Server-side identity is Alice regardless of query above.
  const liveDelivery = waitForEvent(bobSocket, "newMessage");
  await send(alice, bob.user._id, "from alice session");
  await liveDelivery;
  assert.equal(bobMessages.length, 1);
  assert.equal(bobMessages[0].senderId, alice.user._id);

  aliceSocket.disconnect();
  bobSocket.disconnect();
});

test("new messages are delivered only to the two participants, never to a third connected user", async () => {
  const alice = await makeUser("SockIsoAlice");
  const bob = await makeUser("SockIsoBob");
  const carol = await makeUser("SockIsoCarol");

  const aliceSocket = ctx.connectSocket(alice.cookieHeader);
  const bobSocket = ctx.connectSocket(bob.cookieHeader);
  const carolSocket = ctx.connectSocket(carol.cookieHeader);
  await Promise.all([
    waitForConnect(aliceSocket),
    waitForConnect(bobSocket),
    waitForConnect(carolSocket),
  ]);

  const aliceEvents = [];
  const bobEvents = [];
  const carolEvents = [];
  aliceSocket.on("newMessage", (message) => aliceEvents.push(message));
  bobSocket.on("newMessage", (message) => bobEvents.push(message));
  carolSocket.on("newMessage", (message) => carolEvents.push(message));

  const ab = await send(alice, bob.user._id, "A to B over live socket");
  await delay(300);
  assert.deepEqual(bobEvents.map((m) => m._id), [ab._id]);
  assert.deepEqual(aliceEvents.map((m) => m._id), [ab._id]);
  assert.deepEqual(carolEvents, []);
  assert.equal(JSON.stringify(carolEvents).includes("A to B"), false);

  const ca = await send(carol, alice.user._id, "C to A private");
  await delay(300);
  assert.deepEqual(aliceEvents.map((m) => m._id), [ab._id, ca._id]);
  assert.deepEqual(carolEvents.map((m) => m._id), [ca._id]);
  assert.deepEqual(bobEvents.map((m) => m._id), [ab._id]);
  assert.equal(JSON.stringify(bobEvents).includes("C to A private"), false);

  aliceSocket.disconnect();
  bobSocket.disconnect();
  carolSocket.disconnect();
});

test("presence is scoped to conversation peers and stays online until the last tab closes", async () => {
  const alice = await makeUser("PresenceAlice");
  const bob = await makeUser("PresenceBob");
  const carol = await makeUser("PresenceCarol");

  // Only Alice and Bob share a conversation; Carol is a stranger to both.
  await send(alice, bob.user._id, "create conversation for presence");

  const bobSocket = ctx.connectSocket(bob.cookieHeader);
  const carolSocket = ctx.connectSocket(carol.cookieHeader);
  await Promise.all([waitForConnect(bobSocket), waitForConnect(carolSocket)]);
  await delay(200);

  const bobPresence = [];
  const carolPresence = [];
  bobSocket.on("presenceUpdate", (event) => bobPresence.push(event));
  carolSocket.on("presenceUpdate", (event) => carolPresence.push(event));

  const onlineUpdatePromise = waitForEvent(bobSocket, "presenceUpdate");
  const aliceSocket = ctx.connectSocket(alice.cookieHeader);
  const aliceOnlineListPromise = waitForEvent(aliceSocket, "onlineUsers");
  await waitForConnect(aliceSocket);

  const onlineUpdate = await onlineUpdatePromise;
  assert.equal(onlineUpdate.userId, alice.user._id);
  assert.equal(onlineUpdate.online, true);
  const aliceOnlineList = await aliceOnlineListPromise;
  assert.ok(Array.isArray(aliceOnlineList));
  assert.ok(aliceOnlineList.includes(bob.user._id), "Alice sees her conversation peer Bob online");
  assert.equal(aliceOnlineList.includes(carol.user._id), false, "Alice does not see stranger Carol");

  await delay(250);
  assert.equal(
    carolPresence.some((event) => event.userId === alice.user._id),
    false,
    "Carol is not authorized to observe Alice's presence"
  );

  // Second tab for Alice: no duplicate online broadcast.
  const aliceSecondTab = ctx.connectSocket(alice.cookieHeader);
  await waitForConnect(aliceSecondTab);
  await delay(250);
  assert.equal(bobPresence.filter((event) => event.userId === alice.user._id).length, 1);

  // Closing one of two tabs keeps Alice online.
  aliceSecondTab.disconnect();
  await delay(300);
  assert.equal(bobPresence.filter((event) => event.userId === alice.user._id).length, 1);
  assert.equal(bobPresence.some((event) => event.online === false), false);

  // Closing the last tab emits offline to authorized peers only.
  const offlinePromise = waitForEvent(bobSocket, "presenceUpdate");
  aliceSocket.disconnect();
  const offlineUpdate = await offlinePromise;
  assert.equal(offlineUpdate.userId, alice.user._id);
  assert.equal(offlineUpdate.online, false);
  assert.equal(typeof offlineUpdate.lastSeenAt, "string");
  await delay(200);
  assert.equal(carolPresence.some((event) => event.userId === alice.user._id), false);

  bobSocket.disconnect();
  carolSocket.disconnect();
});

test("logout disconnects all sockets for that session only, with sessionRevoked", async () => {
  const email = `sock-logout-${Date.now()}@example.com`;
  const firstSession = await ctx.signup({ fullname: "Logout Sockets", email });
  const secondSession = await ctx.login(email, "password123");

  const tabOne = ctx.connectSocket(firstSession.cookieHeader);
  const tabTwo = ctx.connectSocket(firstSession.cookieHeader);
  const otherSessionTab = ctx.connectSocket(secondSession.cookieHeader);
  await Promise.all([waitForConnect(tabOne), waitForConnect(tabTwo), waitForConnect(otherSessionTab)]);

  const revokedOne = waitForEvent(tabOne, "sessionRevoked");
  const revokedTwo = waitForEvent(tabTwo, "sessionRevoked");
  const disconnectOne = waitForEvent(tabOne, "disconnect");
  const disconnectTwo = waitForEvent(tabTwo, "disconnect");
  const otherSessionEvents = expectNoEvent(otherSessionTab, "sessionRevoked", 400);

  const logout = await request(ctx.baseUrl)
    .post("/api/user/logout")
    .set(authHeaders(firstSession));
  assert.equal(logout.status, 200);

  assert.deepEqual(await revokedOne, { reason: "session_revoked" });
  assert.deepEqual(await revokedTwo, { reason: "session_revoked" });
  await Promise.all([disconnectOne, disconnectTwo]);
  assert.equal(tabOne.connected, false);
  assert.equal(tabTwo.connected, false);

  const otherEvents = await otherSessionEvents;
  assert.deepEqual(otherEvents, []);
  assert.equal(otherSessionTab.connected, true);

  // The logged-out session cannot reconnect; the other session still works.
  const reconnectAttempt = ctx.connectSocket(firstSession.cookieHeader);
  const reconnectError = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("expected reconnect rejection")), 4000);
    reconnectAttempt.once("connect", () => {
      clearTimeout(timer);
      reject(new Error("logged-out session reconnected"));
    });
    reconnectAttempt.once("connect_error", (err) => {
      clearTimeout(timer);
      resolve(err);
    });
  });
  assert.match(reconnectError.message, /unauthorized/i);
  reconnectAttempt.disconnect();

  const meOther = await request(ctx.baseUrl).get("/api/user/me").set("Cookie", secondSession.cookieHeader);
  assert.equal(meOther.status, 200);
  otherSessionTab.disconnect();
});

test("sockets are disconnected when their server-side session expires", async () => {
  const alice = await makeUser("ExpiryAlice");
  const socket = ctx.connectSocket(alice.cookieHeader);
  await waitForConnect(socket);

  const session = await ctx.Session.findOne({ user: alice.user._id }).lean();
  assert.ok(session);

  const revokedPromise = waitForEvent(socket, "sessionRevoked", 4000);
  const disconnectedPromise = waitForEvent(socket, "disconnect", 4000);
  await ctx.Session.updateOne({ _id: session._id }, { $set: { expiresAt: new Date(Date.now() - 1000) } });

  const revoked = await revokedPromise;
  assert.deepEqual(revoked, { reason: "session_expired" });
  await disconnectedPromise;
  assert.equal(socket.connected, false);
});

test("WebSocket-first client falls back to HTTP polling when WebSocket upgrades fail", async () => {
  const alice = await makeUser("FallbackAlice");
  const bob = await makeUser("FallbackBob");
  // Seed a conversation so presence updates are authorized between Alice and Bob.
  await send(alice, bob.user._id, "hello before fallback");

  let rejectedUpgrades = 0;
  const targetUrl = new URL(ctx.baseUrl);
  const proxy = http.createServer((req, res) => {
    const upstream = http.request(
      {
        hostname: targetUrl.hostname,
        port: targetUrl.port,
        path: req.url,
        method: req.method,
        headers: req.headers,
      },
      (upstreamRes) => {
        res.writeHead(upstreamRes.statusCode || 502, upstreamRes.headers);
        upstreamRes.pipe(res);
      }
    );
    upstream.on("error", () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    req.pipe(upstream);
  });
  proxy.on("upgrade", (_req, socket) => {
    rejectedUpgrades += 1;
    socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
    socket.destroy();
  });

  await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  const proxyAddr = proxy.address();
  const proxyUrl = `http://127.0.0.1:${proxyAddr.port}`;

  const bobSocket = ctx.connectSocket(bob.cookieHeader);
  await waitForConnect(bobSocket);
  const aliceOnlinePromise = waitForEvent(bobSocket, "presenceUpdate", 5000);

  const aliceSocket = ioClient(proxyUrl, {
    transports: ["websocket", "polling"],
    tryAllTransports: true,
    closeOnBeforeunload: true,
    extraHeaders: {
      Cookie: alice.cookieHeader,
      Origin: ctx.config.origins[0],
    },
    reconnection: false,
    timeout: 5000,
  });

  try {
    await waitForConnect(aliceSocket, 5000);
    assert.ok(rejectedUpgrades >= 1, "expected initial WebSocket upgrade to fail at proxy");
    assert.equal(aliceSocket.io.engine.transport.name, "polling");

    const presence = await aliceOnlinePromise;
    assert.equal(presence.userId, String(alice.user._id));
    assert.equal(presence.online, true);

    const serverSocket = ctx.io.sockets.sockets.get(aliceSocket.id);
    assert.ok(serverSocket?.rooms.has(`user:${alice.user._id}`));
  } finally {
    aliceSocket.disconnect();
    bobSocket.disconnect();
    await new Promise((resolve) => proxy.close(resolve));
  }
});
