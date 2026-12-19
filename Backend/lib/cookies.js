import crypto from "node:crypto";

const BASE_COOKIE = Object.freeze({
  sameSite: "strict",
  path: "/",
});

export function sessionCookieOptions(config) {
  return {
    ...BASE_COOKIE,
    httpOnly: true,
    secure: config.isProduction,
    maxAge: config.sessionTtlMs,
  };
}

export function clearSessionCookieOptions(config) {
  // clearCookie must receive the same attributes (except maxAge) that were used when setting.
  return {
    ...BASE_COOKIE,
    httpOnly: true,
    secure: config.isProduction,
  };
}

export function csrfCookieOptions(config) {
  return {
    ...BASE_COOKIE,
    httpOnly: false, // double-submit cookie must be readable by the SPA
    secure: config.isProduction,
    maxAge: config.sessionTtlMs,
  };
}

export function createCsrfToken() {
  return crypto.randomBytes(32).toString("base64url");
}

export function setSessionCookie(res, config, token) {
  res.cookie(config.cookieName, token, sessionCookieOptions(config));
}

export function clearSessionCookie(res, config) {
  res.clearCookie(config.cookieName, clearSessionCookieOptions(config));
}

export function setCsrfCookie(res, config, token = createCsrfToken()) {
  res.cookie(config.csrfCookieName, token, csrfCookieOptions(config));
  return token;
}

export function timingSafeEqualStrings(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const bufferA = Buffer.from(a, "utf8");
  const bufferB = Buffer.from(b, "utf8");
  if (bufferA.length !== bufferB.length) return false;
  return crypto.timingSafeEqual(bufferA, bufferB);
}
