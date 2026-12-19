import { useCallback, useEffect, useRef, useState } from "react";
import api, { apiErrorMessage } from "../api/client";
import useChatStore from "../statemanage/useConversation";
import { useSocketContext } from "./socketContext";

// Loads server-side conversation summaries ordered by latest activity and
// refreshes them whenever the socket reconnects so missed activity appears.
export default function useConversationList() {
  const { socket } = useSocketContext();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const requestRef = useRef(0);

  const refresh = useCallback(async () => {
    const requestId = ++requestRef.current;
    try {
      const response = await api.get("/message/conversations", {
        params: { limit: 50 },
      });
      if (requestId !== requestRef.current) return;
      const conversations = response.data?.conversations || [];
      useChatStore.getState().setConversationMeta(conversations);
      setError(null);
    } catch (err) {
      if (requestId !== requestRef.current) return;
      setError(apiErrorMessage(err, "Could not load conversations."));
    } finally {
      if (requestId === requestRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(() => {
    if (!socket) return undefined;
    const handleConnect = () => refresh();
    socket.on("connect", handleConnect);
    return () => socket.off("connect", handleConnect);
  }, [socket, refresh]);

  return { loading, error, refresh };
}
