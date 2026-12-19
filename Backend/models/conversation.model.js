import mongoose from "mongoose";

/**
 * Canonical one-to-one conversation. `pairKey` is the sorted participant pair
 * ("<smallerId>:<largerId>") and carries a unique index so two concurrent first
 * sends cannot create two conversations for the same people.
 *
 * `messages` is intentionally NOT part of this schema anymore. Legacy documents
 * may still contain a `messages` array; the migration script can backfill
 * Message.conversationId from it, and message reads use indexed Message queries.
 */
const conversationSchema = new mongoose.Schema(
  {
    members: {
      type: [
        {
          type: mongoose.Schema.Types.ObjectId,
          ref: "User",
          required: true,
        },
      ],
      validate: {
        validator: (members) => Array.isArray(members) && members.length === 2,
        message: "A conversation must have exactly two members",
      },
      required: true,
    },
    pairKey: {
      type: String,
      required: true,
    },
    lastMessageAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true }
);

// Partial unique index so legacy conversations without a pairKey can coexist
// until the migration canonicalizes them.
conversationSchema.index(
  { pairKey: 1 },
  { unique: true, partialFilterExpression: { pairKey: { $type: "string" } }, name: "unique_pair_key" }
);
conversationSchema.index({ members: 1, lastMessageAt: -1 });

export function canonicalPair(userA, userB) {
  const pair = [String(userA), String(userB)].sort();
  return {
    members: pair,
    pairKey: pair.join(":"),
  };
}

const Conversation = mongoose.model("Conversation", conversationSchema);
export default Conversation;
