import jwt from "jsonwebtoken";
import Session from "../models/session.model.js";
import User, { toPublicUser } from "../models/user.model.js";
import { serviceUnavailable } from "./errors.js";

const JWT_ALGORITHM = "HS256";

export async function createSession(user, config, req) {
  const expiresAt = new Date(Date.now() + config.sessionTtlMs);
  const userAgent = String(req?.get?.("user-agent") || "").slice(0, 256);
  const session = await Session.create({
    user: user._id,
    expiresAt,
    userAgent,
  });

  const token = jwt.sign({ sub: String(user._id), sid: String(session._id) }, config.jwtSecret, {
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
    payload = jwt.verify(token, config.jwtSecret, { algorithms: [JWT_ALGORITHM] });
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

  let session;
  try {
    session = await Session.findOne({
      _id: payload.sid,
      user: payload.sub,
      revokedAt: null,
      expiresAt: { $gt: new Date() },
    }).lean();
  } catch {
    throw serviceUnavailable();
  }

  if (!session) return null;

  let user;
  try {
    user = await User.findById(payload.sub).lean();
  } catch {
    throw serviceUnavailable();
  }
  if (!user) return null;

  return {
    user: toPublicUser(user),
    sessionId: String(session._id),
    expiresAt: session.expiresAt,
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
