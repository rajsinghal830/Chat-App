import http from "node:http";
import dotenv from "dotenv";
import { ConfigError, getConfig } from "./config/env.js";
import { logger } from "./config/logger.js";
import { connectDatabase, disconnectDatabase } from "./config/db.js";
import { createApp } from "./app.js";
import { createSocketServer, closeSocketServer } from "./SocketIO/server.js";

const SHUTDOWN_TIMEOUT_MS = 10_000;

function safeStartupError(error) {
  if (error instanceof ConfigError) {
    return { name: "ConfigError", message: error.message };
  }
  return { name: error?.name || "Error", code: error?.code };
}

async function start() {
  const nodeEnv = process.env.NODE_ENV || "development";
  if (nodeEnv !== "test") {
    // Values stay in process.env and are never logged. Existing environment
    // variables take precedence over the .env file.
    dotenv.config({ path: new URL(".env", import.meta.url), quiet: true });
  }

  let config;
  try {
    config = getConfig();
  } catch (error) {
    logger.error("startup_failed", { stage: "config", error: safeStartupError(error) });
    process.exit(1);
  }

  try {
    await connectDatabase(config);
    logger.info("database_connected", {});
  } catch (error) {
    logger.error("startup_failed", { stage: "database", error: safeStartupError(error) });
    process.exit(1);
  }

  let app;
  try {
    app = createApp({ config, logger });
  } catch (error) {
    logger.error("startup_failed", { stage: "frontend", error: safeStartupError(error) });
    await disconnectDatabase().catch(() => {});
    process.exit(1);
  }
  const httpServer = http.createServer(app);
  const io = createSocketServer(httpServer, { config, logger });

  try {
    await new Promise((resolve, reject) => {
      const onError = (error) => reject(error);
      httpServer.once("error", onError);
      httpServer.listen(config.port, () => {
        httpServer.off("error", onError);
        resolve();
      });
    });
  } catch (error) {
    logger.error("startup_failed", { stage: "listen", error: safeStartupError(error) });
    await closeSocketServer(io).catch(() => {});
    await disconnectDatabase().catch(() => {});
    process.exit(1);
  }

  logger.info("server_started", {
    env: config.nodeEnv,
    port: config.port,
    presenceMode: "single-instance",
    serveFrontend: config.serveFrontend,
  });

  let shuttingDown = false;
  async function shutdown(reason) {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info("shutdown_started", { reason });

    const forceTimer = setTimeout(() => {
      logger.error("shutdown_timeout", {});
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    if (typeof forceTimer.unref === "function") forceTimer.unref();

    try {
      await closeSocketServer(io);
      if (httpServer.listening) {
        await new Promise((resolve) => httpServer.close(() => resolve()));
      }
      await disconnectDatabase();
      clearTimeout(forceTimer);
      logger.info("shutdown_complete", {});
      process.exit(0);
    } catch (error) {
      clearTimeout(forceTimer);
      logger.error("shutdown_failed", { error: safeStartupError(error) });
      process.exit(1);
    }
  }

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  return { httpServer, io, shutdown };
}

process.on("uncaughtException", (error) => {
  logger.error("uncaught_exception", { error: safeStartupError(error) });
  process.exit(1);
});

process.on("unhandledRejection", (reason) => {
  logger.error("unhandled_rejection", { error: safeStartupError(reason) });
});

start().catch((error) => {
  logger.error("startup_failed", { stage: "unexpected", error: safeStartupError(error) });
  process.exit(1);
});
