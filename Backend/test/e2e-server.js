// Test-only backend for the Playwright browser suite. It runs with
// NODE_ENV=test, an in-memory MongoDB instance and a throwaway JWT secret; it
// never loads Backend/.env and never connects to a real database.
import { createTestContext } from "./helpers.js";

const port = Number(process.env.E2E_BACKEND_PORT || 5002);
const clientOrigin = process.env.E2E_CLIENT_ORIGIN || "http://127.0.0.1:3001";

let ctx;
try {
  ctx = await createTestContext({ port, clientOrigin });
} catch (error) {
  console.error(`[e2e] failed to start test backend: ${error?.name || "Error"}`);
  process.exit(1);
}

console.log(`[e2e] isolated test backend listening on http://127.0.0.1:${port}`);

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  try {
    await ctx.close();
  } catch {
    // Ignore shutdown errors in the test harness.
  }
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
