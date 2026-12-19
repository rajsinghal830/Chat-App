import { useEffect, useMemo, useState } from "react";
import { io } from "socket.io-client";
import { useAuth } from "./authContext";
import SocketContext from "./socketContext";
import useChatStore from "../statemanage/useConversation";

export const SocketProvider = ({ children }) => {
  const { authUser, invalidateSession } = useAuth();
  const userId = authUser?._id ? String(authUser._id) : null;
  const [socket, setSocket] = useState(null);
  const [onlineUsers, setOnlineUsers] = useState([]);
  const [connectionStatus, setConnectionStatus] = useState("offline");

  useEffect(() => {
    if (!userId) {
      setSocket(null);
      setOnlineUsers([]);
      setConnectionStatus("offline");
      return undefined;
    }

    // Same-origin connection: identity comes from the HttpOnly session cookie
    // verified by the server. Never pass a userId in the handshake.
    // Try WebSocket first so tab closes terminate promptly (avoiding ghost
    // HTTP long-polling sockets that stay marked online until pingTimeout).
    // tryAllTransports ensures socket.io-client 4.8.x falls back to polling
    // when the initial WebSocket handshake is blocked by a proxy/firewall.
    const nextSocket = io({
      withCredentials: true,
      transports: ["websocket", "polling"],
      tryAllTransports: true,
      closeOnBeforeunload: true,
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 500,
      reconnectionDelayMax: 5000,
    });

    const setStatus = (status) => {
      setConnectionStatus(status);
      useChatStore.getState().setConnectionStatus(status);
    };

    const handleConnect = () => setStatus("online");

    const handleDisconnect = () => setStatus("offline");

    const handleConnectError = (error) => {
      setStatus("offline");
      if (error?.message === "unauthorized") {
        invalidateSession(
          "Your session is no longer valid. Please log in again."
        );
      }
    };

    const handleOnlineUsers = (users) => {
      if (!Array.isArray(users)) return;
      setOnlineUsers(
        Array.from(new Set(users.filter(Boolean).map((id) => String(id))))
      );
    };

    const handlePresenceUpdate = (payload) => {
      if (!payload || !payload.userId) return;
      const id = String(payload.userId);
      setOnlineUsers((previous) => {
        const without = previous.filter((value) => value !== id);
        return payload.online ? [...without, id] : without;
      });
      if (!payload.online) {
        useChatStore.getState().setLastSeen(id, payload.lastSeenAt || null);
      }
    };

    const handlePresenceState = (entries) => {
      if (!Array.isArray(entries)) return;
      const online = [];
      for (const entry of entries) {
        if (!entry?.userId) continue;
        const id = String(entry.userId);
        if (entry.online) online.push(id);
        useChatStore.getState().setLastSeen(id, entry.lastSeenAt || null);
      }
      setOnlineUsers(Array.from(new Set(online)));
    };

    const handleSessionRevoked = (payload) => {
      const reason = payload?.reason;
      invalidateSession(
        reason === "session_expired"
          ? "Your session expired. Please log in again."
          : "Your session was ended. Please log in again."
      );
    };

    nextSocket.on("connect", handleConnect);
    nextSocket.on("disconnect", handleDisconnect);
    nextSocket.on("connect_error", handleConnectError);
    nextSocket.on("onlineUsers", handleOnlineUsers);
    nextSocket.on("presenceState", handlePresenceState);
    nextSocket.on("presenceUpdate", handlePresenceUpdate);
    nextSocket.on("sessionRevoked", handleSessionRevoked);

    setSocket(nextSocket);
    setStatus("connecting");

    return () => {
      // Remove only the handlers owned by this effect before closing.
      nextSocket.off("connect", handleConnect);
      nextSocket.off("disconnect", handleDisconnect);
      nextSocket.off("connect_error", handleConnectError);
      nextSocket.off("onlineUsers", handleOnlineUsers);
      nextSocket.off("presenceState", handlePresenceState);
      nextSocket.off("presenceUpdate", handlePresenceUpdate);
      nextSocket.off("sessionRevoked", handleSessionRevoked);
      nextSocket.disconnect();
      setSocket((current) => (current === nextSocket ? null : current));
      setOnlineUsers([]);
      setConnectionStatus("offline");
      useChatStore.getState().setConnectionStatus("offline");
    };
  }, [userId, invalidateSession]);

  const value = useMemo(
    () => ({ socket, onlineUsers, connectionStatus }),
    [socket, onlineUsers, connectionStatus]
  );

  return (
    <SocketContext.Provider value={value}>{children}</SocketContext.Provider>
  );
};
