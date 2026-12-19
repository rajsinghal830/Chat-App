import express from "express";
import helmet from "helmet";
import cors from "cors";
import cookieParser from "cookie-parser";
import mongoose from "mongoose";
import { getConfig } from "./config/env.js";
import { logger as defaultLogger } from "./config/logger.js";
import { requestId, requestLogger } from "./middleware/observability.js";
import { csrfProtection, originGuard } from "./middleware/security.js";
import { apiRateLimiter } from "./middleware/rateLimit.js";
import { errorHandler, notFoundHandler } from "./middleware/errorHandler.js";
import { normalizeOrigin } from "./lib/validate.js";
import { mountFrontend } from "./lib/frontend.js";
import { serviceUnavailable, asyncHandler } from "./lib/errors.js";
import createUserRouter from "./routes/user.route.js";
import createMessageRouter from "./routes/message.route.js";

function buildCorsOptions(config) {
  return {
    origin(origin, callback) {
      if (!origin) return callback(null, true);
      const normalized = normalizeOrigin(origin);
      if (normalized && config.origins.includes(normalized)) {
        return callback(null, true);
      }
      // Disallowed origins receive no CORS headers; browser reads are blocked.
      return callback(null, false);
    },
    credentials: true,
    methods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", config.csrfHeaderName],
    maxAge: 600,
  };
}

export function createApp({ config = getConfig(), logger = defaultLogger } = {}) {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", config.trustProxy ? 1 : false);

  app.use(requestId);
  app.use(requestLogger(logger));
  app.use(helmet());
  app.use(cors(buildCorsOptions(config)));

  // Liveness and readiness are intentionally unauthenticated and data-free.
  app.get("/healthz", (_req, res) => {
    res.status(200).json({ status: "ok" });
  });

  app.get(
    "/readyz",
    asyncHandler(async (_req, res) => {
      let ready = false;
      if (mongoose.connection.readyState === 1 && mongoose.connection.db) {
        try {
          await mongoose.connection.db.admin().command({ ping: 1 });
          ready = true;
        } catch {
          ready = false;
        }
      }
      if (!ready) {
        throw serviceUnavailable("DATABASE_UNAVAILABLE", "Database is not ready");
      }
      res.status(200).json({ status: "ready" });
    })
  );

  app.use(cookieParser());
  app.use(express.json({ limit: config.bodyLimit }));
  app.use(originGuard(config));
  app.use(csrfProtection(config));
  app.use("/api", apiRateLimiter(config));

  app.use("/api/user", createUserRouter(config));
  app.use("/api/message", createMessageRouter(config));

  // Single-service deployments (e.g. Render) serve the production SPA build
  // from Express; Docker Compose keeps serving it through Nginx instead.
  if (config.serveFrontend) {
    mountFrontend(app, config);
  }

  app.use(notFoundHandler);
  app.use(errorHandler(logger));

  return app;
}

export default createApp;
