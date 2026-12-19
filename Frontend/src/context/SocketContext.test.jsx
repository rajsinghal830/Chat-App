import { render } from "@testing-library/react";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { AuthContext } from "./authContext";
import { SocketProvider } from "./SocketContext.jsx";

const mockSocket = {
  on: vi.fn(),
  off: vi.fn(),
  disconnect: vi.fn(),
};

const ioMock = vi.fn(() => mockSocket);

vi.mock("socket.io-client", () => ({
  io: (...args) => ioMock(...args),
}));

describe("SocketProvider transport configuration", () => {
  beforeEach(() => {
    ioMock.mockClear();
    mockSocket.on.mockClear();
    mockSocket.off.mockClear();
    mockSocket.disconnect.mockClear();
  });

  it("prefers WebSocket with tryAllTransports polling fallback and closeOnBeforeunload", () => {
    render(
      <AuthContext.Provider
        value={{ authUser: { _id: "user-123" }, invalidateSession: vi.fn() }}
      >
        <SocketProvider>
          <div>child</div>
        </SocketProvider>
      </AuthContext.Provider>
    );

    expect(ioMock).toHaveBeenCalledTimes(1);
    expect(ioMock).toHaveBeenCalledWith(
      expect.objectContaining({
        withCredentials: true,
        transports: ["websocket", "polling"],
        tryAllTransports: true,
        closeOnBeforeunload: true,
        reconnection: true,
      })
    );
  });
});
