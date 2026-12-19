# ChatApp Frontend

React + Vite + Tailwind CSS + Zustand + Socket.IO client for ChatApp. See the [root README](../README.md) for architecture, setup, security, and deployment documentation.

## Development

```bash
npm ci
npm run dev   # http://localhost:3001 (strict port)
```

The Vite dev server proxies `/api` and `/socket.io` (with WebSockets) to `VITE_BACKEND_TARGET` or `http://localhost:5002`. Authentication relies solely on the backend's `HttpOnly` session cookie; no auth data is stored in `localStorage` or JS-readable cookies. CSRF tokens are sent via the `x-csrf-token` header.

## Scripts

- `npm run dev` – Vite dev server on port 3001
- `npm run build` – production build to `dist/`
- `npm run preview` – preview production build
- `npm run lint` – ESLint
- `npm test` – Vitest unit tests
- `npm run test:e2e` – Playwright browser test against an isolated in-memory backend (requires installed Chrome, or set `E2E_BROWSER_CHANNEL=msedge`)
