import { create } from "zustand";

export const EMPTY_ARRAY = [];
export const EMPTY_OBJECT = Object.freeze({});
export const EMPTY_CONVERSATION = Object.freeze({
  messages: EMPTY_ARRAY,
  nextCursor: null,
  hasMore: false,
  loaded: false,
  loading: false,
  loadingOlder: false,
  error: null,
  olderError: null,
  generation: 0,
});

export function createConversationState() {
  return {
    messages: [],
    nextCursor: null,
    hasMore: false,
    loaded: false,
    loading: false,
    loadingOlder: false,
    error: null,
    olderError: null,
    generation: 0,
  };
}

function messageTime(message) {
  const time = Date.parse(message?.createdAt);
  return Number.isFinite(time) ? time : 0;
}

function compareMessages(a, b) {
  const diff = messageTime(a) - messageTime(b);
  if (diff !== 0) return diff;
  const aId = String(a?._id ?? "");
  const bId = String(b?._id ?? "");
  if (aId < bId) return -1;
  if (aId > bId) return 1;
  return 0;
}

// Merges message lists, deduplicating by server id and by
// (senderId, clientMessageId) so HTTP responses, socket events and retries
// can never produce duplicate bubbles. Newer incoming copies replace older
// ones (for example a message that gained a readAt timestamp).
export function mergeMessages(existing = [], incoming = []) {
  const byId = new Map();
  const idByClientKey = new Map();
  const clientKeyById = new Map();

  const add = (message) => {
    if (!message || !message._id) return;
    const id = String(message._id);
    const clientKey = message.clientMessageId
      ? `${String(message.senderId)}:${String(message.clientMessageId)}`
      : null;

    if (clientKey) {
      const previousId = idByClientKey.get(clientKey);
      if (previousId && previousId !== id) {
        byId.delete(previousId);
        clientKeyById.delete(previousId);
      }
      idByClientKey.set(clientKey, id);
    }

    const oldClientKey = clientKeyById.get(id);
    if (oldClientKey && oldClientKey !== clientKey) {
      idByClientKey.delete(oldClientKey);
    }
    if (clientKey) clientKeyById.set(id, clientKey);
    byId.set(id, message);
  };

  if (Array.isArray(existing)) existing.forEach(add);
  if (Array.isArray(incoming)) incoming.forEach(add);
  return Array.from(byId.values()).sort(compareMessages);
}

function normalizeCounts(rawCounts) {
  const result = {};
  if (!rawCounts || typeof rawCounts !== "object") return result;
  for (const [peerId, value] of Object.entries(rawCounts)) {
    const count = Number(value);
    if (Number.isFinite(count) && count > 0) result[String(peerId)] = Math.floor(count);
  }
  return result;
}

function withoutKey(map, key) {
  if (!(key in map)) return map;
  const next = { ...map };
  delete next[key];
  return next;
}

function upsertSummary(state, message) {
  if (!message || !message._id || !state.authUserId) return state.conversationMeta;
  const selfId = String(state.authUserId);
  const senderId = String(message.senderId);
  const receiverId = String(message.receiverId);
  const peerId = senderId === selfId ? receiverId : senderId;
  const existing = state.conversationMeta[peerId] || {
    peerId,
    peer: state.selectedConversation && String(state.selectedConversation._id) === peerId
      ? state.selectedConversation
      : null,
    lastMessage: null,
    lastActivityAt: null,
    unreadCount: state.unreadCounts[peerId] || 0,
  };
  const existingTime = Date.parse(existing.lastMessage?.createdAt || existing.lastActivityAt || 0) || 0;
  const incomingTime = Date.parse(message.createdAt || 0) || 0;
  if (existing.lastMessage && incomingTime < existingTime) return state.conversationMeta;
  return {
    ...state.conversationMeta,
    [peerId]: {
      ...existing,
      lastMessage: message,
      lastActivityAt: message.createdAt || existing.lastActivityAt,
      unreadCount: state.unreadCounts[peerId] || 0,
    },
  };
}

export const useChatStore = create((set, get) => ({
  authUserId: null,
  selectedConversation: null,
  conversations: {},
  unreadCounts: {},
  unreadRevision: 0,
  drafts: {},
  pending: {},
  connectionStatus: "offline",
  typingByUser: {},
  lastSeenByUser: {},
  replyTo: {},
  conversationMeta: {},

  setSession: (userId) => {
    if (!userId) {
      get().resetSession();
      return;
    }
    set({
      authUserId: String(userId),
      selectedConversation: null,
      conversations: {},
      unreadCounts: {},
      unreadRevision: 0,
      drafts: {},
      pending: {},
      typingByUser: {},
      lastSeenByUser: {},
      replyTo: {},
      conversationMeta: {},
    });
  },

  resetSession: () => {
    set({
      authUserId: null,
      selectedConversation: null,
      conversations: {},
      unreadCounts: {},
      unreadRevision: 0,
      drafts: {},
      pending: {},
      connectionStatus: "offline",
      typingByUser: {},
      lastSeenByUser: {},
      replyTo: {},
      conversationMeta: {},
    });
  },

  setConnectionStatus: (status) => set({ connectionStatus: status }),

  selectConversation: (user) => {
    const normalized = user
      ? { _id: String(user._id), fullname: user.fullname, email: user.email }
      : null;
    set((state) => {
      if (!normalized) return { selectedConversation: null };
      const unreadCounts = withoutKey(state.unreadCounts, normalized._id);
      const existingMeta = state.conversationMeta[normalized._id];
      return {
        selectedConversation: normalized,
        unreadCounts,
        conversationMeta: existingMeta
          ? {
              ...state.conversationMeta,
              [normalized._id]: {
                ...existingMeta,
                peer: normalized,
                unreadCount: 0,
              },
            }
          : state.conversationMeta,
        unreadRevision:
          unreadCounts === state.unreadCounts
            ? state.unreadRevision
            : state.unreadRevision + 1,
      };
    });
  },

  // Invalidates any in-flight load for this conversation and optionally shows
  // the initial loading state. Returns the generation token the caller must
  // present when applying the response.
  startConversationLoad: (peerId, { background = false } = {}) => {
    const id = String(peerId);
    const previous = get().conversations[id] || createConversationState();
    const generation = previous.generation + 1;
    set((state) => ({
      conversations: {
        ...state.conversations,
        [id]: {
          ...previous,
          generation,
          loading: background ? previous.loading && !previous.loaded : true,
          loadingOlder: false,
          olderError: null,
          error: background ? previous.error : null,
        },
      },
    }));
    return generation;
  },

  applyConversationPage: ({
    peerId,
    generation,
    messages = [],
    nextCursor = null,
    hasMore = false,
  }) => {
    const id = String(peerId);
    set((state) => {
      const conv = state.conversations[id];
      if (!conv || conv.generation !== generation) return state;
      return {
        conversations: {
          ...state.conversations,
          [id]: {
            ...conv,
            messages: mergeMessages(conv.messages, messages),
            nextCursor: nextCursor || null,
            hasMore: Boolean(hasMore),
            loaded: true,
            loading: false,
            loadingOlder: false,
            error: null,
            olderError: null,
          },
        },
        // Opening the latest page marks the peer's messages as read.
        ...(id in state.unreadCounts
          ? {
              unreadCounts: withoutKey(state.unreadCounts, id),
              unreadRevision: state.unreadRevision + 1,
              conversationMeta: state.conversationMeta[id]
                ? {
                    ...state.conversationMeta,
                    [id]: { ...state.conversationMeta[id], unreadCount: 0 },
                  }
                : state.conversationMeta,
            }
          : {}),
      };
    });
  },

  setConversationError: (peerId, generation, message) => {
    const id = String(peerId);
    set((state) => {
      const conv = state.conversations[id];
      if (!conv || conv.generation !== generation) return state;
      return {
        conversations: {
          ...state.conversations,
          [id]: {
            ...conv,
            loading: false,
            error: conv.loaded ? null : message || "Could not load messages.",
          },
        },
      };
    });
  },

  startOlderLoad: (peerId) => {
    const id = String(peerId);
    const conv = get().conversations[id];
    if (!conv || conv.loading || conv.loadingOlder || !conv.hasMore || !conv.nextCursor) {
      return null;
    }
    const ticket = { generation: conv.generation, cursor: conv.nextCursor };
    set((state) => {
      const current = state.conversations[id];
      if (!current || current.generation !== ticket.generation) return state;
      return {
        conversations: {
          ...state.conversations,
          [id]: { ...current, loadingOlder: true, olderError: null },
        },
      };
    });
    return ticket;
  },

  applyOlderPage: ({ peerId, generation, cursor, messages = [], nextCursor = null, hasMore = false }) => {
    const id = String(peerId);
    set((state) => {
      const conv = state.conversations[id];
      if (
        !conv ||
        conv.generation !== generation ||
        conv.nextCursor !== cursor
      ) {
        return state;
      }
      return {
        conversations: {
          ...state.conversations,
          [id]: {
            ...conv,
            messages: mergeMessages(conv.messages, messages),
            nextCursor: nextCursor || null,
            hasMore: Boolean(hasMore),
            loadingOlder: false,
            olderError: null,
          },
        },
      };
    });
  },

  setOlderError: (peerId, generation, cursor, message) => {
    const id = String(peerId);
    set((state) => {
      const conv = state.conversations[id];
      if (!conv || conv.generation !== generation || conv.nextCursor !== cursor) {
        return state;
      }
      return {
        conversations: {
          ...state.conversations,
          [id]: {
            ...conv,
            loadingOlder: false,
            olderError: message || "Could not load older messages.",
          },
        },
      };
    });
  },

  // Handles a message from HTTP or Socket.IO. Own messages are merged and
  // acknowledged (pending entry removed); incoming messages for a background
  // conversation increment that conversation's unread count.
  addMessage: (message) => {
    if (!message || !message._id) return;
    set((state) => {
      const selfId = state.authUserId ? String(state.authUserId) : null;
      const senderId = String(message.senderId);
      const receiverId = String(message.receiverId);
      if (!selfId) return state;
      const peerId = senderId === selfId ? receiverId : senderId;
      const previous = state.conversations[peerId] || createConversationState();
      const alreadyPresent = previous.messages.some(
        (existing) =>
          String(existing._id) === String(message._id) ||
          (Boolean(message.clientMessageId) &&
            Boolean(existing.clientMessageId) &&
            String(existing.senderId) === senderId &&
            String(existing.clientMessageId) === String(message.clientMessageId))
      );
      const nextConversation = {
        ...previous,
        messages: mergeMessages(previous.messages, [message]),
      };

      const update = {
        conversations: {
          ...state.conversations,
          [peerId]: nextConversation,
        },
      };

      const isOwn = senderId === selfId;
      const isActive =
        state.selectedConversation &&
        String(state.selectedConversation._id) === peerId;

      if (!isOwn && !isActive && !alreadyPresent) {
        update.unreadCounts = {
          ...state.unreadCounts,
          [peerId]: (state.unreadCounts[peerId] || 0) + 1,
        };
        update.unreadRevision = state.unreadRevision + 1;
      }

      const pending = state.pending[peerId];
      if (
        isOwn &&
        pending &&
        message.clientMessageId &&
        pending.clientMessageId === message.clientMessageId
      ) {
        update.pending = withoutKey(state.pending, peerId);
        if (state.drafts[peerId]?.trim() === pending.message) {
          update.drafts = withoutKey(state.drafts, peerId);
        }
        if (
          state.replyTo[peerId] &&
          String(state.replyTo[peerId]._id) === String(message.replyTo?._id)
        ) {
          update.replyTo = withoutKey(state.replyTo, peerId);
        }
      }

      update.conversationMeta = upsertSummary(
        {
          ...state,
          unreadCounts: update.unreadCounts || state.unreadCounts,
        },
        message
      );
      return update;
    });
  },

  // Applies server unread counts without clobbering live increments that
  // arrived after the request started (detected with the revision counter).
  applyUnreadCounts: (rawCounts, revisionAtStart) => {
    set((state) => {
      const serverCounts = normalizeCounts(rawCounts);
      const selectedId = state.selectedConversation
        ? String(state.selectedConversation._id)
        : null;
      let unreadCounts;
      if (revisionAtStart === state.unreadRevision) {
        unreadCounts = {};
        for (const [peerId, count] of Object.entries(serverCounts)) {
          if (peerId !== selectedId) unreadCounts[peerId] = count;
        }
      } else {
        unreadCounts = { ...state.unreadCounts };
        for (const [peerId, count] of Object.entries(serverCounts)) {
          if (peerId === selectedId) continue;
          unreadCounts[peerId] = Math.max(unreadCounts[peerId] || 0, count);
        }
      }
      const conversationMeta = { ...state.conversationMeta };
      for (const [peerId, meta] of Object.entries(conversationMeta)) {
        conversationMeta[peerId] = { ...meta, unreadCount: unreadCounts[peerId] || 0 };
      }
      return {
        unreadCounts,
        unreadRevision: state.unreadRevision + 1,
        conversationMeta,
      };
    });
  },

  setConversationMeta: (summaries = []) => {
    set((state) => {
      const conversationMeta = { ...state.conversationMeta };
      for (const summary of summaries) {
        if (!summary?.peerId) continue;
        const peerId = String(summary.peerId);
        const existing = conversationMeta[peerId];
        const incomingTime = Date.parse(summary.lastActivityAt || summary.lastMessage?.createdAt || 0) || 0;
        const existingTime = Date.parse(
          existing?.lastActivityAt || existing?.lastMessage?.createdAt || 0
        ) || 0;
        if (existing && existingTime > incomingTime) {
          conversationMeta[peerId] = {
            ...existing,
            peer: summary.peer || existing.peer,
            unreadCount: state.unreadCounts[peerId] || summary.unreadCount || 0,
          };
        } else {
          conversationMeta[peerId] = {
            ...summary,
            peerId,
            unreadCount: state.unreadCounts[peerId] ?? summary.unreadCount ?? 0,
          };
        }
      }
      return { conversationMeta };
    });
  },

  updateMessage: (message) => {
    if (!message || !message._id) return;
    set((state) => {
      const selfId = state.authUserId ? String(state.authUserId) : null;
      if (!selfId) return state;
      const senderId = String(message.senderId);
      const receiverId = String(message.receiverId);
      const peerId = senderId === selfId ? receiverId : senderId;
      const previous = state.conversations[peerId] || createConversationState();
      const nextConversation = {
        ...previous,
        messages: mergeMessages(previous.messages, [message]),
      };
      return {
        conversations: {
          ...state.conversations,
          [peerId]: nextConversation,
        },
        conversationMeta: upsertSummary(state, message),
      };
    });
  },

  applyMessageDeleted: ({ messageId, scope, peerId }) => {
    if (!messageId) return;
    set((state) => {
      if (scope === "me") {
        const id = peerId ? String(peerId) : null;
        if (!id) return state;
        const conversation = state.conversations[id];
        if (!conversation) return state;
        return {
          conversations: {
            ...state.conversations,
            [id]: {
              ...conversation,
              messages: conversation.messages.filter(
                (message) => String(message._id) !== String(messageId)
              ),
            },
          },
        };
      }
      const conversations = { ...state.conversations };
      let changed = false;
      for (const [id, conversation] of Object.entries(conversations)) {
        if (!conversation.messages.some((message) => String(message._id) === String(messageId))) {
          continue;
        }
        changed = true;
        conversations[id] = {
          ...conversation,
          messages: conversation.messages.map((message) =>
            String(message._id) === String(messageId)
              ? {
                  ...message,
                  message: "",
                  deletedForEveryone: true,
                  editedAt: null,
                }
              : message
          ),
        };
      }
      if (!changed) return state;
      return { conversations };
    });
  },

  markMessagesRead: (readerId, readAt) => {
    const id = String(readerId);
    const timestamp = readAt || new Date().toISOString();
    set((state) => {
      const selfId = state.authUserId ? String(state.authUserId) : null;
      if (!selfId) return state;
      const conversation = state.conversations[id];
      if (!conversation) return state;
      let changed = false;
      const messages = conversation.messages.map((message) => {
        if (
          String(message.senderId) === selfId &&
          String(message.receiverId) === id &&
          !message.readAt
        ) {
          changed = true;
          return { ...message, readAt: timestamp, deliveredAt: message.deliveredAt || timestamp };
        }
        return message;
      });
      if (!changed) return state;
      return {
        conversations: {
          ...state.conversations,
          [id]: { ...conversation, messages },
        },
      };
    });
  },

  markMessagesDelivered: (recipientId, deliveredAt) => {
    const id = String(recipientId);
    const timestamp = deliveredAt || new Date().toISOString();
    set((state) => {
      const selfId = state.authUserId ? String(state.authUserId) : null;
      if (!selfId) return state;
      const conversation = state.conversations[id];
      if (!conversation) return state;
      let changed = false;
      const messages = conversation.messages.map((message) => {
        if (
          String(message.senderId) === selfId &&
          String(message.receiverId) === id &&
          !message.deliveredAt
        ) {
          changed = true;
          return { ...message, deliveredAt: timestamp };
        }
        return message;
      });
      if (!changed) return state;
      return {
        conversations: {
          ...state.conversations,
          [id]: { ...conversation, messages },
        },
      };
    });
  },

  setTyping: (userId, isTyping) => {
    const id = String(userId);
    set((state) => {
      if (isTyping) return { typingByUser: { ...state.typingByUser, [id]: true } };
      return { typingByUser: withoutKey(state.typingByUser, id) };
    });
  },

  setLastSeen: (userId, lastSeenAt) => {
    const id = String(userId);
    set((state) => ({
      lastSeenByUser: {
        ...state.lastSeenByUser,
        [id]: lastSeenAt || null,
      },
    }));
  },

  setReplyTo: (peerId, message) => {
    const id = String(peerId);
    set((state) => {
      if (!message) return { replyTo: withoutKey(state.replyTo, id) };
      return {
        replyTo: {
          ...state.replyTo,
          [id]: {
            _id: String(message._id),
            senderId: String(message.senderId),
            message: String(message.message || "").slice(0, 240),
          },
        },
      };
    });
  },

  setDraft: (peerId, text) => {
    const id = String(peerId);
    const value = typeof text === "string" ? text : "";
    set((state) => {
      if (!value) {
        return state.drafts[id] === undefined && !(id in state.drafts)
          ? state
          : { drafts: withoutKey(state.drafts, id) };
      }
      return { drafts: { ...state.drafts, [id]: value } };
    });
  },

  clearDraft: (peerId) => {
    const id = String(peerId);
    set((state) => ({ drafts: withoutKey(state.drafts, id) }));
  },

  addPending: (peerId, { clientMessageId, message }) => {
    const id = String(peerId);
    set((state) => ({
      pending: {
        ...state.pending,
        [id]: {
          clientMessageId,
          message,
          status: "sending",
          error: null,
        },
      },
    }));
  },

  failPending: (peerId, clientMessageId, error) => {
    const id = String(peerId);
    set((state) => {
      const pending = state.pending[id];
      if (!pending || pending.clientMessageId !== clientMessageId) return state;
      return {
        pending: {
          ...state.pending,
          [id]: { ...pending, status: "failed", error: error || "Message not sent." },
        },
      };
    });
  },

  retryPending: (peerId) => {
    const id = String(peerId);
    set((state) => {
      const pending = state.pending[id];
      if (!pending || pending.status !== "failed") return state;
      return {
        pending: {
          ...state.pending,
          [id]: { ...pending, status: "sending", error: null },
        },
      };
    });
  },

  removePending: (peerId, clientMessageId) => {
    const id = String(peerId);
    set((state) => {
      const pending = state.pending[id];
      if (!pending) return state;
      if (clientMessageId && pending.clientMessageId !== clientMessageId) {
        return state;
      }
      return { pending: withoutKey(state.pending, id) };
    });
  },
}));

export function resetChatStoreForTests() {
  useChatStore.getState().resetSession();
  useChatStore.setState({
    selectedConversation: null,
    conversations: {},
    unreadCounts: {},
    unreadRevision: 0,
    drafts: {},
    pending: {},
    connectionStatus: "offline",
    typingByUser: {},
    lastSeenByUser: {},
    replyTo: {},
    conversationMeta: {},
  });
}

// Backwards-compatible default export used by components.
export default useChatStore;
