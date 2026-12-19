import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import api from "../api/client";
import useMessageSearch from "./useMessageSearch";

async function flush() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

function result(id, createdAt, overrides = {}) {
  return {
    _id: id,
    senderId: "peer-b",
    receiverId: "me",
    message: `match ${id}`,
    createdAt,
    ...overrides,
  };
}

describe("useMessageSearch", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("debounces queries, scopes by peer, and paginates without duplicates", async () => {
    const get = vi
      .spyOn(api, "get")
      .mockResolvedValueOnce({
        data: {
          messages: [result("m1", "2026-01-01T10:00:00.000Z")],
          nextCursor: "cursor-1",
          hasMore: true,
        },
      })
      .mockResolvedValueOnce({
        data: {
          messages: [
            result("m1", "2026-01-01T10:00:00.000Z"),
            result("m2", "2026-01-01T10:01:00.000Z"),
          ],
          nextCursor: null,
          hasMore: false,
        },
      });

    const { result: hook, rerender } = renderHook(
      ({ query, peerId }) => useMessageSearch(query, peerId),
      { initialProps: { query: "", peerId: "peer-b" } }
    );
    expect(get).not.toHaveBeenCalled();
    expect(hook.current.query).toBe("");

    rerender({ query: "needle", peerId: "peer-b" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(299);
    });
    expect(get).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    await flush();

    expect(get).toHaveBeenCalledTimes(1);
    expect(get.mock.calls[0][0]).toBe("/message/search");
    expect(get.mock.calls[0][1].params).toEqual({
      q: "needle",
      peerId: "peer-b",
      limit: 30,
    });
    expect(hook.current.loading).toBe(false);
    expect(hook.current.messages.map((item) => item._id)).toEqual(["m1"]);
    expect(hook.current.hasMore).toBe(true);

    await act(async () => {
      await hook.current.loadMore();
    });
    expect(get).toHaveBeenCalledTimes(2);
    expect(get.mock.calls[1][1].params).toEqual({
      q: "needle",
      peerId: "peer-b",
      cursor: "cursor-1",
      limit: 30,
    });
    expect(hook.current.messages.map((item) => item._id)).toEqual(["m1", "m2"]);
    expect(hook.current.hasMore).toBe(false);
    expect(hook.current.loadingMore).toBe(false);

    // Exhausted: loadMore becomes a no-op.
    await act(async () => {
      await hook.current.loadMore();
    });
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("aborts and ignores stale responses when the query changes quickly", async () => {
    const pending = [];
    const signals = [];
    vi.spyOn(api, "get").mockImplementation((_url, options) => {
      signals.push(options.signal);
      return new Promise((resolve, reject) => {
        pending.push({ resolve, reject });
      });
    });

    const { result: hook, rerender } = renderHook(
      ({ query }) => useMessageSearch(query, null),
      { initialProps: { query: "first" } }
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(pending).toHaveLength(1);

    rerender({ query: "second" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(pending).toHaveLength(2);
    expect(signals[0].aborted).toBe(true);
    expect(signals[1].aborted).toBe(false);

    await act(async () => {
      pending[1].resolve({
        data: {
          messages: [result("new", "2026-01-01T10:05:00.000Z", { message: "second match" })],
          nextCursor: null,
          hasMore: false,
        },
      });
    });
    await flush();
    expect(hook.current.messages.map((item) => item._id)).toEqual(["new"]);

    await act(async () => {
      pending[0].resolve({
        data: {
          messages: [result("old", "2026-01-01T10:00:00.000Z", { message: "first match" })],
          nextCursor: "stale",
          hasMore: true,
        },
      });
    });
    await flush();
    expect(hook.current.messages.map((item) => item._id)).toEqual(["new"]);
    expect(hook.current.hasMore).toBe(false);
    expect(hook.current.error).toBeNull();
  });

  it("exposes server errors and clears results", async () => {
    vi.spyOn(api, "get").mockRejectedValueOnce({
      response: { status: 500, data: { error: "Search failed" } },
    });
    const { result: hook } = renderHook(() => useMessageSearch("needle", "peer-b"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    await flush();
    expect(hook.current.loading).toBe(false);
    expect(hook.current.error).toBe("Search failed");
    expect(hook.current.messages).toEqual([]);
    expect(hook.current.hasMore).toBe(false);
  });
});
