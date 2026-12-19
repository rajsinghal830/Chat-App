import { defineConfig } from "@playwright/test";
import process from "node:process";

// Browser tests run against an isolated, in-memory test backend (no .env, no
// real database). Set E2E_BROWSER_CHANNEL=msedge to use Microsoft Edge instead
// of the installed Google Chrome; no browser download is required.
const backendPort = Number(process.env.E2E_BACKEND_PORT || 5002);
const frontendPort = Number(process.env.E2E_FRONTEND_PORT || 3001);
// Use the IPv4 loopback explicitly for both servers: on Windows, Vite's default
// "localhost" listener can bind only ::1, which makes Playwright's readiness
// probe (and the proxy target) fail even though the dev server is running.
const frontendUrl = `http://127.0.0.1:${frontendPort}`;
const webServerTimeout = Number(process.env.E2E_WEBSERVER_TIMEOUT || 120_000);

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 120_000,
  expect: { timeout: 10_000 },
  reporter: [["list"]],
  use: {
    baseURL: frontendUrl,
    // Local runs default to the installed Chrome channel; CI uses the
    // Playwright-managed Chromium installed by the workflow.
    channel: process.env.E2E_BROWSER_CHANNEL || (process.env.CI ? undefined : "chrome"),
    headless: true,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: [
    {
      command: "node test/e2e-server.js",
      cwd: "../Backend",
      url: `http://127.0.0.1:${backendPort}/healthz`,
      reuseExistingServer: false,
      timeout: webServerTimeout,
      env: {
        ...process.env,
        E2E_BACKEND_PORT: String(backendPort),
        E2E_CLIENT_ORIGIN: frontendUrl,
      },
    },
    {
      command: `npm run dev -- --host 127.0.0.1 --port ${frontendPort} --strictPort`,
      cwd: ".",
      url: frontendUrl,
      reuseExistingServer: false,
      timeout: webServerTimeout,
      env: {
        ...process.env,
        VITE_BACKEND_TARGET: `http://127.0.0.1:${backendPort}`,
      },
    },
  ],
});
