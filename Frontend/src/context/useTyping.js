import { useCallback, useEffect, useRef } from "react";
import { useSocketContext } from "./socketContext";

// Emits ephemeral typing events to the current conversation peer. A stop event
// is sent on blur, when the text becomes empty, before sending, and on unmount.
export default function useTyping(peerId) {
  const { socket } = useSocketContext();
  const id = peerId ? String(peerId) : null;
  const typingRef = useRef(false);
  const timeoutRef = useRef(null);

  const send = useCallback(
    (isTyping) => {
      if (!socket || !id || !socket.connected) return;
      socket.emit("typing", { peerId: id, isTyping });
    },
    [socket, id]
  );

  const stop = useCallback(() => {
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
    if (typingRef.current) {
      typingRef.current = false;
      send(false);
    }
  }, [send]);

  const start = useCallback(() => {
    if (!id) return;
    if (!typingRef.current) {
      typingRef.current = true;
      send(true);
    }
    if (timeoutRef.current) clearTimeout(timeoutRef.current);
    timeoutRef.current = setTimeout(() => {
      timeoutRef.current = null;
      if (typingRef.current) {
        typingRef.current = false;
        send(false);
      }
    }, 2500);
  }, [id, send]);

  useEffect(() => {
    return () => {
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
      if (typingRef.current && socket && id) {
        socket.emit("typing", { peerId: id, isTyping: false });
      }
      typingRef.current = false;
      timeoutRef.current = null;
    };
  }, [socket, id]);

  return { startTyping: start, stopTyping: stop };
}
