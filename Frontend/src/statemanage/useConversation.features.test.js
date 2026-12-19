import { beforeEach, describe, expect, it } from "vitest";
import useChatStore, { resetChatStoreForTests } from "./useConversation";

const ME = "user-me";
const PEER_B = "peer-b";
const PEER_C = "peer-c";
const BOB = { _id: PEER_B, fullname: "Bob", email: "bob@example.com" };
const CARA = { _id: PEER_C, fullname: "Cara", email: "cara@example.com" };

function msg(overrides = {}) {
  return {
    _id: "m1",
    senderId: PEER_B,
    receiverId: ME,
    message: "hello",
    clientMessageId: null,
    createdAt: "2026-01-01T10:00:00.000Z",
    deliveredAt: null,
    readAt: null,
    editedAt: null,
    deletedForEveryone: false,
    replyTo: null,
    ...overrides,
  };
}

function conversation(peerId) {
  return useChatStore.getState().conversations[peerId];
}

describe("chat feature store actions", () => {
  beforeEach(() => {
    resetChatStoreForTests();
    useChatStore.getState().setSession(ME);
  });

  it("updates edited messages in place and refreshes the conversation preview", () => {
    const store = useChatStore.getState();
    store.selectConversation(BOB);
    store.addMessage(msg({ _id: "m1", senderId: ME, receiverId: PEER_B, message: "draft" }));
    store.updateMessage(
      msg({
        _id: "m1",
        senderId: ME,
        receiverId: PEER_B,
        message: "final",
        editedAt: "2026-01-01T10:01:00.000Z",
      })
    );

    expect(conversation(PEER_B).messages).toHaveLength(1);
    expect(conversation(PEER_B).messages[0].message).toBe("final");
    expect(conversation(PEER_B).messages[0].editedAt).toBe("2026-01-01T10:01:00.000Z");
    expect(useChatStore.getState().conversationMeta[PEER_B].lastMessage.message).toBe("final");
  });

  it("deletes for me only in the given conversation and tombstones delete-for-everyone", () => {
    const store = useChatStore.getState();
    store.selectConversation(BOB);
    store.addMessage(msg({ _id: "m1", senderId: ME, receiverId: PEER_B, message: "mine" }));
    store.addMessage(msg({ _id: "m2", senderId: ME, receiverId: PEER_B, message: "gone soon" }));

    store.applyMessageDeleted({ messageId: "m2", scope: "me", peerId: PEER_B });
    expect(conversation(PEER_B).messages.map((item) => item._id)).toEqual(["m1"]);

    store.applyMessageDeleted({ messageId: "m1", scope: "everyone" });
    expect(conversation(PEER_B).messages[0]).toMatchObject({
      _id: "m1",
      message: "",
      deletedForEveryone: true,
      editedAt: null,
    });

    // Unknown messages and missing peer ids are harmless no-ops.
    const before = useChatStore.getState();
    store.applyMessageDeleted({ messageId: "missing", scope: "everyone" });
    store.applyMessageDeleted({ messageId: "m1", scope: "me" });
    expect(useChatStore.getState().conversations).toBe(before.conversations);
  });

  it("applies delivery and read receipts only to own messages in that conversation", () => {
    const store = useChatStore.getState();
    store.selectConversation(BOB);
    store.addMessage(msg({ _id: "own", senderId: ME, receiverId: PEER_B, message: "mine" }));
    store.addMessage(msg({ _id: "peer", senderId: PEER_B, receiverId: ME, message: "theirs" }));

    store.markMessagesDelivered(PEER_B, "2026-01-01T10:02:00.000Z");
    let messages = conversation(PEER_B).messages;
    expect(messages.find((item) => item._id === "own").deliveredAt).toBe("2026-01-01T10:02:00.000Z");
    expect(messages.find((item) => item._id === "own").readAt).toBeNull();
    expect(messages.find((item) => item._id === "peer").deliveredAt).toBeNull();

    store.markMessagesRead(PEER_B, "2026-01-01T10:03:00.000Z");
    messages = conversation(PEER_B).messages;
    const own = messages.find((item) => item._id === "own");
    expect(own.readAt).toBe("2026-01-01T10:03:00.000Z");
    expect(own.deliveredAt).toBe("2026-01-01T10:02:00.000Z");
    expect(messages.find((item) => item._id === "peer").readAt).toBeNull();

    // Receipts for a conversation that is not loaded do not create state.
    store.markMessagesRead(PEER_C, "2026-01-01T10:03:00.000Z");
    expect(conversation(PEER_C)).toBeUndefined();
  });

  it("keeps reply snapshots per peer, trims to 240 chars, and clears the reply when the reply is sent", () => {
    const store = useChatStore.getState();
    store.selectConversation(BOB);
    store.setReplyTo(PEER_B, {
      _id: "original",
      senderId: PEER_B,
      message: "x".repeat(400),
    });
    expect(useChatStore.getState().replyTo[PEER_B]).toEqual({
      _id: "original",
      senderId: PEER_B,
      message: "x".repeat(240),
    });

    store.addPending(PEER_B, { clientMessageId: "cm-1", message: "my reply" });
    store.addMessage(
      msg({
        _id: "reply-1",
        senderId: ME,
        receiverId: PEER_B,
        message: "my reply",
        clientMessageId: "cm-1",
        replyTo: { _id: "original", senderId: PEER_B, message: "x".repeat(240) },
      })
    );
    expect(useChatStore.getState().replyTo[PEER_B]).toBeUndefined();

    store.setReplyTo(PEER_B, { _id: "another", senderId: PEER_B, message: "hi" });
    store.setReplyTo(PEER_B, null);
    expect(useChatStore.getState().replyTo[PEER_B]).toBeUndefined();
  });

  it("tracks typing and last-seen state per user and clears it on session reset", () => {
    const store = useChatStore.getState();
    store.setTyping(PEER_B, true);
    expect(useChatStore.getState().typingByUser).toEqual({ [PEER_B]: true });
    store.setTyping(PEER_B, false);
    expect(useChatStore.getState().typingByUser).toEqual({});

    store.setLastSeen(PEER_C, "2026-01-01T09:00:00.000Z");
    expect(useChatStore.getState().lastSeenByUser[PEER_C]).toBe("2026-01-01T09:00:00.000Z");
    store.setLastSeen(PEER_C, null);
    expect(useChatStore.getState().lastSeenByUser[PEER_C]).toBeNull();

    store.setReplyTo(PEER_B, { _id: "m", senderId: PEER_B, message: "hi" });
    store.setTyping(PEER_B, true);
    store.resetSession();
    expect(useChatStore.getState()).toMatchObject({
      typingByUser: {},
      lastSeenByUser: {},
      replyTo: {},
      conversationMeta: {},
    });
  });

  it("merges server conversation summaries with unread counts and never regresses newer live summaries", () => {
    const store = useChatStore.getState();
    store.setConversationMeta([
      {
        _id: "c1",
        peerId: PEER_B,
        peer: BOB,
        lastMessage: msg({ _id: "m1", senderId: PEER_B, receiverId: ME, message: "old" }),
        lastActivityAt: "2026-01-01T10:00:00.000Z",
        unreadCount: 2,
      },
    ]);
    expect(useChatStore.getState().conversationMeta[PEER_B]).toMatchObject({
      peerId: PEER_B,
      peer: BOB,
      unreadCount: 2,
    });
    expect(useChatStore.getState().unreadCounts).toEqual({});

    // A live incoming message arrives before the next list refresh.
    store.addMessage(
      msg({
        _id: "m2",
        senderId: PEER_B,
        receiverId: ME,
        message: "newest",
        createdAt: "2026-01-01T10:05:00.000Z",
      })
    );
    expect(useChatStore.getState().conversationMeta[PEER_B].lastMessage.message).toBe("newest");
    expect(useChatStore.getState().conversationMeta[PEER_B].unreadCount).toBe(1);

    // A stale refresh with an older summary keeps the live message/preview.
    store.setConversationMeta([
      {
        _id: "c1",
        peerId: PEER_B,
        peer: BOB,
        lastMessage: msg({ _id: "m1", senderId: PEER_B, receiverId: ME, message: "old" }),
        lastActivityAt: "2026-01-01T10:00:00.000Z",
        unreadCount: 0,
      },
    ]);
    const meta = useChatStore.getState().conversationMeta[PEER_B];
    expect(meta.lastMessage.message).toBe("newest");
    expect(meta.unreadCount).toBe(1);

    // Newer summary replaces the preview and server unread count for unopened chats.
    store.setConversationMeta([
      {
        _id: "c2",
        peerId: PEER_C,
        peer: CARA,
        lastMessage: msg({
          _id: "c-msg",
          senderId: PEER_C,
          receiverId: ME,
          message: "from Cara",
          createdAt: "2026-01-01T11:00:00.000Z",
        }),
        lastActivityAt: "2026-01-01T11:00:00.000Z",
        unreadCount: 3,
      },
    ]);
    expect(useChatStore.getState().conversationMeta[PEER_C]).toMatchObject({
      peer: CARA,
      unreadCount: 3,
    });
  });
});
