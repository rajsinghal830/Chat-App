import mongoose from "mongoose";
import { randomUUID } from "node:crypto";

const sessionSchema = new mongoose.Schema(
  {
    _id: {
      type: String,
      default: () => randomUUID(),
    },
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    expiresAt: {
      type: Date,
      required: true,
    },
    revokedAt: {
      type: Date,
      default: null,
    },
    userAgent: {
      type: String,
      maxlength: 256,
      default: "",
    },
  },
  {
    timestamps: true,
    _id: false,
  }
);

// MongoDB removes expired session documents automatically. Revocation is explicit.
sessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
sessionSchema.index({ user: 1, revokedAt: 1, expiresAt: 1 });

const Session = mongoose.model("Session", sessionSchema);
export default Session;
