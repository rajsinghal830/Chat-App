import { useCallback } from "react";
import toast from "react-hot-toast";
import api, { apiErrorMessage } from "../api/client";
import useChatStore from "../statemanage/useConversation";

export const MESSAGE_MAX_LENGTH = 4000;

export function generateClientMessageId() {
  try {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
    if (globalThis.crypto?.getRandomValues) {
      const bytes = new Uint8Array(16);
      globalThis.crypto.getRandomValues(bytes);
      const hex = Array.from(bytes, (byte) =>
        byte.toString(16).padStart(2, "0")
      ).join("");
      return `c_${Date.now().toString(36)}_${hex}`;
    }
  } catch {
    // Fall through to the timestamp/random fallback below.
  }
  return `c_${Date.now().toString(36)}_${Math.random()
    .toString(36)
    .slice(2, 12)}`;
}

// Handles optimistic sending with a stable clientMessageId per message. A
// failed send stays in the pending state and keeps the draft; retrying (via
// the retry control or re-submitting the same text) reuses the same
// clientMessageId so the server can deduplicate it.
function useSendMessage(peerId) {
  const id = peerId ? String(peerId) : null;
  const pending = useChatStore((state) =>
    id ? state.pending[id] || null : null
  );

  const attemptSend = useCallback(
    async (text, clientMessageId, replyToId = null) => {
      try {
        const response = await api.post(
          `/message/send/${encodeURIComponent(id)}`,
          {
            message: text,
            clientMessageId,
            ...(replyToId ? { replyToId } : {}),
          }
        );
        const store = useChatStore.getState();
        const saved = response.data;
        if (saved && saved._id) {
          // addMessage merges/dedupes and clears the matching pending entry.
          store.addMessage(saved);
        }
        store.removePending(id, clientMessageId);
        const latest = useChatStore.getState();
        const draft = latest.drafts[id];
        // Only clear the draft if the user has not changed it while the request
        // was in flight; surrounding whitespace does not count as an edit.
        if (typeof draft === "string" && draft.trim() === text) {
          latest.clearDraft(id);
        }
        if (latest.replyTo[id] && (!replyToId || String(latest.replyTo[id]._id) === String(replyToId))) {
          latest.setReplyTo(id, null);
        }
        return { ok: true, message: saved };
      } catch (error) {
        const errorMessage = apiErrorMessage(
          error,
          "Message could not be sent. Your draft was kept."
        );
        useChatStore.getState().failPending(id, clientMessageId, errorMessage);
        return { ok: false, error: errorMessage };
      }
    },
    [id]
  );

  const sendMessages = useCallback(
    async (rawText) => {
      if (!id) return { ok: false };
      const text = typeof rawText === "string" ? rawText.trim() : "";
      if (!text) return { ok: false };
      if (text.length > MESSAGE_MAX_LENGTH) {
        toast.error("Messages can be at most 4000 characters.");
        return { ok: false };
      }

      const state = useChatStore.getState();
      if (state.connectionStatus !== "online") {
        toast.error("You are offline. Your draft was kept.");
        return { ok: false };
      }
      const existing = state.pending[id];
      if (existing?.status === "sending") return { ok: false };

      let clientMessageId;
      if (existing?.status === "failed" && existing.message === text) {
        // Retrying the same text: reuse the idempotency key.
        clientMessageId = existing.clientMessageId;
        state.retryPending(id);
      } else {
        clientMessageId = generateClientMessageId();
        state.addPending(id, { clientMessageId, message: text });
      }
      const reply = state.replyTo[id];
      return attemptSend(text, clientMessageId, reply?._id || null);
    },
    [id, attemptSend]
  );

  const retryFailed = useCallback(async () => {
    if (!id) return { ok: false };
    const state = useChatStore.getState();
    const existing = state.pending[id];
    if (!existing || existing.status !== "failed") return { ok: false };
    if (state.connectionStatus !== "online") {
      toast.error("You are offline. Your message was not retried.");
      return { ok: false };
    }
    state.retryPending(id);
    const reply = state.replyTo[id];
    return attemptSend(existing.message, existing.clientMessageId, reply?._id || null);
  }, [id, attemptSend]);

  return {
    sendMessages,
    retryFailed,
    pending,
    isSending: pending?.status === "sending",
  };
}

export default useSendMessage;
