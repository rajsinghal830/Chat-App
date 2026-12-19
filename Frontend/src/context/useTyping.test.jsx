import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const socket = { connected: true, emit: vi.fn() };

vi.mock("./socketContext", () => ({
  useSocketContext: () => ({ socket, onlineUsers: [] }),
}));

import useTyping from "./useTyping";

describe("useTyping", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    socket.emit.mockReset();
    socket.connected = true;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("emits typing start once, auto-stops after inactivity, and stops explicitly", () => {
    const { result } = renderHook(() => useTyping("peer-b"));

    act(() => {
      result.current.startTyping();
      result.current.startTyping();
    });
    expect(socket.emit).toHaveBeenCalledTimes(1);
    expect(socket.emit).toHaveBeenCalledWith("typing", { peerId: "peer-b", isTyping: true });

    act(() => {
      vi.advanceTimersByTime(1000);
      result.current.startTyping();
    });
    expect(socket.emit).toHaveBeenCalledTimes(1);

    act(() => {
      vi.advanceTimersByTime(2499);
    });
    expect(socket.emit).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(socket.emit).toHaveBeenLastCalledWith("typing", { peerId: "peer-b", isTyping: false });
    expect(socket.emit).toHaveBeenCalledTimes(2);

    act(() => {
      result.current.startTyping();
      result.current.stopTyping();
    });
    expect(socket.emit).toHaveBeenLastCalledWith("typing", { peerId: "peer-b", isTyping: false });
    expect(socket.emit).toHaveBeenCalledTimes(4);

    act(() => {
      result.current.stopTyping();
    });
    expect(socket.emit).toHaveBeenCalledTimes(4);
  });

  it("emits a stop event on unmount while typing and does nothing when offline", () => {
    const { result, unmount } = renderHook(() => useTyping("peer-c"));
    act(() => {
      result.current.startTyping();
    });
    expect(socket.emit).toHaveBeenCalledWith("typing", { peerId: "peer-c", isTyping: true });
    unmount();
    expect(socket.emit).toHaveBeenLastCalledWith("typing", { peerId: "peer-c", isTyping: false });

    socket.emit.mockReset();
    socket.connected = false;
    const offline = renderHook(() => useTyping("peer-c"));
    act(() => {
      offline.result.current.startTyping();
    });
    expect(socket.emit).not.toHaveBeenCalled();
    offline.unmount();
  });
});
