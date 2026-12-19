import { useEffect, useRef } from "react";
import sound from "../assets/notification.mp3";
import { useAuth } from "./authContext";
import { useSocketContext } from "./socketContext";
import {
  markConversationRead,
  reconcileUnread,
  refreshActiveConversation,
} from "./messageSync";
import useChatStore from "../statemanage/useConversation";

// Mounted once per authenticated session (at the App level, not inside a
// conversation view) so live events are received even when no chat is open.
export function useRealtimeEvents() {
  const { socket } = useSocketContext();
  const { authUser } = useAuth();
  const userId = authUser?._id ? String(authUser._id) : null;
  const audioRef = useRef(null);

  useEffect(() => {
    if (!socket || !userId) return undefined;

    const playNotification = () => {
      try {
        if (!audioRef.current) audioRef.current = new Audio(sound);
        const audio = audioRef.current;
        audio.currentTime = 0;
        const result = audio.play();
        if (result && typeof result.catch === "function") {
          result.catch(() => {
            // Browsers may block autoplay until the user interacts; ignore.
          });
        }
      } catch {
        // Audio is best-effort and must never break message handling.
      }
    };

    const handleNewMessage = (message) => {
      if (!message || !message._id) return;
      const fromOther = String(message.senderId) !== userId;
      const peerId = fromOther
        ? String(message.senderId)
        : String(message.receiverId);
      const wasOwn = !fromOther;

      useChatStore.getState().addMessage(message);

      if (wasOwn) return;
      playNotification();
      const state = useChatStore.getState();
      if (
        state.selectedConversation &&
        String(state.selectedConversation._id) === peerId
      ) {
        // The thread is already open, so mark the incoming message read.
        markConversationRead(peerId);
      }
    };

    const handleMessageUpdated = (message) => {
      if (!message?._id) return;
      useChatStore.getState().updateMessage(message);
    };

    const handleMessageDeleted = (payload) => {
      if (!payload?.messageId) return;
      useChatStore.getState().applyMessageDeleted(payload);
    };

    const handleMessagesRead = (payload) => {
      if (!payload?.readerId) return;
      useChatStore.getState().markMessagesRead(payload.readerId, payload.readAt);
    };

    const handleMessagesDelivered = (payload) => {
      if (!payload?.recipientId) return;
      useChatStore
        .getState()
        .markMessagesDelivered(payload.recipientId, payload.deliveredAt);
    };

    const handleTypingUpdate = (payload) => {
      if (!payload?.userId) return;
      useChatStore.getState().setTyping(payload.userId, Boolean(payload.isTyping));
    };

    const handleConnect = () => {
      // Reconcile anything missed while disconnected.
      reconcileUnread();
      refreshActiveConversation();
    };

    socket.on("newMessage", handleNewMessage);
    socket.on("messageUpdated", handleMessageUpdated);
    socket.on("messageDeleted", handleMessageDeleted);
    socket.on("messagesRead", handleMessagesRead);
    socket.on("messagesDelivered", handleMessagesDelivered);
    socket.on("typingUpdate", handleTypingUpdate);
    socket.on("connect", handleConnect);
    if (socket.connected) handleConnect();

    return () => {
      socket.off("newMessage", handleNewMessage);
      socket.off("messageUpdated", handleMessageUpdated);
      socket.off("messageDeleted", handleMessageDeleted);
      socket.off("messagesRead", handleMessagesRead);
      socket.off("messagesDelivered", handleMessagesDelivered);
      socket.off("typingUpdate", handleTypingUpdate);
      socket.off("connect", handleConnect);
    };
  }, [socket, userId]);
}

export default useRealtimeEvents;
