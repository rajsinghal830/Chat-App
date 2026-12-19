import { forbidden } from "../lib/errors.js";
import { timingSafeEqualStrings } from "../lib/cookies.js";
import { normalizeOrigin } from "../lib/validate.js";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export function isOriginAllowed(origin, config) {
  if (!origin) return true; // non-browser clients and server-to-server checks
  const normalized = normalizeOrigin(origin);
  return Boolean(normalized && config.origins.includes(normalized));
}

/**
 * Reject browser writes from origins that are not explicitly trusted.
 * Requests without Origin/Referer (curl, health checks, tests) are allowed
 * through and remain protected by session cookies + CSRF.
 */
export function originGuard(config) {
  return function checkOrigin(req, _res, next) {
    if (SAFE_METHODS.has(req.method)) return next();

    const origin = req.get("origin");
    if (origin) {
      if (!isOriginAllowed(origin, config)) {
        return next(forbidden("ORIGIN_NOT_ALLOWED", "Origin not allowed"));
      }
      return next();
    }

    const referer = req.get("referer");
    if (referer) {
      let refererOrigin = null;
      try {
        refererOrigin = new URL(referer).origin;
      } catch {
        refererOrigin = null;
      }
      if (!refererOrigin || !isOriginAllowed(refererOrigin, config)) {
        return next(forbidden("ORIGIN_NOT_ALLOWED", "Origin not allowed"));
      }
    }
    return next();
  };
}

/**
 * Double-submit CSRF protection for cookie-authenticated writes.
 * Login/signup have no session cookie yet and are protected by origin checks
 * and rate limits instead.
 */
export function csrfProtection(config) {
  return function checkCsrf(req, _res, next) {
    if (SAFE_METHODS.has(req.method)) return next();

    const hasSessionCookie = Boolean(req.cookies?.[config.cookieName]);
    if (!hasSessionCookie) return next();

    const cookieToken = req.cookies?.[config.csrfCookieName];
    const headerToken = req.get(config.csrfHeaderName);
    if (!cookieToken || !headerToken || !timingSafeEqualStrings(cookieToken, headerToken)) {
      return next(forbidden("CSRF_INVALID", "Invalid or missing CSRF token"));
    }
    return next();
  };
}
