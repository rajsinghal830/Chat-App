import api, { apiErrorMessage, isCanceled } from "../api/client";
import useChatStore from "../statemanage/useConversation";

export const MESSAGE_PAGE_SIZE = 30;

// Fetches the newest page for a conversation. The store generation token
// guarantees an older response cannot overwrite newer state.
export async function fetchLatestMessages(
  peerId,
  { background = false, signal } = {}
) {
  const id = String(peerId);
  const generation = useChatStore
    .getState()
    .startConversationLoad(id, { background });

  try {
    const response = await api.get(
      `/message/get/${encodeURIComponent(id)}`,
      {
        params: { limit: MESSAGE_PAGE_SIZE },
        signal,
      }
    );
    const data = response.data || {};
    useChatStore.getState().applyConversationPage({
      peerId: id,
      generation,
      messages: Array.isArray(data.messages) ? data.messages : [],
      nextCursor: data.nextCursor || null,
      hasMore: Boolean(data.hasMore),
    });
    return true;
  } catch (error) {
    if (isCanceled(error)) return false;
    useChatStore
      .getState()
      .setConversationError(
        id,
        generation,
        apiErrorMessage(error, "Could not load messages.")
      );
    return false;
  }
}

export async function fetchOlderMessages(peerId, { signal } = {}) {
  const id = String(peerId);
  const ticket = useChatStore.getState().startOlderLoad(id);
  if (!ticket) return { status: "skipped" };

  try {
    const response = await api.get(
      `/message/get/${encodeURIComponent(id)}`,
      {
        params: { limit: MESSAGE_PAGE_SIZE, cursor: ticket.cursor },
        signal,
      }
    );
    const data = response.data || {};
    useChatStore.getState().applyOlderPage({
      peerId: id,
      generation: ticket.generation,
      cursor: ticket.cursor,
      messages: Array.isArray(data.messages) ? data.messages : [],
      nextCursor: data.nextCursor || null,
      hasMore: Boolean(data.hasMore),
    });
    return { status: "ok" };
  } catch (error) {
    if (isCanceled(error)) return { status: "canceled" };
    useChatStore
      .getState()
      .setOlderError(
        id,
        ticket.generation,
        ticket.cursor,
        apiErrorMessage(error, "Could not load older messages.")
      );
    return { status: "error" };
  }
}

// Reconciles unread badges after (re)connecting the socket.
export async function reconcileUnread() {
  const revisionAtStart = useChatStore.getState().unreadRevision;
  try {
    const response = await api.get("/message/unread");
    useChatStore
      .getState()
      .applyUnreadCounts(response.data?.counts || {}, revisionAtStart);
  } catch {
    // 401 is handled globally; other failures retry on the next reconnect.
  }
}

// Refreshes the currently selected conversation in the background (used on
// reconnect). Failures leave the cached messages untouched.
export async function refreshActiveConversation() {
  const selected = useChatStore.getState().selectedConversation;
  if (!selected?._id) return false;
  return fetchLatestMessages(selected._id, { background: true });
}

// Marks a conversation read on the server (used when a message arrives over
// the socket while that conversation is already open).
export async function markConversationRead(peerId) {
  try {
    await api.post(`/message/read/${encodeURIComponent(String(peerId))}`);
  } catch {
    // Non-fatal: the next fetch of the conversation marks it read again.
  }
}
