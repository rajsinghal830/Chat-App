import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach, vi } from "vitest";
import { setUnauthorizedHandler } from "../api/client";
import { resetChatStoreForTests } from "../statemanage/useConversation";

afterEach(() => {
  cleanup();
  resetChatStoreForTests();
  setUnauthorizedHandler(null);
  if (typeof localStorage !== "undefined") localStorage.clear();
  if (typeof document !== "undefined") {
    document.cookie = "csrf_token=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/";
  }
  vi.useRealTimers();
  vi.restoreAllMocks();
});
