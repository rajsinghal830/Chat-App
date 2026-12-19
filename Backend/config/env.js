export class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = "ConfigError";
  }
}

const PLACEHOLDER_PATTERN = /^(replace-|change-me|changeme|your-|example|placeholder)/i;

function parseBoolean(value, fallback = false) {
  if (value === undefined || value === null || value === "") return fallback;
  if (typeof value === "boolean") return value;
  const normalized = String(value).trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  return fallback;
}

function normalizeOrigin(value) {
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol)) {
    throw new Error("origin must use http or https");
  }
  return url.origin;
}

/**
 * Validate required settings at startup. Throws an error that lists only
 * setting names, never their values, so it is safe to log.
 */
export function loadConfig(env = process.env) {
  const errors = [];

  const nodeEnv = String(env.NODE_ENV || "development").trim() || "development";
  const isProduction = nodeEnv === "production";
  const isTest = nodeEnv === "test";

  const port = Number.parseInt(env.PORT || "5002", 10);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    errors.push("PORT must be an integer between 1 and 65535");
  }

  const mongoUri = String(env.MONGODB_URI || "").trim();
  if (!mongoUri) {
    errors.push("MONGODB_URI is required");
  } else if (!/^mongodb(\+srv)?:\/\//i.test(mongoUri)) {
    errors.push("MONGODB_URI must start with mongodb:// or mongodb+srv://");
  }

  const jwtSecret = String(env.JWT_TOKEN || env.JWT_SECRET || "");
  if (jwtSecret.length < 32) {
    errors.push("JWT_TOKEN must be at least 32 characters");
  } else if (PLACEHOLDER_PATTERN.test(jwtSecret)) {
    errors.push("JWT_TOKEN must not use a placeholder value");
  }

  const defaultOrigin = isProduction ? "" : "http://localhost:3001";
  // Render injects RENDER_EXTERNAL_URL (https://<service>.onrender.com) for the
  // running service; use it only as a fallback when CLIENT_ORIGIN is unset so
  // single-service deployments still validate an exact trusted origin.
  const platformOrigin = isProduction ? String(env.RENDER_EXTERNAL_URL || "").trim() : "";
  const rawOrigins = String(env.CLIENT_ORIGIN ?? (platformOrigin || defaultOrigin))
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  const origins = [];
  if (rawOrigins.length === 0) {
    errors.push("CLIENT_ORIGIN is required");
  }
  for (const rawOrigin of rawOrigins) {
    try {
      origins.push(normalizeOrigin(rawOrigin));
    } catch {
      errors.push("CLIENT_ORIGIN contains an invalid origin");
    }
  }

  const ttlDays = Number.parseInt(env.SESSION_TTL_DAYS || "7", 10);
  if (!Number.isInteger(ttlDays) || ttlDays < 1 || ttlDays > 30) {
    errors.push("SESSION_TTL_DAYS must be an integer between 1 and 30");
  }

  const mongoTimeoutMs = Number.parseInt(env.MONGODB_SERVER_SELECTION_TIMEOUT_MS || "5000", 10);
  if (!Number.isInteger(mongoTimeoutMs) || mongoTimeoutMs < 100 || mongoTimeoutMs > 60000) {
    errors.push("MONGODB_SERVER_SELECTION_TIMEOUT_MS must be an integer between 100 and 60000");
  }

  const mongoMaxPoolSize = Number.parseInt(env.MONGODB_MAX_POOL_SIZE || "100", 10);
  if (!Number.isInteger(mongoMaxPoolSize) || mongoMaxPoolSize < 1 || mongoMaxPoolSize > 200) {
    errors.push("MONGODB_MAX_POOL_SIZE must be an integer between 1 and 200");
  }
  const mongoMinPoolSize = Number.parseInt(env.MONGODB_MIN_POOL_SIZE || "0", 10);
  if (!Number.isInteger(mongoMinPoolSize) || mongoMinPoolSize < 0 || mongoMinPoolSize > 100) {
    errors.push("MONGODB_MIN_POOL_SIZE must be an integer between 0 and 100");
  } else if (Number.isInteger(mongoMaxPoolSize) && mongoMinPoolSize > mongoMaxPoolSize) {
    errors.push("MONGODB_MIN_POOL_SIZE must not exceed MONGODB_MAX_POOL_SIZE");
  }
  const mongoMaxConnecting = Number.parseInt(env.MONGODB_MAX_CONNECTING || "2", 10);
  if (!Number.isInteger(mongoMaxConnecting) || mongoMaxConnecting < 1 || mongoMaxConnecting > 100) {
    errors.push("MONGODB_MAX_CONNECTING must be an integer between 1 and 100");
  }

  if (errors.length > 0) {
    throw new ConfigError(`Invalid server configuration: ${errors.join("; ")}`);
  }

  const serveFrontend = parseBoolean(env.SERVE_FRONTEND, false);
  const frontendDistPath = String(env.FRONTEND_DIST_PATH || "").trim() || null;

  return Object.freeze({
    nodeEnv,
    isProduction,
    isTest,
    port,
    mongoUri,
    jwtSecret,
    origins: Object.freeze([...new Set(origins)]),
    sessionTtlDays: ttlDays,
    sessionTtlMs: ttlDays * 24 * 60 * 60 * 1000,
    trustProxy: parseBoolean(env.TRUST_PROXY, false),
    rateLimitEnabled: !isTest && !parseBoolean(env.RATE_LIMIT_DISABLED, false),
    cookieName: "chatapp_session",
    csrfCookieName: "csrf_token",
    csrfHeaderName: "x-csrf-token",
    bodyLimit: "16kb",
    messageMaxLength: 4000,
    messagePageSize: 30,
    messageMaxPageSize: 100,
    userPageSize: 20,
    userMaxPageSize: 50,
    mongodbServerSelectionTimeoutMs: mongoTimeoutMs,
    mongodbMaxPoolSize: mongoMaxPoolSize,
    mongodbMinPoolSize: mongoMinPoolSize,
    mongodbMaxConnecting: mongoMaxConnecting,
    serveFrontend,
    frontendDistPath,
  });
}

let cachedConfig = null;

export function getConfig() {
  if (!cachedConfig) {
    cachedConfig = loadConfig(process.env);
  }
  return cachedConfig;
}

export function resetConfigForTests() {
  cachedConfig = null;
}
