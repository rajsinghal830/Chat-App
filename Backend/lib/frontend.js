import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { ConfigError } from "../config/env.js";

// Default layout for the single-service (Render) deployment:
// Backend/lib/frontend.js -> repository/Frontend/dist. Override with
// FRONTEND_DIST_PATH when the built frontend lives elsewhere.
const DEFAULT_FRONTEND_DIST = fileURLToPath(new URL("../../Frontend/dist", import.meta.url));
// Never serve the SPA shell for API, Socket.IO, health checks, or missing assets.
const RESERVED_PATH = /^\/(?:api(?:\/|$)|socket\.io(?:\/|$)|healthz(?:\/|$)|readyz(?:\/|$))/i;
const HASHED_ASSET_PATH = /[\\/]assets[\\/]/;

export function resolveFrontendDistPath(config) {
  return config.frontendDistPath ? path.resolve(config.frontendDistPath) : path.resolve(DEFAULT_FRONTEND_DIST);
}

export function mountFrontend(app, config) {
  const distDir = resolveFrontendDistPath(config);
  const indexHtml = path.join(distDir, "index.html");

  if (!fs.existsSync(indexHtml) || !fs.statSync(indexHtml).isFile()) {
    throw new ConfigError(
      "SERVE_FRONTEND requires a built frontend: Frontend/dist/index.html (or FRONTEND_DIST_PATH/index.html) was not found"
    );
  }

  app.use(
    express.static(distDir, {
      index: "index.html",
      etag: true,
      lastModified: true,
      setHeaders(res, filePath) {
        if (HASHED_ASSET_PATH.test(filePath)) {
          res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        } else if (filePath === indexHtml) {
          res.setHeader("Cache-Control", "no-cache");
        }
      },
    })
  );

  // SPA history fallback for HTML navigations only. Reserved prefixes
  // (/api, /socket.io, /healthz, /readyz), non-GET/HEAD methods, non-HTML
  // clients, and missing files with an extension fall through to JSON 404s.
  app.use((req, res, next) => {
    if (req.method !== "GET" && req.method !== "HEAD") return next();
    if (RESERVED_PATH.test(req.path)) return next();
    if (path.extname(req.path)) return next();
    if (!req.accepts("html")) return next();
    res.setHeader("Cache-Control", "no-cache");
    return res.sendFile(indexHtml, (error) => (error ? next(error) : undefined));
  });
}
