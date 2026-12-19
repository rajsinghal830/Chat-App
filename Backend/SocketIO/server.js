import { Server } from "socket.io";
import * as cookie from "cookie";
import Conversation from "../models/conversation.model.js";
import Message from "../models/message.model.js";
import User from "../models/user.model.js";
import { verifySessionToken, getSessionStates } from "../lib/session.js";
import { getIo, sessionRoom, setIo, userRoom } from "../lib/realtime.js";
import { isOriginAllowed } from "../middleware/security.js";
import { isValidObjectId, normalizeOrigin } from "../lib/validate.js";
import { logger as defaultLogger, summarizeError } from "../config/logger.js";

const CONNECT_WINDOW_MS = 60 * 1000;
const CONNECT_LIMIT_PER_WINDOW = 60;
const DEFAULT_SESSION_CHECK_INTERVAL_MS = 15 * 1000;

function createConnectionThrottle(config) {
  const attempts = new Map();

  return function allowConnection(ip) {
    if (!config.rateLimitEnabled) return true;
    const key = ip || "unknown";
    const now = Date.now();
    const entry = attempts.get(key);
    if (!entry || entry.resetAt <= now) {
      attempts.set(key, { count: 1, resetAt: now + CONNECT_WINDOW_MS });
      if (attempts.size > 10000) {
        for (const [attemptKey, value] of attempts) {
          if (value.resetAt <= now) attempts.delete(attemptKey);
        }
      }
      return true;
    }
    if (entry.count >= CONNECT_LIMIT_PER_WINDOW) return false;
    entry.count += 1;
    return true;
  };
}

function buildSocketCors(config) {
  return {
    origin(origin, callback) {
      if (!origin) return callback(null, true);
      const normalized = normalizeOrigin(origin);
      return callback(null, Boolean(normalized && config.origins.includes(normalized)));
    },
    credentials: true,
  };
}

// Single-instance presence lookup used by the HTTP controllers. In a
// multi-instance deployment this must be backed by a shared presence store.
let currentOnlineSockets = null;

export function isUserOnline(userId) {
  return Boolean(currentOnlineSockets?.has(String(userId)));
}

export function createSocketServer(httpServer, options = {}) {
  const config = options.config;
  if (!config) throw new Error("createSocketServer requires a validated config");
  const logger = options.logger || defaultLogger;
  const sessionCheckIntervalMs = options.sessionCheckIntervalMs || DEFAULT_SESSION_CHECK_INTERVAL_MS;

  const allowConnection = createConnectionThrottle(config);
  /** @type {Map<string, Set<string>>} userId -> socket ids across all open tabs */
  const onlineSockets = new Map();
  currentOnlineSockets = onlineSockets;

  async function isAuthorizedPeer(userId, peerId) {
    if (userId === peerId) return false;
    const conversation = await Conversation.exists({
      members: { $all: [userId, peerId], $size: 2 },
    });
    return Boolean(conversation);
  }

  async function deliverPendingMessages(userId) {
    const receiverId = String(userId);
    const filter = {
      receiverId,
      deliveredAt: null,
      deletedForEveryoneAt: null,
      deletedFor: { $ne: userId },
    };
    try {
      const senders = await Message.distinct("senderId", filter);
      if (senders.length === 0) return;
      const deliveredAt = new Date();
      const result = await Message.updateMany(filter, { $set: { deliveredAt } });
      if (!result.modifiedCount) return;
      for (const senderId of senders) {
        io.to(userRoom(String(senderId))).emit("messagesDelivered", {
          recipientId: receiverId,
          deliveredAt: deliveredAt.toISOString(),
        });
      }
    } catch (error) {
      logger.warn("delivery_backfill_failed", { error: summarizeError(error) });
    }
  }

  async function loadPeerPresence(peerIds) {
    const users = await User.find({ _id: { $in: peerIds } })
      .select("showLastSeen lastSeenAt")
      .lean();
    return new Map(users.map((user) => [String(user._id), user]));
  }

  const io = new Server(httpServer, {
    cors: buildSocketCors(config),
    maxHttpBufferSize: 10 * 1024,
    allowRequest(req, callback) {
      const origin = req.headers?.origin;
      if (origin && !isOriginAllowed(origin, config)) {
        return callback("Origin not allowed", false);
      }
      const remoteAddress = req.socket?.remoteAddress || "unknown";
      if (!allowConnection(remoteAddress)) {
        return callback("Too many connection attempts", false);
      }
      return callback(null, true);
    },
  });

  async function getAuthorizedPeerIds(userId) {
    const conversations = await Conversation.find({ members: userId }).select("members").lean();
    const peers = new Set();
    for (const conversation of conversations) {
      for (const member of conversation.members || []) {
        const memberId = String(member);
        if (memberId !== userId) peers.add(memberId);
      }
    }
    return [...peers];
  }

  function emitPresenceUpdateToPeers(peers, event, payload) {
    for (const peerId of peers) {
      io.to(userRoom(peerId)).emit(event, payload);
    }
  }

  async function emitToAuthorizedPeers(userId, event, payload) {
    let peers;
    try {
      peers = await getAuthorizedPeerIds(userId);
    } catch (error) {
      logger.warn("presence_lookup_failed", { error: summarizeError(error) });
      return;
    }
    emitPresenceUpdateToPeers(peers, event, payload);
  }

  async function initializePresence(socket, userId, wasOnline) {
    let peers = null;
    try {
      peers = await getAuthorizedPeerIds(userId);
      const onlinePeers = peers.filter((peerId) => onlineSockets.has(peerId));
      socket.emit("onlineUsers", onlinePeers);
      const presence = await loadPeerPresence(peers);
      socket.emit(
        "presenceState",
        peers.map((peerId) => {
          const user = presence.get(peerId);
          const showLastSeen = user?.showLastSeen !== false;
          return {
            userId: peerId,
            online: onlineSockets.has(peerId),
            lastSeenAt: showLastSeen && user?.lastSeenAt ? new Date(user.lastSeenAt).toISOString() : null,
          };
        })
      );
    } catch (error) {
      logger.warn("presence_lookup_failed", { error: summarizeError(error) });
    }
    if (!wasOnline) {
      if (peers) {
        // Reuse the peer list already loaded above instead of querying again.
        emitPresenceUpdateToPeers(peers, "presenceUpdate", { userId, online: true, lastSeenAt: null });
      } else {
        await emitToAuthorizedPeers(userId, "presenceUpdate", { userId, online: true, lastSeenAt: null });
      }
    }
  }

  async function handleDisconnect(socketId, userId) {
    const sockets = onlineSockets.get(userId);
    if (!sockets) return;
    sockets.delete(socketId);
    if (sockets.size > 0) return; // another tab is still open
    onlineSockets.delete(userId);

    let lastSeenAt = new Date();
    let visibleLastSeen = lastSeenAt;
    try {
      const updated = await User.findOneAndUpdate(
        { _id: userId },
        { $set: { lastSeenAt } },
        { new: true, projection: { showLastSeen: 1, lastSeenAt: 1 } }
      ).lean();
      if (updated?.showLastSeen === false) visibleLastSeen = null;
    } catch (error) {
      logger.warn("last_seen_update_failed", { error: summarizeError(error) });
    }
    await emitToAuthorizedPeers(userId, "presenceUpdate", {
      userId,
      online: false,
      lastSeenAt: visibleLastSeen ? lastSeenAt.toISOString() : null,
    });
  }

  io.use(async (socket, next) => {
    try {
      const cookies = cookie.parse(socket.handshake.headers?.cookie || "");
      const token = cookies[config.cookieName];
      const session = await verifySessionToken(token, config);
      if (!session) return next(new Error("unauthorized"));
      socket.data.user = session.user;
      socket.data.sessionId = session.sessionId;
      socket.data.expiresAt = session.expiresAt;
      return next();
    } catch (error) {
      if (error?.status === 503) return next(new Error("service_unavailable"));
      return next(new Error("unauthorized"));
    }
  });

  io.on("connection", (socket) => {
    const userId = String(socket.data.user._id);
    const sessionId = socket.data.sessionId;

    socket.join(userRoom(userId));
    socket.join(sessionRoom(sessionId));

    let sockets = onlineSockets.get(userId);
    const wasOnline = Boolean(sockets && sockets.size > 0);
    if (!sockets) {
      sockets = new Set();
      onlineSockets.set(userId, sockets);
    }
    sockets.add(socket.id);

    void initializePresence(socket, userId, wasOnline);
    void deliverPendingMessages(userId);

    // Typing is ephemeral and never stored. Only the other participant can
    // receive it, and updates are throttled per socket.
    const typingPeers = new Set();
    let lastTypingAt = 0;
    let pendingTypingPayload = null;
    let pendingTypingTimer = null;

    const processTyping = async (payload) => {
      if (!payload || typeof payload !== "object") return;
      const peerId = String(payload.peerId || "");
      if (!isValidObjectId(peerId) || peerId === userId) return;
      if (typeof payload.isTyping !== "boolean") return;
      try {
        if (!(await isAuthorizedPeer(userId, peerId))) return;
      } catch (error) {
        logger.warn("typing_authorization_failed", { error: summarizeError(error) });
        return;
      }
      if (payload.isTyping) typingPeers.add(peerId);
      else typingPeers.delete(peerId);
      io.to(userRoom(peerId)).emit("typingUpdate", {
        userId,
        isTyping: payload.isTyping,
      });
    };

    socket.on("typing", (payload) => {
      const now = Date.now();
      const elapsed = now - lastTypingAt;
      if (elapsed >= 400) {
        lastTypingAt = now;
        void processTyping(payload);
        return;
      }
      // Trailing throttle: keep only the latest payload and deliver it once
      // the window closes, so true -> false transitions are never dropped.
      pendingTypingPayload = payload;
      if (pendingTypingTimer) return;
      pendingTypingTimer = setTimeout(() => {
        pendingTypingTimer = null;
        const next = pendingTypingPayload;
        pendingTypingPayload = null;
        if (!next) return;
        lastTypingAt = Date.now();
        void processTyping(next);
      }, 400 - elapsed);
    });

    socket.on("disconnect", () => {
      if (pendingTypingTimer) {
        clearTimeout(pendingTypingTimer);
        pendingTypingTimer = null;
        pendingTypingPayload = null;
      }
      for (const peerId of typingPeers) {
        io.to(userRoom(peerId)).emit("typingUpdate", { userId, isTyping: false });
      }
      typingPeers.clear();
      void handleDisconnect(socket.id, userId);
    });
  });

  let reaping = false;
  async function reapInactiveSessions() {
    if (reaping) return;
    reaping = true;
    try {
      const sockets = [...io.sockets.sockets.values()];
      if (sockets.length === 0) return;

      const sessionIds = new Set();
      for (const socket of sockets) {
        if (socket.data.sessionId) sessionIds.add(socket.data.sessionId);
      }
      if (sessionIds.size === 0) return;

      let states;
      try {
        states = await getSessionStates([...sessionIds]);
      } catch (error) {
        // Keep sockets connected through transient database errors.
        logger.warn("session_reaper_deferred", { error: summarizeError(error) });
        return;
      }

      const now = Date.now();
      let disconnected = 0;
      for (const sessionId of sessionIds) {
        const state = states.get(sessionId);
        const expiresAtMs = state?.expiresAt ? new Date(state.expiresAt).getTime() : 0;
        const isActive = Boolean(state) && !state.revokedAt && expiresAtMs > now;
        if (isActive) continue;
        const expired = !state || expiresAtMs <= now;
        const room = sessionRoom(sessionId);
        io.to(room).emit("sessionRevoked", { reason: expired ? "session_expired" : "session_revoked" });
        io.in(room).disconnectSockets(true);
        disconnected += 1;
      }
      if (disconnected > 0) {
        logger.info("sockets_disconnected_after_session_end", { sessions: disconnected });
      }
    } finally {
      reaping = false;
    }
  }

  const reaperTimer = setInterval(() => {
    void reapInactiveSessions();
  }, sessionCheckIntervalMs);
  if (typeof reaperTimer.unref === "function") reaperTimer.unref();
  io.sessionReaper = reaperTimer;
  // Exposed for syncConversationPresence so newly created conversations can
  // learn each other's presence without broadcasting to unrelated users.
  io.onlineSockets = onlineSockets;

  setIo(io);
  return io;
}

// Called after a conversation between userId and peerId exists. Only these two
// users receive the update, and only about each other; no other online state is
// disclosed.
export function syncConversationPresence(userId, peerId) {
  const io = getIo();
  const onlineSockets = io?.onlineSockets;
  if (!io || !onlineSockets) return;
  const a = String(userId);
  const b = String(peerId);
  io.to(userRoom(a)).emit("presenceUpdate", { userId: b, online: onlineSockets.has(b) });
  io.to(userRoom(b)).emit("presenceUpdate", { userId: a, online: onlineSockets.has(a) });
}

export async function closeSocketServer(io) {
  if (!io) return;
  if (io.sessionReaper) {
    clearInterval(io.sessionReaper);
    io.sessionReaper = null;
  }
  await new Promise((resolve) => {
    io.close(() => resolve());
  });
  currentOnlineSockets = null;
  setIo(null);
}

export default createSocketServer;
