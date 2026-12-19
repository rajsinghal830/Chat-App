import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import api from "../api/client";
import useChatStore from "../statemanage/useConversation";
import useSendMessage, { MESSAGE_MAX_LENGTH } from "./useSendMessage";

vi.mock("react-hot-toast", () => ({
  default: {
    error: vi.fn(),
    success: vi.fn(),
    loading: vi.fn(),
    dismiss: vi.fn(),
  },
}));

const ME = "user-me";
const PEER = "peer-b";

function savedMessage(overrides = {}) {
  return {
    _id: "m1",
    senderId: ME,
    receiverId: PEER,
    message: "hello there",
    clientMessageId: "ignored",
    createdAt: "2026-01-01T10:00:00.000Z",
    readAt: null,
    ...overrides,
  };
}

function networkError(message = "Network Error") {
  return Object.assign(new Error(message), { code: "ERR_NETWORK" });
}

function conversation() {
  return useChatStore.getState().conversations[PEER];
}

describe("useSendMessage", () => {
  beforeEach(() => {
    useChatStore.getState().setSession(ME);
    useChatStore.getState().setConnectionStatus("online");
    useChatStore.getState().setDraft(PEER, "  hello there  ");
  });

  it("keeps the draft and marks the message failed on error, then retries with the same clientMessageId", async () => {
    const post = vi.spyOn(api, "post").mockRejectedValueOnce(networkError());
    const { result } = renderHook(() => useSendMessage(PEER));

    let firstResult;
    await act(async () => {
      firstResult = await result.current.sendMessages("  hello there  ");
    });
    expect(firstResult.ok).toBe(false);
    expect(post).toHaveBeenCalledTimes(1);
    const firstBody = post.mock.calls[0][1];
    expect(post.mock.calls[0][0]).toBe("/message/send/peer-b");
    expect(firstBody).toEqual({
      message: "hello there",
      clientMessageId: expect.stringMatching(/^[A-Za-z0-9_-]{8,100}$/),
    });

    // Draft and failed pending bubble are both preserved.
    expect(useChatStore.getState().drafts[PEER]).toBe("  hello there  ");
    expect(result.current.pending).toMatchObject({
      message: "hello there",
      status: "failed",
      clientMessageId: firstBody.clientMessageId,
    });
    expect(result.current.isSending).toBe(false);
    expect(conversation()?.messages ?? []).toEqual([]);

    // Retry: same text, same idempotency key, server accepts and returns the message.
    const saved = savedMessage({ clientMessageId: firstBody.clientMessageId });
    post.mockResolvedValueOnce({ data: saved });

    let retryResult;
    await act(async () => {
      retryResult = await result.current.retryFailed();
    });
    expect(retryResult).toEqual({ ok: true, message: saved });
    expect(post).toHaveBeenCalledTimes(2);
    expect(post.mock.calls[1]).toEqual([
      "/message/send/peer-b",
      { message: "hello there", clientMessageId: firstBody.clientMessageId },
    ]);

    expect(conversation().messages).toEqual([saved]);
    expect(useChatStore.getState().pending[PEER]).toBeUndefined();
    expect(useChatStore.getState().drafts[PEER]).toBeUndefined();
    expect(result.current.pending).toBeNull();

    // A late Socket.IO copy of the same message creates no duplicate.
    act(() => {
      useChatStore.getState().addMessage(saved);
    });
    expect(conversation().messages).toHaveLength(1);
  });

  it("reuses the pending clientMessageId when the same text is submitted again, but not for new text", async () => {
    const post = vi.spyOn(api, "post").mockRejectedValueOnce(networkError());
    const { result } = renderHook(() => useSendMessage(PEER));

    await act(async () => {
      await result.current.sendMessages("hello there");
    });
    const firstId = post.mock.calls[0][1].clientMessageId;
    expect(useChatStore.getState().pending[PEER].status).toBe("failed");

    // User presses send again without changing the draft.
    post.mockResolvedValueOnce({
      data: savedMessage({ clientMessageId: firstId }),
    });
    await act(async () => {
      await result.current.sendMessages("hello there");
    });
    expect(post.mock.calls[1][1].clientMessageId).toBe(firstId);
    expect(conversation().messages).toHaveLength(1);
    expect(useChatStore.getState().drafts[PEER]).toBeUndefined();

    // A different message gets a fresh key, and the latest result wins on dedupe.
    useChatStore.getState().setDraft(PEER, "a second message");
    post.mockResolvedValueOnce({
      data: savedMessage({
        _id: "m2",
        message: "a second message",
        clientMessageId: "unused",
        createdAt: "2026-01-01T10:00:05.000Z",
      }),
    });
    await act(async () => {
      await result.current.sendMessages("a second message");
    });
    const secondId = post.mock.calls[2][1].clientMessageId;
    expect(secondId).not.toBe(firstId);
    expect(conversation().messages.map((item) => item._id)).toEqual(["m1", "m2"]);
    expect(useChatStore.getState().drafts[PEER]).toBeUndefined();
  });

  it("does not clear a draft that changed while the send was in flight and reports server errors", async () => {
    useChatStore.getState().setDraft(PEER, "hello there");
    let rejectRequest;
    const post = vi.spyOn(api, "post").mockImplementation(
      () => new Promise((_, reject) => { rejectRequest = reject; })
    );
    const { result } = renderHook(() => useSendMessage(PEER));

    let pendingPromise;
    let outcome;
    act(() => {
      pendingPromise = result.current.sendMessages("hello there").then((value) => {
        outcome = value;
      });
    });
    expect(result.current.isSending).toBe(true);
    // A second submit while sending is ignored.
    let second;
    await act(async () => {
      second = await result.current.sendMessages("hello there");
    });
    expect(second).toEqual({ ok: false });
    expect(post).toHaveBeenCalledTimes(1);

    await act(async () => {
      useChatStore.getState().setDraft(PEER, "hello there, edited");
      rejectRequest({
        response: {
          status: 404,
          data: { error: "Recipient not found", code: "RECIPIENT_NOT_FOUND" },
        },
      });
      await pendingPromise;
    });
    expect(outcome).toEqual({ ok: false, error: "Recipient not found" });
    expect(useChatStore.getState().drafts[PEER]).toBe("hello there, edited");
    expect(result.current.pending).toMatchObject({
      status: "failed",
      error: "Recipient not found",
    });
  });

  it("refuses to send while offline or when the message is invalid, keeping the draft", async () => {
    const post = vi.spyOn(api, "post");
    const { result } = renderHook(() => useSendMessage(PEER));

    useChatStore.getState().setConnectionStatus("offline");
    await act(async () => {
      expect(await result.current.sendMessages("hello there")).toEqual({ ok: false });
    });
    expect(post).not.toHaveBeenCalled();
    expect(useChatStore.getState().pending[PEER]).toBeUndefined();
    expect(useChatStore.getState().drafts[PEER]).toBe("  hello there  ");

    useChatStore.getState().setConnectionStatus("online");
    await act(async () => {
      expect(await result.current.sendMessages("   ")).toEqual({ ok: false });
      expect(
        await result.current.sendMessages("x".repeat(MESSAGE_MAX_LENGTH + 1))
      ).toEqual({ ok: false });
    });
    expect(post).not.toHaveBeenCalled();
    expect(useChatStore.getState().pending[PEER]).toBeUndefined();
  });
});
