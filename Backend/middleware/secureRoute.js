import { getConfig } from "../config/env.js";
import { verifySessionToken } from "../lib/session.js";
import { asyncHandler, unauthorized } from "../lib/errors.js";

export async function resolveRequestSession(req, config = getConfig()) {
  const token = req.cookies?.[config.cookieName];
  return verifySessionToken(token, config);
}

const secureRoute = asyncHandler(async (req, _res, next) => {
  const session = await resolveRequestSession(req);
  if (!session) {
    throw unauthorized("Invalid or expired session");
  }
  req.user = session.user;
  req.sessionId = session.sessionId;
  req.sessionExpiresAt = session.expiresAt;
  next();
});

export default secureRoute;
