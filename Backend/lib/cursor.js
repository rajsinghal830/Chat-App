import { badRequest } from "./errors.js";
import { isValidObjectId } from "./validate.js";

export function encodeMessageCursor(message) {
  if (!message || !message.createdAt || !message._id) return null;
  const createdAt = new Date(message.createdAt);
  if (Number.isNaN(createdAt.getTime())) return null;
  return Buffer.from(`${createdAt.toISOString()}|${String(message._id)}`, "utf8").toString("base64url");
}

export function decodeMessageCursor(cursor) {
  if (typeof cursor !== "string" || cursor.length === 0 || cursor.length > 256) {
    throw badRequest("INVALID_CURSOR", "Invalid pagination cursor");
  }
  let decoded;
  try {
    decoded = Buffer.from(cursor, "base64url").toString("utf8");
  } catch {
    throw badRequest("INVALID_CURSOR", "Invalid pagination cursor");
  }
  const separator = decoded.indexOf("|");
  if (separator < 1) {
    throw badRequest("INVALID_CURSOR", "Invalid pagination cursor");
  }
  const isoPart = decoded.slice(0, separator);
  const idPart = decoded.slice(separator + 1);
  const createdAt = new Date(isoPart);
  if (Number.isNaN(createdAt.getTime()) || !isValidObjectId(idPart)) {
    throw badRequest("INVALID_CURSOR", "Invalid pagination cursor");
  }
  return { createdAt, id: idPart };
}
