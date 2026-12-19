import http from "node:http";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import request from "supertest";
import { io as createClient } from "socket.io-client";

export const TEST_JWT_SECRET = "test-only-secret-0123456789abcdef0123456789abcdef";

export function createSilentLogger() {
  const entries = [];
  const record = (level) => (event, fields) => {
    entries.push({ level, event, fields });
  };
  return {
    entries,
    info: record("info"),
    warn: record("warn"),
    error: record("error"),
    debug: record("debug"),
  };
}

export function extractCookies(response) {
  const cookies = {};
  for (const raw of response.headers["set-cookie"] || []) {
    const [pair] = raw.split(";");
    const separator = pair.indexOf("=");
    if (separator > 0) {
      cookies[pair.slice(0, separator)] = decodeURIComponent(pair.slice(separator + 1));
    }
  }
  return cookies;
}

export function cookieHeaderFrom(cookies) {
  return Object.entries(cookies)
    .map(([name, value]) => `${name}=${value}`)
    .join("; ");
}

export function authHeaders(session) {
  const headers = {
    Cookie: cookieHeaderFrom(session.cookies),
  };
  if (session.cookies.csrf_token) {
    headers["x-csrf-token"] = session.cookies.csrf_token;
  }
  return headers;
}

export async function createTestContext(options = {}) {
  process.env.NODE_ENV = "test";
  process.env.JWT_TOKEN = TEST_JWT_SECRET;
  process.env.CLIENT_ORIGIN = options.clientOrigin || "http://localhost:3001";
  process.env.RATE_LIMIT_DISABLED = "true";
  delete process.env.TRUST_PROXY;

  const mongod = await MongoMemoryServer.create();
  const mongoUri = mongod.getUri("chatapp_test");
  process.env.MONGODB_URI = mongoUri;

  const { resetConfigForTests, getConfig, loadConfig } = await import("../config/env.js");
  resetConfigForTests();
  const config = options.configOverride
    ? { ...getConfig(), ...options.configOverride }
    : getConfig();

  const { connectDatabase } = await import("../config/db.js");
  await connectDatabase(config);

  const { default: User } = await import("../models/user.model.js");
  const { default: Session } = await import("../models/session.model.js");
  const { default: Conversation } = await import("../models/conversation.model.js");
  const { default: Message } = await import("../models/message.model.js");
  await Promise.all([User.init(), Session.init(), Conversation.init(), Message.init()]);

  const { createApp } = await import("../app.js");
  const { createSocketServer, closeSocketServer } = await import("../SocketIO/server.js");
  const logger = createSilentLogger();
  const app = createApp({ config, logger });

  const httpServer = http.createServer(app);
  await new Promise((resolve) =>
    httpServer.listen(options.port ?? 0, "127.0.0.1", resolve)
  );
  const { port } = httpServer.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const io = createSocketServer(httpServer, {
    config,
    logger,
    sessionCheckIntervalMs: options.sessionCheckIntervalMs || 60_000,
  });

  const sockets = new Set();

  function connectSocket(cookie, extraHeaders = {}, opts = {}) {
    const socket = createClient(baseUrl, {
      transports: ["websocket"],
      extraHeaders: {
        ...(cookie ? { Cookie: cookie } : {}),
        ...extraHeaders,
      },
      reconnection: false,
      forceNew: true,
      timeout: 4000,
      ...opts,
    });
    sockets.add(socket);
    socket.on("disconnect", () => {
      if (!socket.connected) sockets.delete(socket);
    });
    return socket;
  }

  async function signup({ fullname = "Test User", email, password = "password123" } = {}) {
    const uniqueEmail = email || `user-${Math.random().toString(36).slice(2)}@example.com`;
    const response = await request(baseUrl)
      .post("/api/user/signup")
      .send({ fullname, email: uniqueEmail, password, confirmPassword: password });
    return {
      response,
      user: response.body?.user,
      cookies: extractCookies(response),
      cookieHeader: cookieHeaderFrom(extractCookies(response)),
    };
  }

  async function login(email, password) {
    const response = await request(baseUrl)
      .post("/api/user/login")
      .send({ email, password });
    return {
      response,
      user: response.body?.user,
      cookies: extractCookies(response),
      cookieHeader: cookieHeaderFrom(extractCookies(response)),
    };
  }

  async function close() {
    for (const socket of sockets) {
      socket.removeAllListeners();
      socket.disconnect();
    }
    sockets.clear();
    await closeSocketServer(io);
    if (httpServer.listening) {
      await new Promise((resolve) => httpServer.close(resolve));
    }
    await mongoose.disconnect();
    await mongod.stop();
  }

  return {
    app,
    config,
    logger,
    httpServer,
    io,
    baseUrl,
    mongod,
    mongoUri,
    User,
    Session,
    Conversation,
    Message,
    request: () => request(baseUrl),
    connectSocket,
    signup,
    login,
    close,
    loadConfig,
  };
}

export function waitForEvent(socket, event, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, onEvent);
      reject(new Error(`Timed out waiting for socket event: ${event}`));
    }, timeoutMs);
    function onEvent(payload) {
      clearTimeout(timer);
      resolve(payload);
    }
    socket.once(event, onEvent);
  });
}

export function waitForConnect(socket, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error("Timed out waiting for socket connect"));
    }, timeoutMs);
    socket.once("connect", () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.once("connect_error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

export function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
