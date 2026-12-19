export class AppError extends Error {
  constructor(status, code, message, options = {}) {
    super(message);
    this.name = "AppError";
    this.status = status;
    this.code = code;
    this.expose = options.expose !== false;
    this.details = options.details;
  }
}

export const badRequest = (code, message = "Invalid request") => new AppError(400, code, message);
export const unauthorized = (message = "Authentication required") => new AppError(401, "UNAUTHORIZED", message);
export const forbidden = (code = "FORBIDDEN", message = "Forbidden") => new AppError(403, code, message);
export const notFound = (code = "NOT_FOUND", message = "Not found") => new AppError(404, code, message);
export const conflict = (code = "CONFLICT", message = "Conflict") => new AppError(409, code, message);
export const tooManyRequests = (message = "Too many requests") => new AppError(429, "RATE_LIMITED", message);
export const serviceUnavailable = (code = "DATABASE_UNAVAILABLE", message = "Service temporarily unavailable") =>
  new AppError(503, code, message);

export function asyncHandler(handler) {
  return function wrappedHandler(req, res, next) {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}
