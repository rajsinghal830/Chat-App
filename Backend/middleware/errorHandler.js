import { AppError, notFound } from "../lib/errors.js";
import { summarizeError } from "../config/logger.js";

const DATABASE_ERROR_NAMES = new Set([
  "MongooseServerSelectionError",
  "MongoNetworkError",
  "MongoNetworkTimeoutError",
  "MongoNotConnectedError",
  "MongoTopologyClosedError",
  "MongoPoolClosedError",
]);

function isDatabaseError(error) {
  if (!error) return false;
  if (DATABASE_ERROR_NAMES.has(error.name)) return true;
  if (error.name === "MongooseError" && /buffering timed out|client must be connected/i.test(error.message || "")) {
    return true;
  }
  if (error.name === "MongoServerError" && ["NotWritablePrimary", "PrimarySteppedDown", "InterruptedDueToReplStateChange"].includes(error.codeName)) {
    return true;
  }
  return false;
}

export function notFoundHandler(req, _res, next) {
  next(notFound("ROUTE_NOT_FOUND", "Route not found"));
}

export function errorHandler(logger) {
  // Express identifies error middleware by arity, so keep all four arguments.
  return function handleError(error, req, res, _next) {
    let status = 500;
    let code = "INTERNAL_ERROR";
    let message = "Internal server error";

    if (error instanceof AppError) {
      status = error.status;
      code = error.code;
      message = error.expose ? error.message : "Request failed";
    } else if (error?.name === "ValidationError") {
      status = 400;
      code = "VALIDATION_ERROR";
      message = "Invalid input";
    } else if (error?.name === "CastError") {
      status = 400;
      code = "INVALID_IDENTIFIER";
      message = "Invalid identifier";
    } else if (error?.code === 11000) {
      status = 409;
      code = "DUPLICATE_RESOURCE";
      message = "Resource already exists";
    } else if (error?.type === "entity.too.large") {
      status = 413;
      code = "PAYLOAD_TOO_LARGE";
      message = "Request body is too large";
    } else if (error?.type === "entity.parse.failed") {
      status = 400;
      code = "INVALID_JSON";
      message = "Malformed JSON body";
    } else if (error?.name === "TokenExpiredError" || error?.name === "JsonWebTokenError") {
      status = 401;
      code = "UNAUTHORIZED";
      message = "Invalid or expired session";
    } else if (isDatabaseError(error)) {
      status = 503;
      code = "DATABASE_UNAVAILABLE";
      message = "Service temporarily unavailable";
    }

    if (status >= 500) {
      logger.error("request_failed", {
        requestId: req.id,
        method: req.method,
        path: req.path,
        status,
        code,
        error: summarizeError(error) || summarizeError({ name: "Error" }),
      });
    } else {
      logger.warn("request_rejected", {
        requestId: req.id,
        method: req.method,
        path: req.path,
        status,
        code,
      });
    }

    if (res.headersSent) return;

    const body = { error: message, code };
    if (status >= 500) body.requestId = req.id;
    if (error instanceof AppError && error.details) body.details = error.details;
    res.status(status).json(body);
  };
}
