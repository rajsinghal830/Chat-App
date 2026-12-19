import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import Message, { MESSAGE_MAX_LENGTH, messageVisibleTo, toPublicMessage } from "../models/message.model.js";
import Conversation, { canonicalPair } from "../models/conversation.model.js";
import User, { toPublicProfile } from "../models/user.model.js";
import { asyncHandler, badRequest, conflict, forbidden, notFound } from "../lib/errors.js";
import { decodeMessageCursor, encodeMessageCursor } from "../lib/cursor.js";
import { parseBoundedInt, isValidObjectId, isPlainObject, readString, escapeRegex } from "../lib/validate.js";
import { emitToUser } from "../lib/realtime.js";
import { isUserOnline, syncConversationPresence } from "../SocketIO/server.js";
import { getConfig } from "../config/env.js";

const CLIENT_MESSAGE_ID_PATTERN = /^[A-Za-z0-9_-]{8,100}$/;
const SEARCH_MAX_LENGTH = 100;
const REPLY_SNAPSHOT_LENGTH = 240;

// pairKey -> conversation _id. Conversations are never deleted or re-keyed in
// ChatApp, so this bounded read-through metadata cache is safe to keep in
// memory. It only skips the conversation lookup on the send hot path; every
// message is still validated, persisted and acknowledged against MongoDB.
const CONVERSATION_CACHE_MAX = 5000;
const conversationIdCache = new Map();

function getCachedConversationId(pairKey) {
  return conversationIdCache.get(pairKey);
}

function rememberConversation(pairKey, conversationId) {
  if (conversationIdCache.has(pairKey)) conversationIdCache.delete(pairKey);
  conversationIdCache.set(pairKey, conversationId);
  if (conversationIdCache.size > CONVERSATION_CACHE_MAX) {
    conversationIdCache.delete(conversationIdCache.keys().next().value);
  }
}

function requireObjectId(value, field) {
  if (!isValidObjectId(value)) {
    throw badRequest("INVALID_RECIPIENT", `${field} is not a valid user id`);
  }
  return String(value);
}

function requireMessageId(value) {
  if (!isValidObjectId(value)) {
    throw badRequest("INVALID_MESSAGE_ID", "Message id is invalid");
  }
  return String(value);
}

function pairFilter(userId, peerId) {
  return {
    $or: [
      { senderId: userId, receiverId: peerId },
      { senderId: peerId, receiverId: userId },
    ],
  };
}

function cursorFilter(cursor) {
  if (!cursor) return null;
  return {
    $or: [
      { createdAt: { $lt: cursor.createdAt } },
      { createdAt: cursor.createdAt, _id: { $lt: new mongoose.Types.ObjectId(cursor.id) } },
    ],
  };
}

function combineFilters(...filters) {
  const usable = filters.filter(Boolean);
  if (usable.length === 0) return {};
  if (usable.length === 1) return usable[0];
  return { $and: usable };
}

async function getOrCreateConversation(senderId, receiverId, knownConversation = undefined) {
  const pair = canonicalPair(senderId, receiverId);

  // Callers that already looked up the canonical conversation can pass its
  // value to avoid repeating the same query.
  let conversation =
    knownConversation !== undefined ? knownConversation : await Conversation.findOne({ pairKey: pair.pairKey }).lean();
  if (conversation) return conversation;

  // Adopt a legacy conversation (members only, no pairKey) instead of creating a second one.
  const legacy = await Conversation.findOne({
    members: { $all: [senderId, receiverId], $size: 2 },
    $or: [{ pairKey: { $exists: false } }, { pairKey: null }],
  });
  if (legacy) {
    try {
      const adopted = await Conversation.findOneAndUpdate(
        { _id: legacy._id, $or: [{ pairKey: { $exists: false } }, { pairKey: null }] },
        { $set: pair },
        { new: true }
      );
      if (adopted) return adopted;
      conversation = await Conversation.findOne({ pairKey: pair.pairKey });
      if (conversation) return conversation;
    } catch (error) {
      if (error?.code !== 11000) throw error;
      conversation = await Conversation.findOne({ pairKey: pair.pairKey });
      if (conversation) return conversation;
    }
  }

  try {
    return await Conversation.findOneAndUpdate(
      { pairKey: pair.pairKey },
      { $setOnInsert: { members: pair.members, pairKey: pair.pairKey } },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );
  } catch (error) {
    if (error?.code === 11000) {
      const existing = await Conversation.findOne({ pairKey: pair.pairKey });
      if (existing) return existing;
    }
    throw error;
  }
}

function validateMessageInput(body) {
  if (!isPlainObject(body)) {
    throw badRequest("INVALID_BODY", "Request body must be a JSON object");
  }
  const rawMessage = readString(body.message);
  if (typeof rawMessage !== "string") {
    throw badRequest("INVALID_MESSAGE", "Message must be a string");
  }
  const message = rawMessage.trim();
  if (message.length === 0) {
    throw badRequest("EMPTY_MESSAGE", "Message cannot be empty");
  }
  if (message.length > MESSAGE_MAX_LENGTH) {
    throw badRequest("MESSAGE_TOO_LONG", `Message must be at most ${MESSAGE_MAX_LENGTH} characters`);
  }

  let clientMessageId;
  if (body.clientMessageId === undefined || body.clientMessageId === null) {
    clientMessageId = randomUUID();
  } else {
    const rawId = readString(body.clientMessageId);
    if (!rawId || !CLIENT_MESSAGE_ID_PATTERN.test(rawId)) {
      throw badRequest("INVALID_CLIENT_MESSAGE_ID", "clientMessageId is invalid");
    }
    clientMessageId = rawId;
  }

  let replyToId = null;
  if (body.replyToId !== undefined && body.replyToId !== null) {
    replyToId = readString(body.replyToId);
    if (!replyToId || !isValidObjectId(replyToId)) {
      throw badRequest("INVALID_REPLY", "replyToId is invalid");
    }
  }

  return { message, clientMessageId, replyToId };
}

function receiverMatches(message, receiverId) {
  return String(message.receiverId) === String(receiverId);
}

async function loadReplySnapshot(replyToId, senderId, receiverId) {
  if (!replyToId) return null;
  const original = await Message.findById(replyToId).lean();
  if (!original) {
    throw notFound("REPLY_NOT_FOUND", "The message you are replying to was not found");
  }
  const participants = new Set([String(original.senderId), String(original.receiverId)]);
  if (!participants.has(String(senderId)) || !participants.has(String(receiverId))) {
    throw forbidden("REPLY_NOT_ALLOWED", "You cannot reply to that message");
  }
  if (original.deletedForEveryoneAt || (original.deletedFor || []).some((id) => String(id) === String(senderId))) {
    throw badRequest("REPLY_UNAVAILABLE", "That message is no longer available");
  }
  return {
    _id: original._id,
    senderId: original.senderId,
    message: String(original.message || "").slice(0, REPLY_SNAPSHOT_LENGTH),
  };
}

async function emitReadReceipts(readerId, senderId, readAt) {
  const deliveredAt = new Date();
  const [delivered, read] = await Promise.all([
    Message.updateMany(
      { senderId, receiverId: readerId, deliveredAt: null, deletedForEveryoneAt: null },
      { $set: { deliveredAt } }
    ),
    Message.updateMany(
      { senderId, receiverId: readerId, readAt: null, deletedForEveryoneAt: null },
      { $set: { readAt } }
    ),
  ]);
  if (delivered.modifiedCount > 0) {
    emitToUser(senderId, "messagesDelivered", { recipientId: String(readerId), deliveredAt: deliveredAt.toISOString() });
  }
  if (read.modifiedCount > 0) {
    emitToUser(senderId, "messagesRead", { readerId: String(readerId), readAt: readAt.toISOString() });
  }
}

export const sendMessage = asyncHandler(async (req, res) => {
  const receiverId = requireObjectId(req.params.id, "Recipient id");
  const senderId = req.user._id;

  if (receiverId === String(senderId)) {
    throw badRequest("SELF_CHAT_NOT_ALLOWED", "You cannot send a message to yourself");
  }

  const { message, clientMessageId, replyToId } = validateMessageInput(req.body);
  const pair = canonicalPair(senderId, receiverId);

  // Hot path (repeat conversation on this process): the immutable conversation
  // id comes from the bounded cache, so a message needs only auth, insert and
  // the lastMessageAt update. Idempotency is still enforced by the unique
  // (senderId, clientMessageId) index; a duplicate insert resolves to the
  // original message below.
  //
  // Cold path (first observed conversation on this process): check the
  // idempotency key and canonical conversation in parallel, validate the
  // recipient before creating any conversation (so a conflicting or invalid
  // request never leaves a phantom conversation), then create/adopt the
  // canonical conversation.
  let conversationId = getCachedConversationId(pair.pairKey);
  let replyTo = null;
  let conversationCreated = false;

  if (conversationId === undefined) {
    const replyPromise = loadReplySnapshot(replyToId, senderId, receiverId).then(
      (value) => ({ ok: true, value }),
      (error) => ({ ok: false, error })
    );
    const [existing, knownConversation] = await Promise.all([
      Message.findOne({ senderId, clientMessageId }).lean(),
      Conversation.findOne({ pairKey: pair.pairKey }).lean(),
    ]);

    if (existing) {
      if (!receiverMatches(existing, receiverId)) {
        throw conflict("CLIENT_MESSAGE_ID_CONFLICT", "clientMessageId was already used for another recipient");
      }
      return res.status(200).json(toPublicMessage(existing));
    }

    if (!knownConversation) {
      const recipientExists = await User.exists({ _id: receiverId });
      if (!recipientExists) {
        throw notFound("RECIPIENT_NOT_FOUND", "Recipient not found");
      }
    }

    const replyOutcome = await replyPromise;
    if (!replyOutcome.ok) throw replyOutcome.error;
    replyTo = replyOutcome.value;

    if (knownConversation) {
      // An existing canonical conversation proves both participants existed:
      // users cannot be deleted and conversations are only created after the
      // recipient existence check.
      conversationId = knownConversation._id;
    } else {
      const conversation = await getOrCreateConversation(senderId, receiverId, null);
      conversationId = conversation._id;
      conversationCreated = true;
    }
    rememberConversation(pair.pairKey, conversationId);
  } else if (replyToId) {
    replyTo = await loadReplySnapshot(replyToId, senderId, receiverId);
  }

  const deliveredAt = isUserOnline(receiverId) ? new Date() : null;

  // Build the exact document the schema would persist, but hand it straight to
  // the driver: all validation already happened above, so the Mongoose
  // Document/casting layer would only add per-message CPU under load.
  const now = new Date();
  let saved = {
    _id: new mongoose.Types.ObjectId(),
    conversationId:
      conversationId instanceof mongoose.Types.ObjectId ? conversationId : new mongoose.Types.ObjectId(conversationId),
    senderId: new mongoose.Types.ObjectId(senderId),
    receiverId: new mongoose.Types.ObjectId(receiverId),
    message,
    clientMessageId,
    readAt: null,
    deliveredAt,
    editedAt: null,
    deletedForEveryoneAt: null,
    deletedFor: [],
    replyTo: replyTo
      ? {
          _id: new mongoose.Types.ObjectId(replyTo._id),
          senderId: new mongoose.Types.ObjectId(replyTo.senderId),
          message: replyTo.message,
        }
      : null,
    createdAt: now,
    updatedAt: now,
    __v: 0,
  };
  try {
    // Persist first, then emit and return. Concurrent retries with the same
    // clientMessageId race on the unique index; the winner inserts, losers
    // return the stored original below.
    await Message.collection.insertOne(saved);
  } catch (error) {
    if (error?.code === 11000) {
      const duplicate = await Message.findOne({ senderId, clientMessageId }).lean();
      if (duplicate) {
        if (!receiverMatches(duplicate, receiverId)) {
          throw conflict("CLIENT_MESSAGE_ID_CONFLICT", "clientMessageId was already used for another recipient");
        }
        return res.status(200).json(toPublicMessage(duplicate));
      }
    }
    throw error;
  }

  // Same $max update Mongoose issued (with its automatic updatedAt), using the
  // driver directly for the same reason as the insert above.
  await Conversation.collection.updateOne(
    { _id: saved.conversationId },
    {
      $max: { lastMessageAt: saved.createdAt },
      $set: { updatedAt: new Date() },
    }
  );

  const payload = toPublicMessage(saved);
  emitToUser(receiverId, "newMessage", payload);
  // Keep the sender's other tabs in sync; the originating tab deduplicates by id.
  emitToUser(senderId, "newMessage", payload);
  // Only a newly created conversation needs the presence handshake: users who
  // already knew each other exchanged presence when their sockets connected.
  // Repeating these broadcasts on every message was pure socket overhead.
  if (conversationCreated) {
    syncConversationPresence(senderId, receiverId);
  }

  res.status(201).json(payload);
});

export const getMessage = asyncHandler(async (req, res) => {
  const config = getConfig();
  const peerId = requireObjectId(req.params.id, "Chat user id");
  const userId = req.user._id;

  if (peerId === String(userId)) {
    throw badRequest("SELF_CHAT_NOT_ALLOWED", "Self conversations are not supported");
  }

  const peerExists = await User.exists({ _id: peerId });
  if (!peerExists) {
    throw notFound("USER_NOT_FOUND", "User not found");
  }

  const limit = parseBoundedInt(req.query.limit, config.messagePageSize, 1, config.messageMaxPageSize);
  const cursor = req.query.cursor ? decodeMessageCursor(req.query.cursor) : null;

  const filter = combineFilters(
    pairFilter(userId, peerId),
    messageVisibleTo(userId),
    cursorFilter(cursor)
  );

  // Opening a conversation reads the peer's messages currently stored for it.
  await emitReadReceipts(userId, peerId, new Date());

  const docs = await Message.find(filter)
    .sort({ createdAt: -1, _id: -1 })
    .limit(limit + 1)
    .lean();

  const hasMore = docs.length > limit;
  const page = hasMore ? docs.slice(0, limit) : docs;
  const oldest = page[page.length - 1];
  const nextCursor = hasMore && oldest ? encodeMessageCursor(oldest) : null;

  res.status(200).json({
    messages: page.reverse().map(toPublicMessage),
    nextCursor,
    hasMore,
  });
});

export const markRead = asyncHandler(async (req, res) => {
  const peerId = requireObjectId(req.params.id, "Chat user id");
  const userId = req.user._id;
  if (peerId === String(userId)) {
    throw badRequest("SELF_CHAT_NOT_ALLOWED", "Self conversations are not supported");
  }
  const readAt = new Date();
  const unread = await Message.countDocuments({
    senderId: peerId,
    receiverId: userId,
    readAt: null,
    deletedForEveryoneAt: null,
  });
  // emitReadReceipts performs the delivered/read updates itself and emits the
  // corresponding socket events, so the sender's UI can update immediately.
  await emitReadReceipts(userId, peerId, readAt);
  res.status(200).json({ read: unread });
});

export const editMessage = asyncHandler(async (req, res) => {
  const messageId = requireMessageId(req.params.id);
  const userId = req.user._id;
  if (!isPlainObject(req.body)) {
    throw badRequest("INVALID_BODY", "Request body must be a JSON object");
  }
  const rawMessage = readString(req.body.message);
  if (typeof rawMessage !== "string") {
    throw badRequest("INVALID_MESSAGE", "Message must be a string");
  }
  const message = rawMessage.trim();
  if (message.length === 0) {
    throw badRequest("EMPTY_MESSAGE", "Message cannot be empty");
  }
  if (message.length > MESSAGE_MAX_LENGTH) {
    throw badRequest("MESSAGE_TOO_LONG", `Message must be at most ${MESSAGE_MAX_LENGTH} characters`);
  }

  const existing = await Message.findById(messageId);
  if (!existing) throw notFound("MESSAGE_NOT_FOUND", "Message not found");
  if (String(existing.senderId) !== String(userId)) {
    throw forbidden("NOT_MESSAGE_OWNER", "You can only edit your own messages");
  }
  if (existing.deletedForEveryoneAt) {
    throw badRequest("MESSAGE_DELETED", "Deleted messages cannot be edited");
  }

  existing.message = message;
  existing.editedAt = new Date();
  await existing.save();

  const payload = toPublicMessage(existing);
  emitToUser(String(existing.receiverId), "messageUpdated", payload);
  emitToUser(String(existing.senderId), "messageUpdated", payload);
  res.status(200).json(payload);
});

export const deleteMessage = asyncHandler(async (req, res) => {
  const messageId = requireMessageId(req.params.id);
  const userId = String(req.user._id);
  const scope = req.query.scope === undefined ? "me" : req.query.scope;
  if (scope !== "me" && scope !== "everyone") {
    throw badRequest("INVALID_SCOPE", "scope must be 'me' or 'everyone'");
  }

  const existing = await Message.findById(messageId);
  if (!existing) throw notFound("MESSAGE_NOT_FOUND", "Message not found");
  const isSender = String(existing.senderId) === userId;
  const isReceiver = String(existing.receiverId) === userId;
  if (!isSender && !isReceiver) {
    throw notFound("MESSAGE_NOT_FOUND", "Message not found");
  }

  if (scope === "everyone") {
    if (!isSender) {
      throw forbidden("NOT_MESSAGE_OWNER", "You can only delete your own messages for everyone");
    }
    if (!existing.deletedForEveryoneAt) {
      existing.deletedForEveryoneAt = new Date();
      existing.message = "";
      await existing.save();
      const payload = {
        messageId: String(existing._id),
        scope: "everyone",
        senderId: String(existing.senderId),
        receiverId: String(existing.receiverId),
      };
      emitToUser(payload.receiverId, "messageDeleted", payload);
      emitToUser(payload.senderId, "messageDeleted", payload);
    }
    return res.status(200).json({ messageId, scope: "everyone" });
  }

  await Message.updateOne({ _id: messageId }, { $addToSet: { deletedFor: req.user._id } });
  const peerId = isSender ? String(existing.receiverId) : String(existing.senderId);
  emitToUser(userId, "messageDeleted", { messageId, scope: "me", peerId });
  res.status(200).json({ messageId, scope: "me" });
});

export const searchMessages = asyncHandler(async (req, res) => {
  const config = getConfig();
  const userId = req.user._id;
  const rawQuery = req.query.q;
  if (typeof rawQuery !== "string" || rawQuery.trim().length === 0) {
    throw badRequest("INVALID_SEARCH", "Search query is required");
  }
  const query = rawQuery.trim();
  if (query.length > SEARCH_MAX_LENGTH) {
    throw badRequest("INVALID_SEARCH", `Search query must be at most ${SEARCH_MAX_LENGTH} characters`);
  }

  let peerId = null;
  if (req.query.peerId !== undefined && req.query.peerId !== "") {
    peerId = requireObjectId(req.query.peerId, "Chat user id");
    if (peerId === String(userId)) {
      throw badRequest("SELF_CHAT_NOT_ALLOWED", "Self conversations are not supported");
    }
  }

  const limit = parseBoundedInt(req.query.limit, config.messagePageSize, 1, config.messageMaxPageSize);
  const cursor = req.query.cursor ? decodeMessageCursor(req.query.cursor) : null;
  const pattern = new RegExp(escapeRegex(query), "i");

  const filter = combineFilters(
    peerId
      ? pairFilter(userId, peerId)
      : {
          $or: [
            { senderId: userId },
            { receiverId: userId },
          ],
        },
    messageVisibleTo(userId),
    { deletedForEveryoneAt: null },
    { message: pattern },
    cursorFilter(cursor)
  );

  const docs = await Message.find(filter)
    .sort({ createdAt: -1, _id: -1 })
    .limit(limit + 1)
    .lean();
  const hasMore = docs.length > limit;
  const page = hasMore ? docs.slice(0, limit) : docs;
  const oldest = page[page.length - 1];

  res.status(200).json({
    messages: page.reverse().map(toPublicMessage),
    nextCursor: hasMore && oldest ? encodeMessageCursor(oldest) : null,
    hasMore,
  });
});

export const getConversations = asyncHandler(async (req, res) => {
  const config = getConfig();
  const userId = String(req.user._id);
  const limit = parseBoundedInt(req.query.limit, config.messagePageSize, 1, config.messageMaxPageSize);

  const conversations = await Conversation.find({ members: req.user._id })
    .sort({ lastMessageAt: -1, _id: -1 })
    .limit(limit)
    .lean();
  if (conversations.length === 0) {
    return res.status(200).json({ conversations: [] });
  }

  const peerIds = [];
  for (const conversation of conversations) {
    for (const member of conversation.members || []) {
      if (String(member) !== userId) peerIds.push(member);
    }
  }
  const peers = await User.find({ _id: { $in: peerIds } })
    .select("fullname email showLastSeen lastSeenAt")
    .lean();
  const peerMap = new Map(peers.map((peer) => [String(peer._id), toPublicProfile(peer)]));

  const latestRows = await Message.aggregate([
    {
      $match: {
        conversationId: { $in: conversations.map((conversation) => conversation._id) },
        deletedFor: { $ne: new mongoose.Types.ObjectId(userId) },
      },
    },
    { $sort: { createdAt: -1, _id: -1 } },
    { $group: { _id: "$conversationId", doc: { $first: "$$ROOT" } } },
  ]);
  const latestMap = new Map(latestRows.map((row) => [String(row._id), toPublicMessage(row.doc)]));

  const unreadRows = await Message.aggregate([
    {
      $match: {
        receiverId: new mongoose.Types.ObjectId(userId),
        readAt: null,
        deletedForEveryoneAt: null,
        senderId: { $ne: new mongoose.Types.ObjectId(userId) },
        deletedFor: { $ne: new mongoose.Types.ObjectId(userId) },
      },
    },
    { $group: { _id: "$senderId", count: { $sum: 1 } } },
  ]);
  const unreadMap = new Map(unreadRows.map((row) => [String(row._id), row.count]));

  const result = conversations
    .map((conversation) => {
      const peerId = (conversation.members || []).map(String).find((memberId) => memberId !== userId);
      const peer = peerMap.get(peerId) || null;
      if (!peer) return null;
      const lastMessage = latestMap.get(String(conversation._id)) || null;
      return {
        _id: String(conversation._id),
        peerId,
        peer,
        lastMessage,
        lastActivityAt: lastMessage?.createdAt || conversation.lastMessageAt || conversation.createdAt,
        unreadCount: unreadMap.get(peerId) || 0,
      };
    })
    .filter(Boolean);

  res.status(200).json({ conversations: result });
});

export const getUnreadCounts = asyncHandler(async (req, res) => {
  const userId = new mongoose.Types.ObjectId(req.user._id);
  const rows = await Message.aggregate([
    {
      $match: {
        receiverId: userId,
        readAt: null,
        deletedForEveryoneAt: null,
        senderId: { $ne: userId },
        deletedFor: { $ne: userId },
      },
    },
    { $group: { _id: "$senderId", count: { $sum: 1 } } },
  ]);

  const counts = {};
  let total = 0;
  for (const row of rows) {
    const key = String(row._id);
    counts[key] = row.count;
    total += row.count;
  }
  res.status(200).json({ counts, total });
});
