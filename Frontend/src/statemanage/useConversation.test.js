import { beforeEach, describe, expect, it } from "vitest";
import useChatStore, {
  mergeMessages,
  resetChatStoreForTests,
} from "./useConversation";

const ME = "user-me";
const PEER_B = "peer-b";
const PEER_C = "peer-c";

function message(overrides = {}) {
  return {
    _id: "m1",
    senderId: PEER_B,
    receiverId: ME,
    message: "hello",
    clientMessageId: null,
    createdAt: "2026-01-01T10:00:00.000Z",
    readAt: null,
    ...overrides,
  };
}

function conversation(peerId) {
  return useChatStore.getState().conversations[peerId];
}

describe("mergeMessages", () => {
  it("deduplicates by server id and by sender + clientMessageId and sorts deterministically", () => {
    const existing = [
      message({
        _id: "b",
        senderId: ME,
        receiverId: PEER_B,
        clientMessageId: "client-1",
        createdAt: "2026-01-01T10:00:02.000Z",
      }),
      message({
        _id: "a",
        senderId: ME,
        receiverId: PEER_B,
        clientMessageId: "client-2",
        createdAt: "2026-01-01T10:00:02.000Z",
      }),
    ];
    const incoming = [
      // Same client key as "b" but a different server id: the old copy goes.
      message({
        _id: "c",
        senderId: ME,
        receiverId: PEER_B,
        clientMessageId: "client-1",
        createdAt: "2026-01-01T10:00:03.000Z",
      }),
      // Same id as "a" with updated read receipt.
      message({
        _id: "a",
        senderId: ME,
        receiverId: PEER_B,
        clientMessageId: "client-2",
        createdAt: "2026-01-01T10:00:02.000Z",
        readAt: "2026-01-01T10:01:00.000Z",
      }),
      // First message, same timestamp as "a": tie-break by id.
      message({
        _id: "0",
        senderId: PEER_B,
        receiverId: ME,
        createdAt: "2026-01-01T10:00:02.000Z",
      }),
    ];

    const merged = mergeMessages(existing, incoming);
    expect(merged.map((item) => item._id)).toEqual(["0", "a", "c"]);
    expect(merged.find((item) => item._id === "a").readAt).toBe(
      "2026-01-01T10:01:00.000Z"
    );
    expect(merged.some((item) => item._id === "b")).toBe(false);
  });

  it("ignores malformed entries and keeps the input untouched", () => {
    const existing = [message()];
    const merged = mergeMessages(existing, [null, {}, message({ _id: "m1", readAt: "now" })]);
    expect(merged).toHaveLength(1);
    expect(merged[0].readAt).toBe("now");
    expect(existing[0].readAt).toBeNull();
  });
});

describe("useChatStore", () => {
  beforeEach(() => {
    resetChatStoreForTests();
    useChatStore.getState().setSession(ME);
  });

  it("merges own messages, clears the matching pending entry and draft, and dedupes duplicates", () => {
    const store = useChatStore.getState();
    store.setDraft(PEER_B, "hi there");
    store.addPending(PEER_B, { clientMessageId: "cm-1", message: "hi there" });
    expect(useChatStore.getState().pending[PEER_B].status).toBe("sending");

    const saved = message({
      _id: "m1",
      senderId: ME,
      receiverId: PEER_B,
      message: "hi there",
      clientMessageId: "cm-1",
    });
    useChatStore.getState().addMessage(saved);
    // The same message arriving again from Socket.IO or a refresh.
    useChatStore.getState().addMessage(saved);

    expect(conversation(PEER_B).messages).toHaveLength(1);
    expect(useChatStore.getState().pending[PEER_B]).toBeUndefined();
    expect(useChatStore.getState().drafts[PEER_B]).toBeUndefined();
    expect(useChatStore.getState().unreadCounts).toEqual({});
  });

  it("keeps the draft and pending failure intact when a send fails", () => {
    const store = useChatStore.getState();
    store.setDraft(PEER_B, "hello");
    store.addPending(PEER_B, { clientMessageId: "cm-1", message: "hello" });
    store.failPending(PEER_B, "cm-1", "Network error");
    expect(useChatStore.getState().drafts[PEER_B]).toBe("hello");
    expect(useChatStore.getState().pending[PEER_B]).toMatchObject({
      clientMessageId: "cm-1",
      message: "hello",
      status: "failed",
      error: "Network error",
    });
    // A stale failure for a different attempt must not overwrite the pending state.
    store.retryPending(PEER_B);
    store.failPending(PEER_B, "other-id", "stale");
    expect(useChatStore.getState().pending[PEER_B].status).toBe("sending");
  });

  it("tracks unread counts per conversation and keeps threads isolated", () => {
    const store = useChatStore.getState();
    store.selectConversation({ _id: PEER_B, fullname: "Bob", email: "bob@example.com" });

    useChatStore.getState().addMessage(message({ _id: "b1", senderId: PEER_B, receiverId: ME }));
    expect(conversation(PEER_B).messages.map((item) => item._id)).toEqual(["b1"]);
    expect(useChatStore.getState().unreadCounts).toEqual({});

    const fromC = message({ _id: "c1", senderId: PEER_C, receiverId: ME, message: "secret for A" });
    useChatStore.getState().addMessage(fromC);
    useChatStore.getState().addMessage(fromC);
    expect(useChatStore.getState().unreadCounts).toEqual({ [PEER_C]: 1 });
    expect(conversation(PEER_B).messages.map((item) => item._id)).toEqual(["b1"]);
    expect(conversation(PEER_C).messages.map((item) => item._id)).toEqual(["c1"]);

    useChatStore.getState().selectConversation({ _id: PEER_C, fullname: "Cara", email: "c@example.com" });
    expect(useChatStore.getState().unreadCounts).toEqual({});

    useChatStore.getState().addMessage(message({ _id: "b2", senderId: PEER_B, receiverId: ME }));
    expect(useChatStore.getState().unreadCounts).toEqual({ [PEER_B]: 1 });

    useChatStore.getState().selectConversation({ _id: PEER_B, fullname: "Bob", email: "bob@example.com" });
    expect(useChatStore.getState().unreadCounts).toEqual({});
  });

  it("drops stale conversation pages and older pages that no longer match", () => {
    const store = useChatStore.getState();
    const firstGeneration = store.startConversationLoad(PEER_B);
    expect(conversation(PEER_B).loading).toBe(true);
    const secondGeneration = useChatStore.getState().startConversationLoad(PEER_B);
    expect(secondGeneration).toBe(firstGeneration + 1);

    // A response for the superseded request must be ignored.
    useChatStore.getState().applyConversationPage({
      peerId: PEER_B,
      generation: firstGeneration,
      messages: [message({ _id: "old" })],
      nextCursor: "old-cursor",
      hasMore: true,
    });
    expect(conversation(PEER_B).messages).toEqual([]);
    expect(conversation(PEER_B).loading).toBe(true);

    const latest = message({ _id: "m3", createdAt: "2026-01-01T10:00:03.000Z" });
    useChatStore.getState().applyConversationPage({
      peerId: PEER_B,
      generation: secondGeneration,
      messages: [latest],
      nextCursor: "cursor-1",
      hasMore: true,
    });
    expect(conversation(PEER_B)).toMatchObject({
      loaded: true,
      loading: false,
      nextCursor: "cursor-1",
      hasMore: true,
    });

    const ticket = useChatStore.getState().startOlderLoad(PEER_B);
    expect(ticket).toEqual({ generation: secondGeneration, cursor: "cursor-1" });
    expect(useChatStore.getState().startOlderLoad(PEER_B)).toBeNull();
    expect(conversation(PEER_B).loadingOlder).toBe(true);

    // Applying with the wrong cursor (state has moved on) is ignored.
    useChatStore.getState().applyOlderPage({
      peerId: PEER_B,
      generation: secondGeneration,
      cursor: "wrong-cursor",
      messages: [message({ _id: "m2" })],
      nextCursor: "cursor-0",
      hasMore: true,
    });
    expect(conversation(PEER_B).messages.map((item) => item._id)).toEqual(["m3"]);
    expect(conversation(PEER_B).loadingOlder).toBe(true);

    // An error for a stale cursor is ignored; the matching one ends loading.
    useChatStore.getState().setOlderError(PEER_B, secondGeneration, "wrong-cursor", "stale error");
    expect(conversation(PEER_B).olderError).toBeNull();
    useChatStore.getState().setOlderError(PEER_B, secondGeneration, ticket.cursor, "Could not load older messages.");
    expect(conversation(PEER_B)).toMatchObject({
      loadingOlder: false,
      olderError: "Could not load older messages.",
    });

    const retryTicket = useChatStore.getState().startOlderLoad(PEER_B);
    expect(retryTicket).toEqual({ generation: secondGeneration, cursor: "cursor-1" });
    expect(conversation(PEER_B)).toMatchObject({ loadingOlder: true, olderError: null });

    useChatStore.getState().applyOlderPage({
      peerId: PEER_B,
      generation: secondGeneration,
      cursor: retryTicket.cursor,
      messages: [
        message({ _id: "m1", createdAt: "2026-01-01T10:00:01.000Z" }),
        message({ _id: "m2", createdAt: "2026-01-01T10:00:02.000Z" }),
      ],
      nextCursor: "cursor-0",
      hasMore: true,
    });
    expect(conversation(PEER_B).messages.map((item) => item._id)).toEqual(["m1", "m2", "m3"]);
    expect(conversation(PEER_B)).toMatchObject({
      loadingOlder: false,
      olderError: null,
      nextCursor: "cursor-0",
      hasMore: true,
    });

    const finalTicket = useChatStore.getState().startOlderLoad(PEER_B);
    expect(finalTicket).toEqual({ generation: secondGeneration, cursor: "cursor-0" });
    useChatStore.getState().applyOlderPage({
      peerId: PEER_B,
      generation: secondGeneration,
      cursor: finalTicket.cursor,
      messages: [message({ _id: "m0", createdAt: "2026-01-01T10:00:00.000Z" })],
      nextCursor: null,
      hasMore: false,
    });
    expect(conversation(PEER_B).messages.map((item) => item._id)).toEqual(["m0", "m1", "m2", "m3"]);
    expect(conversation(PEER_B).hasMore).toBe(false);
    expect(useChatStore.getState().startOlderLoad(PEER_B)).toBeNull();
  });

  it("applies reconnected unread counts without clobbering newer live increments", () => {
    let store = useChatStore.getState();
    store.selectConversation({ _id: PEER_B, fullname: "Bob", email: "bob@example.com" });
    useChatStore.getState().addMessage(message({ _id: "c1", senderId: PEER_C, receiverId: ME }));
    let revision = useChatStore.getState().unreadRevision;

    // No live changes since the request started: server counts replace state,
    // except for the conversation that is currently open.
    useChatStore.getState().applyUnreadCounts({ [PEER_C]: 4, [PEER_B]: 9, d: 2 }, revision);
    expect(useChatStore.getState().unreadCounts).toEqual({ [PEER_C]: 4, d: 2 });

    // A live message arrives while a reconciliation request is in flight.
    revision = useChatStore.getState().unreadRevision;
    useChatStore.getState().addMessage(message({ _id: "c2", senderId: PEER_C, receiverId: ME }));
    expect(useChatStore.getState().unreadCounts[PEER_C]).toBe(5);
    const staleResult = { [PEER_C]: 4, d: 1 };
    useChatStore.getState().applyUnreadCounts(staleResult, revision);
    expect(useChatStore.getState().unreadCounts).toEqual({ [PEER_C]: 5, d: 2 });
  });

  it("resetSession clears all private state so nothing leaks to the next user", () => {
    const store = useChatStore.getState();
    store.setDraft(PEER_B, "secret draft");
    store.addPending(PEER_B, { clientMessageId: "cm", message: "secret draft" });
    store.selectConversation({ _id: PEER_B, fullname: "Bob", email: "bob@example.com" });
    useChatStore.getState().addMessage(message({ _id: "c1", senderId: PEER_C, receiverId: ME }));
    useChatStore.getState().setConnectionStatus("online");

    useChatStore.getState().resetSession();
    expect(useChatStore.getState()).toMatchObject({
      authUserId: null,
      selectedConversation: null,
      conversations: {},
      unreadCounts: {},
      drafts: {},
      pending: {},
      connectionStatus: "offline",
    });
  });
});
