import axios from "axios";
import { afterEach, describe, expect, it, vi } from "vitest";
import api, {
  apiErrorMessage,
  ensureCsrfToken,
  isCanceled,
  readCookie,
  setUnauthorizedHandler,
} from "./client";

function headerValue(config, name) {
  const headers = config?.headers;
  if (!headers) return undefined;
  if (typeof headers.get === "function") return headers.get(name) ?? undefined;
  return headers[name];
}

function makeError(config, status, data) {
  const error = new Error(`Request failed with status code ${status}`);
  error.isAxiosError = true;
  error.config = config;
  error.response = {
    data,
    status,
    statusText: String(status),
    headers: {},
    config,
  };
  return error;
}

function respond(handler) {
  return async (config) => {
    const result = await handler(config);
    if (result.status >= 200 && result.status < 300) {
      return {
        data: result.data,
        status: result.status,
        statusText: "OK",
        headers: {},
        config,
      };
    }
    throw makeError(config, result.status, result.data);
  };
}

function setCsrfCookie(value) {
  document.cookie = `csrf_token=${value}; path=/`;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("api client CSRF handling", () => {
  it("sends the readable csrf_token cookie on unsafe requests with credentials", async () => {
    setCsrfCookie("token-123");
    let seen;
    const response = await api.post(
      "/message/send/peer-1",
      { message: "hello" },
      {
        adapter: respond((config) => {
          seen = config;
          return { status: 200, data: { ok: true } };
        }),
      }
    );
    expect(response.data).toEqual({ ok: true });
    expect(headerValue(seen, "x-csrf-token")).toBe("token-123");
    expect(seen.withCredentials).toBe(true);
    expect(seen.baseURL).toBe("/api");
  });

  it("does not add the CSRF header to safe requests", async () => {
    setCsrfCookie("token-123");
    let seen;
    await api.get("/user/allusers", {
      adapter: respond((config) => {
        seen = config;
        return { status: 200, data: { users: [] } };
      }),
    });
    expect(headerValue(seen, "x-csrf-token")).toBeUndefined();
  });

  it("fetches a CSRF token from the server when the cookie is missing, sharing one request", async () => {
    const getSpy = vi
      .spyOn(axios, "get")
      .mockResolvedValue({ data: { csrfToken: "fresh-token" } });
    const [first, second] = await Promise.all([
      ensureCsrfToken(),
      ensureCsrfToken(),
    ]);
    expect(first).toBe("fresh-token");
    expect(second).toBe("fresh-token");
    expect(getSpy).toHaveBeenCalledTimes(1);
    expect(getSpy).toHaveBeenCalledWith(
      "/api/user/csrf",
      expect.objectContaining({ withCredentials: true })
    );

    let seen;
    await api.post(
      "/message/send/peer-1",
      { message: "hello" },
      {
        adapter: respond((config) => {
          seen = config;
          return { status: 200, data: { ok: true } };
        }),
      }
    );
    expect(headerValue(seen, "x-csrf-token")).toBe("fresh-token");
  });

  it("refreshes a rejected CSRF token once and retries the original request", async () => {
    setCsrfCookie("old-token");
    const sentTokens = [];
    const getSpy = vi.spyOn(axios, "get").mockImplementation(async () => {
      setCsrfCookie("new-token");
      return { data: { csrfToken: "new-token" } };
    });

    const response = await api.post(
      "/message/send/peer-1",
      { message: "hello" },
      {
        adapter: respond((config) => {
          const token = headerValue(config, "x-csrf-token");
          sentTokens.push(token);
          if (token !== "new-token") {
            return {
              status: 403,
              data: { error: "Invalid or missing CSRF token", code: "CSRF_INVALID" },
            };
          }
          return { status: 201, data: { _id: "m1", message: "hello" } };
        }),
      }
    );

    expect(response.status).toBe(201);
    expect(sentTokens).toEqual(["old-token", "new-token"]);
    expect(getSpy).toHaveBeenCalledTimes(1);

    // If the refreshed token is still rejected, the retry is not repeated forever.
    sentTokens.length = 0;
    getSpy.mockClear();
    setCsrfCookie("still-bad");
    getSpy.mockImplementation(async () => {
      setCsrfCookie("still-bad-refreshed");
      return { data: { csrfToken: "still-bad-refreshed" } };
    });
    await expect(
      api.post(
        "/message/send/peer-1",
        { message: "hello" },
        {
          adapter: respond((config) => {
            sentTokens.push(headerValue(config, "x-csrf-token"));
            return {
              status: 403,
              data: { error: "Invalid or missing CSRF token", code: "CSRF_INVALID" },
            };
          }),
        }
      )
    ).rejects.toMatchObject({ response: { status: 403 } });
    expect(sentTokens).toHaveLength(2);
    expect(getSpy).toHaveBeenCalledTimes(1);
  });
});

describe("api client auth handling", () => {
  it("notifies the unauthorized handler for 401 responses except credential attempts", async () => {
    const handler = vi.fn();
    setUnauthorizedHandler(handler);
    vi.spyOn(axios, "get").mockResolvedValue({ data: { csrfToken: "csrf" } });
    const unauthorized = () =>
      respond(() => ({ status: 401, data: { error: "Invalid or expired session", code: "UNAUTHORIZED" } }));

    await expect(
      api.get("/user/me", { adapter: unauthorized() })
    ).rejects.toMatchObject({ response: { status: 401 } });
    expect(handler).toHaveBeenCalledTimes(1);

    await expect(
      api.post("/user/login", { email: "a@b.co", password: "wrong" }, { adapter: unauthorized() })
    ).rejects.toMatchObject({ response: { status: 401 } });
    await expect(
      api.post("/user/signup", {}, { adapter: unauthorized() })
    ).rejects.toMatchObject({ response: { status: 401 } });
    expect(handler).toHaveBeenCalledTimes(1);

    await expect(
      api.get("/user/me", {
        suppressAuthHandler: true,
        adapter: unauthorized(),
      })
    ).rejects.toMatchObject({ response: { status: 401 } });
    expect(handler).toHaveBeenCalledTimes(1);

    await expect(
      api.get("/user/me", {
        adapter: respond(() => ({ status: 403, data: { error: "Origin not allowed", code: "ORIGIN_NOT_ALLOWED" } })),
      })
    ).rejects.toMatchObject({ response: { status: 403 } });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("treats a non-function handler as absent", async () => {
    setUnauthorizedHandler("not-a-function");
    await expect(
      api.get("/user/me", {
        adapter: respond(() => ({ status: 401, data: { error: "nope" } })),
      })
    ).rejects.toMatchObject({ response: { status: 401 } });
  });
});

describe("api helpers", () => {
  it("reads and decodes cookies", () => {
    document.cookie = "other=1; path=/";
    setCsrfCookie("abc%3D123");
    expect(readCookie("csrf_token")).toBe("abc=123");
    expect(readCookie("missing")).toBeNull();
  });

  it("builds readable error messages", () => {
    expect(apiErrorMessage({ response: { data: { error: "Origin not allowed" } } }, "fallback")).toBe(
      "Origin not allowed"
    );
    expect(apiErrorMessage({ code: "ECONNABORTED" }, "fallback")).toContain("timed out");
    expect(apiErrorMessage(new Error("network"), "fallback")).toContain("Network error");
    expect(apiErrorMessage({ response: { status: 500, data: {} } }, "fallback")).toBe("fallback");
    expect(apiErrorMessage({ code: "ERR_CANCELED" }, "fallback")).toBe("fallback");
  });

  it("detects canceled requests", () => {
    expect(isCanceled({ code: "ERR_CANCELED" })).toBe(true);
    expect(isCanceled({ name: "CanceledError" })).toBe(true);
    expect(isCanceled({ name: "AbortError" })).toBe(true);
    expect(isCanceled(new Error("other"))).toBe(false);
  });
});
