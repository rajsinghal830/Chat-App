import { createSecretKey } from "node:crypto";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import Session from "../models/session.model.js";
import User, { toPublicUser } from "../models/user.model.js";
import { serviceUnavailable } from "./errors.js";

const JWT_ALGORITHM = "HS256";

// jsonwebtoken attempts createPrivateKey/createPublicKey (which throw) and
// rebuilds a KeyObject on every sign/verify call when given a string secret.
// Reuse one HMAC KeyObject per validated config instead. This is the same
// secret and algorithm, just without the repeated key parsing.
const jwtKeys = new WeakMap();

function getJwtSecretKey(config) {
  let key = jwtKeys.get(config);
  if (!key) {
    key = createSecretKey(Buffer.from(config.jwtSecret, "utf8"));
    jwtKeys.set(config, key);
  }
  return key;
}

export async function createSession(user, config, req) {
  const expiresAt = new Date(Date.now() + config.sessionTtlMs);
  const userAgent = String(req?.get?.("user-agent") || "").slice(0, 256);
  const session = await Session.create({
    user: user._id,
    expiresAt,
    userAgent,
  });

  const token = jwt.sign({ sub: String(user._id), sid: String(session._id) }, getJwtSecretKey(config), {
    algorithm: JWT_ALGORITHM,
    expiresIn: Math.floor(config.sessionTtlMs / 1000),
  });

  return { token, session, expiresAt };
}

/**
 * Shared by HTTP middleware and the Socket.IO handshake.
 * Returns null for missing/invalid/expired/revoked sessions (401 at the edge).
 * Throws AppError(503) when the database cannot be reached so callers can keep
 * infrastructure failures distinct from authentication failures.
 */
export async function verifySessionToken(token, config) {
  if (typeof token !== "string" || token.length === 0) return null;

  let payload;
  try {
    payload = jwt.verify(token, getJwtSecretKey(config), { algorithms: [JWT_ALGORITHM] });
  } catch (error) {
    if (
      error?.name === "TokenExpiredError" ||
      error?.name === "JsonWebTokenError" ||
      error?.name === "NotBeforeError"
    ) {
      return null;
    }
    throw error;
  }

  if (
    !payload ||
    typeof payload !== "object" ||
    typeof payload.sub !== "string" ||
    typeof payload.sid !== "string"
  ) {
    return null;
  }

  // Resolve the server-side session and its user in ONE database round trip.
  // The lookup still runs on every request, so logout/revocation/expiry take
  // effect immediately; no session or user data is cached in process memory.
  let row;
  try {
    const sub = new mongoose.Types.ObjectId(payload.sub);
    // Native driver aggregation: skips Mongoose's per-call casting and
    // Document wrapping for a one-document lookup (materially less CPU under
    // load). Field names and semantics are identical to the schema query.
    const rows = await Session.collection.aggregate([
      {
        $match: {
          _id: payload.sid,
          user: sub,
          revokedAt: null,
          expiresAt: { $gt: new Date() },
        },
      },
      { $limit: 1 },
      {
        $lookup: {
          from: User.collection.name,
          localField: "user",
          foreignField: "_id",
          as: "userDoc",
        },
      },
      {
        $project: {
          _id: 0,
          expiresAt: 1,
          user: {
            _id: { $arrayElemAt: ["$userDoc._id", 0] },
            fullname: { $arrayElemAt: ["$userDoc.fullname", 0] },
            email: { $arrayElemAt: ["$userDoc.email", 0] },
          },
        },
      },
    ]).toArray();
    row = rows[0];
  } catch {
    throw serviceUnavailable();
  }

  if (!row || !row.user || !row.user._id) return null;

  return {
    user: toPublicUser(row.user),
    sessionId: payload.sid,
    expiresAt: row.expiresAt,
  };
}

export async function revokeSession(sessionId) {
  if (typeof sessionId !== "string" || sessionId.length === 0) return;
  try {
    await Session.updateOne(
      { _id: sessionId, revokedAt: null },
      { $set: { revokedAt: new Date() } }
    );
  } catch {
    throw serviceUnavailable();
  }
}

export async function getSessionStates(sessionIds) {
  if (!Array.isArray(sessionIds) || sessionIds.length === 0) return new Map();
  try {
    const sessions = await Session.find({ _id: { $in: sessionIds } })
      .select("_id expiresAt revokedAt")
      .lean();
    return new Map(
      sessions.map((session) => [
        String(session._id),
        { expiresAt: session.expiresAt, revokedAt: session.revokedAt || null },
      ])
    );
  } catch {
    throw serviceUnavailable();
  }
}
