import { rateLimit } from "express-rate-limit";
import { tooManyRequests } from "../lib/errors.js";

function limiter(config, { windowMs, limit, keyGenerator, message }) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    skip: () => !config.rateLimitEnabled,
    keyGenerator,
    handler(_req, _res, next) {
      next(tooManyRequests(message));
    },
  });
}

export function authRateLimiter(config) {
  return limiter(config, {
    windowMs: 15 * 60 * 1000,
    limit: 20,
    message: "Too many authentication attempts. Please try again later.",
  });
}

export function messageRateLimiter(config) {
  return limiter(config, {
    windowMs: 60 * 1000,
    limit: 120,
    keyGenerator: (req) => `user:${req.user?._id || "anonymous"}`,
    message: "Too many messages. Please slow down.",
  });
}

export function apiRateLimiter(config) {
  return limiter(config, {
    windowMs: 15 * 60 * 1000,
    limit: 600,
    message: "Too many requests. Please try again later.",
  });
}
