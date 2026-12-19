import axios from "axios";

// Same-origin API client. Authentication uses the HttpOnly session cookie set
// by the backend; no tokens are ever read from or written to localStorage.
const api = axios.create({
  baseURL: "/api",
  withCredentials: true,
  timeout: 15000,
});

let unauthorizedHandler = null;
let csrfPromise = null;

export function setUnauthorizedHandler(handler) {
  unauthorizedHandler = typeof handler === "function" ? handler : null;
}

export function readCookie(name) {
  if (typeof document === "undefined" || !document.cookie) return null;
  const prefix = `${name}=`;
  const match = document.cookie
    .split("; ")
    .find((part) => part.startsWith(prefix));
  if (!match) return null;
  try {
    return decodeURIComponent(match.slice(prefix.length));
  } catch {
    return match.slice(prefix.length);
  }
}

async function requestCsrfToken() {
  const response = await axios.get("/api/user/csrf", {
    withCredentials: true,
    timeout: 10000,
  });
  const token = response.data?.csrfToken;
  return typeof token === "string" && token ? token : readCookie("csrf_token");
}

// Returns a CSRF token from the readable csrf_token cookie, fetching a fresh
// one from the server if the cookie is missing. Concurrent callers share one
// in-flight request.
export async function ensureCsrfToken({ force = false } = {}) {
  if (!force) {
    const existing = readCookie("csrf_token");
    if (existing) return existing;
  }
  if (!csrfPromise) {
    csrfPromise = requestCsrfToken().finally(() => {
      csrfPromise = null;
    });
  }
  const token = await csrfPromise;
  return token || readCookie("csrf_token");
}

function isUnsafeMethod(method) {
  return !["get", "head", "options"].includes(
    (method || "get").toLowerCase()
  );
}

api.interceptors.request.use(async (config) => {
  if (isUnsafeMethod(config.method) && !config.skipCsrf) {
    let token = readCookie("csrf_token");
    if (!token) {
      try {
        token = await ensureCsrfToken();
      } catch {
        token = null;
      }
    }
    if (token) {
      config.headers = config.headers || {};
      config.headers["x-csrf-token"] = token;
    }
  }
  return config;
});

api.interceptors.response.use(
  (response) => response,
  async (error) => {
    const config = error?.config || {};
    const status = error?.response?.status;
    const code = error?.response?.data?.code;

    // A stale CSRF token (for example after the server rotated it) is
    // refreshed once and the request is retried transparently.
    if (
      status === 403 &&
      code === "CSRF_INVALID" &&
      !config._csrfRetried &&
      isUnsafeMethod(config.method) &&
      !config.skipCsrf
    ) {
      config._csrfRetried = true;
      try {
        await ensureCsrfToken({ force: true });
        return api(config);
      } catch (retryError) {
        return Promise.reject(retryError);
      }
    }

    if (status === 401 && !config.suppressAuthHandler) {
      const url = String(config.url || "");
      const isCredentialAttempt = /\/user\/(login|signup)$/.test(url);
      if (!isCredentialAttempt && unauthorizedHandler) {
        unauthorizedHandler(error);
      }
    }
    return Promise.reject(error);
  }
);

export function isCanceled(error) {
  return Boolean(
    axios.isCancel?.(error) ||
      error?.code === "ERR_CANCELED" ||
      error?.name === "CanceledError" ||
      error?.name === "AbortError"
  );
}

export function apiErrorMessage(error, fallback = "Something went wrong.") {
  if (isCanceled(error)) return fallback;
  const serverMessage = error?.response?.data?.error;
  if (typeof serverMessage === "string" && serverMessage) return serverMessage;
  if (error?.code === "ECONNABORTED") {
    return "The request timed out. Please try again.";
  }
  if (!error?.response) {
    return "Network error. Please check your connection and try again.";
  }
  return fallback;
}

export default api;
