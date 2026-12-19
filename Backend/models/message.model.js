import mongoose from "mongoose";

export const MESSAGE_MAX_LENGTH = 4000;

const messageSchema = new mongoose.Schema(
  {
    conversationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Conversation",
      required: false,
      default: null,
    },
    senderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    receiverId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    message: {
      type: String,
      required: false,
      default: "",
      minlength: 0,
      maxlength: MESSAGE_MAX_LENGTH,
    },
    clientMessageId: {
      type: String,
      default: null,
      maxlength: 100,
    },
    readAt: {
      type: Date,
      default: null,
    },
    deliveredAt: {
      type: Date,
      default: null,
    },
    editedAt: {
      type: Date,
      default: null,
    },
    deletedForEveryoneAt: {
      type: Date,
      default: null,
    },
    // Per-user "delete for me". The content remains for the other participant.
    deletedFor: {
      type: [{ type: mongoose.Schema.Types.ObjectId, ref: "User" }],
      default: [],
    },
    // Snapshot of the quoted message at send time. Kept denormalized so reads
    // remain a single indexed query and editing the original does not rewrite
    // every reply.
    replyTo: {
      _id: { type: mongoose.Schema.Types.ObjectId, ref: "message" },
      senderId: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
      message: { type: String, maxlength: 240 },
    },
  },
  { timestamps: true }
);

// Cursor pagination by conversation and legacy-safe participant pair.
messageSchema.index({ conversationId: 1, createdAt: -1, _id: -1 });
messageSchema.index({ conversationId: 1, deletedForEveryoneAt: 1, createdAt: -1 });
messageSchema.index({ senderId: 1, receiverId: 1, createdAt: -1, _id: -1 });
messageSchema.index({ receiverId: 1, senderId: 1, createdAt: -1, _id: -1 });
messageSchema.index({ receiverId: 1, readAt: 1, senderId: 1 });
messageSchema.index({ receiverId: 1, deliveredAt: 1 });
// Idempotent retries: one message per sender-supplied client ID. Legacy messages
// have no clientMessageId and are excluded from the partial index.
messageSchema.index(
  { senderId: 1, clientMessageId: 1 },
  {
    unique: true,
    partialFilterExpression: { clientMessageId: { $type: "string" } },
    name: "unique_sender_client_message_id",
  }
);

function isoOrNull(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function toPublicMessage(message) {
  if (!message) return null;
  const source = typeof message.toObject === "function" ? message.toObject() : message;
  const deletedForEveryone = Boolean(source.deletedForEveryoneAt);
  const replyTo = source.replyTo?._id
    ? {
        _id: String(source.replyTo._id),
        senderId: source.replyTo.senderId
          ? String(source.replyTo.senderId)
          : null,
        message: source.replyTo.message || "",
      }
    : null;
  return {
    _id: String(source._id),
    senderId: String(source.senderId),
    receiverId: String(source.receiverId),
    message: deletedForEveryone ? "" : source.message,
    clientMessageId: source.clientMessageId || null,
    createdAt: isoOrNull(source.createdAt),
    deliveredAt: isoOrNull(source.deliveredAt),
    readAt: isoOrNull(source.readAt),
    editedAt: isoOrNull(source.editedAt),
    deletedForEveryone,
    replyTo,
  };
}

// Every participant-scoped message query must exclude rows the requesting
// user deleted for themselves. Deleted-for-everyone rows remain visible as a
// tombstone unless the user also deleted them for themselves.
export function messageVisibleTo(userId) {
  return { deletedFor: { $ne: userId } };
}

const Message = mongoose.model("message", messageSchema);
export default Message;
