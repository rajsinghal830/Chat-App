import { useCallback, useEffect } from "react";
import useChatStore, { EMPTY_CONVERSATION } from "../statemanage/useConversation";
import { fetchLatestMessages, fetchOlderMessages } from "./messageSync";

// Loads the latest page whenever the selected conversation changes and exposes
// cursor-based "load older" plus retry helpers. Requests are guarded by the
// store generation token so stale responses are ignored.
function useGetMessage(peerId) {
  const id = peerId ? String(peerId) : null;
  const conversation = useChatStore((state) =>
    id ? state.conversations[id] || EMPTY_CONVERSATION : EMPTY_CONVERSATION
  );

  useEffect(() => {
    if (!id) return undefined;
    const controller = new AbortController();
    const cached = Boolean(useChatStore.getState().conversations[id]?.loaded);
    fetchLatestMessages(id, {
      background: cached,
      signal: controller.signal,
    });
    return () => controller.abort();
  }, [id]);

  const loadOlder = useCallback(async () => {
    if (!id) return { status: "skipped" };
    return fetchOlderMessages(id);
  }, [id]);

  const retry = useCallback(() => {
    if (!id) return;
    const cached = Boolean(useChatStore.getState().conversations[id]?.loaded);
    fetchLatestMessages(id, { background: cached });
  }, [id]);

  return {
    messages: conversation.messages,
    loading: conversation.loading,
    loadingOlder: conversation.loadingOlder,
    hasMore: conversation.hasMore,
    error: conversation.error,
    olderError: conversation.olderError,
    loaded: conversation.loaded,
    loadOlder,
    retry,
  };
}

export default useGetMessage;
