import process from "node:process";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// Development: Vite serves the frontend on http://localhost:3001 and proxies
// both the REST API and the Socket.IO endpoint (including WebSocket upgrades)
// to the backend on http://localhost:5002. Production uses the same relative
// paths ("/api" and "/socket.io"), served through a same-origin reverse proxy.
const backendTarget = process.env.VITE_BACKEND_TARGET || "http://localhost:5002";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 3001,
    strictPort: true,
    proxy: {
      "/api": {
        target: backendTarget,
        changeOrigin: true,
      },
      "/socket.io": {
        target: backendTarget,
        changeOrigin: true,
        ws: true,
      },
    },
  },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: "./src/test/setup.js",
    css: false,
    testTimeout: 10000,
    // Playwright specs live in e2e/ and are run by `npm run test:e2e`.
    include: ["src/**/*.{test,spec}.{js,jsx}"],
    exclude: ["e2e/**", "node_modules/**", "dist/**"],
  },
});
