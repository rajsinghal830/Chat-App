import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import api from "../api/client";
import useGetAllUsers from "./useGetAllUsers";

const alice = { _id: "u-alice", fullname: "Alice", email: "alice@example.com" };
const bob = { _id: "u-bob", fullname: "Bob", email: "bob@example.com" };
const carol = { _id: "u-carol", fullname: "Carol", email: "carol@example.com" };
const dave = { _id: "u-dave", fullname: "Dave", email: "dave@example.com" };

async function flush() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

describe("useGetAllUsers", () => {
  it("loads the first page, debounces search changes, and ignores non-matching responses", async () => {
    vi.useFakeTimers();
    const get = vi.spyOn(api, "get").mockImplementation(async (_url, options) => {
      const search = options?.params?.search;
      if (search === "al") {
        return { data: { users: [alice], nextCursor: null, hasMore: false } };
      }
      return { data: { users: [bob], nextCursor: null, hasMore: false } };
    });

    const { result, rerender } = renderHook(
      ({ search }) => useGetAllUsers(search),
      { initialProps: { search: "" } }
    );
    expect(result.current.loading).toBe(true);

    await flush();
    expect(get).toHaveBeenCalledTimes(1);
    expect(get.mock.calls[0][0]).toBe("/user/allusers");
    expect(get.mock.calls[0][1].params).toEqual({ search: undefined, limit: 20 });
    expect(result.current.loading).toBe(false);
    expect(result.current.allUsers).toEqual([bob]);

    // Typing "a" then "al": only the final value after 300ms triggers a request.
    rerender({ search: "a" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    rerender({ search: "al" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(299);
    });
    expect(get).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(get).toHaveBeenCalledTimes(2);
    expect(get.mock.calls[1][1].params).toEqual({ search: "al", limit: 20 });
    expect(result.current.allUsers).toEqual([alice]);
    expect(result.current.loading).toBe(false);

    // A new search shows the loading state and replaces the previous results.
    let resolveSearch;
    get.mockImplementationOnce(
      () => new Promise((resolve) => { resolveSearch = resolve; })
    );
    rerender({ search: "bo" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(result.current.loading).toBe(true);
    expect(result.current.allUsers).toEqual([]);
    await act(async () => {
      resolveSearch({ data: { users: [bob], nextCursor: null, hasMore: false } });
    });
    await flush();
    expect(result.current.allUsers).toEqual([bob]);
  });

  it("paginates with the returned cursor, deduplicates users, and stops when exhausted", async () => {
    vi.useFakeTimers();
    const get = vi.spyOn(api, "get")
      .mockResolvedValueOnce({
        data: { users: [alice], nextCursor: "cursor-1", hasMore: true },
      })
      .mockResolvedValueOnce({
        data: { users: [bob, alice], nextCursor: "cursor-2", hasMore: true },
      })
      .mockResolvedValueOnce({
        data: { users: [carol], nextCursor: null, hasMore: false },
      });

    const { result } = renderHook(() => useGetAllUsers(""));
    await flush();
    expect(result.current.allUsers).toEqual([alice]);
    expect(result.current.hasMore).toBe(true);

    let firstMore;
    let secondMore;
    await act(async () => {
      firstMore = result.current.loadMore();
      // A concurrent call before React re-renders is ignored by the in-flight guard.
      secondMore = result.current.loadMore();
      await Promise.all([firstMore, secondMore]);
    });
    expect(get).toHaveBeenCalledTimes(2);
    expect(get.mock.calls[1][1].params).toEqual({
      search: undefined,
      cursor: "cursor-1",
      limit: 20,
    });
    expect(result.current.allUsers).toEqual([alice, bob]);
    expect(result.current.loadingMore).toBe(false);

    await act(async () => {
      await result.current.loadMore();
    });
    expect(get).toHaveBeenCalledTimes(3);
    expect(get.mock.calls[2][1].params).toEqual({
      search: undefined,
      cursor: "cursor-2",
      limit: 20,
    });
    expect(result.current.allUsers).toEqual([alice, bob, carol]);
    expect(result.current.hasMore).toBe(false);

    // No cursor left: loadMore is a no-op.
    await act(async () => {
      await result.current.loadMore();
    });
    expect(get).toHaveBeenCalledTimes(3);
  });

  it("surfaces errors with a retry action", async () => {
    vi.useFakeTimers();
    const get = vi.spyOn(api, "get")
      .mockRejectedValueOnce({ response: { status: 503, data: {} } })
      .mockResolvedValueOnce({ data: { users: [dave], nextCursor: null, hasMore: false } });

    const { result } = renderHook(() => useGetAllUsers(""));
    await flush();
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBe("Could not load users.");
    expect(result.current.allUsers).toEqual([]);

    await act(async () => {
      result.current.retry();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(get).toHaveBeenCalledTimes(2);
    expect(result.current.error).toBeNull();
    expect(result.current.allUsers).toEqual([dave]);
  });

  it("keeps the newest search result even when an older request resolves later", async () => {
    vi.useFakeTimers();
    const pending = [];
    const signals = [];
    vi.spyOn(api, "get").mockImplementation((_url, options) => {
      signals.push(options.signal);
      return new Promise((resolve, reject) => {
        pending.push({ resolve, reject });
      });
    });

    const { result, rerender } = renderHook(
      ({ search }) => useGetAllUsers(search),
      { initialProps: { search: "" } }
    );
    expect(pending).toHaveLength(1);

    rerender({ search: "bob" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(pending).toHaveLength(2);
    // The in-flight request for the old query was aborted.
    expect(signals[0].aborted).toBe(true);
    expect(signals[1].aborted).toBe(false);

    // Even if the server ignores the abort and the older response arrives last,
    // it must not overwrite the newer search results.
    await act(async () => {
      pending[1].resolve({ data: { users: [bob], nextCursor: null, hasMore: false } });
    });
    await flush();
    expect(result.current.allUsers).toEqual([bob]);

    await act(async () => {
      pending[0].resolve({ data: { users: [alice, carol], nextCursor: "old", hasMore: true } });
    });
    await flush();
    expect(result.current.allUsers).toEqual([bob]);
    expect(result.current.hasMore).toBe(false);
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBeNull();
  });
});
