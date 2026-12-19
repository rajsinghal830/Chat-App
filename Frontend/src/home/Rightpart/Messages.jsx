import { useCallback, useLayoutEffect, useRef, useState } from "react";
import Message, { DateSeparator, PendingMessage } from "./Message";
import { dateKey, dateLabel } from "../../utils/date.js";

import useGetMessage from "../../context/useGetMessage.js";
import useSendMessage from "../../context/useSendMessage.js";
import { useAuth } from "../../context/authContext.js";
import useChatStore from "../../statemanage/useConversation.js";
import { getDisplayName } from "../../utils/user.js";
import { IoChevronDown } from "react-icons/io5";

function Messages() {
  const selectedConversation = useChatStore(
    (state) => state.selectedConversation
  );
  const peerId = selectedConversation?._id || null;
  const { authUser } = useAuth();

  const {
    messages,
    loading,
    loadingOlder,
    hasMore,
    error,
    olderError,
    loaded,
    loadOlder,
    retry,
  } = useGetMessage(peerId);
  const pending = useChatStore((state) =>
    peerId ? state.pending[peerId] || null : null
  );
  const { retryFailed } = useSendMessage(peerId);
  const isPeerTyping = useChatStore((state) =>
    peerId ? Boolean(state.typingByUser[peerId]) : false
  );
  const [showScrollButton, setShowScrollButton] = useState(false);

  const containerRef = useRef(null);
  const anchorRef = useRef(null);
  const stickToBottomRef = useRef(true);
  const prevPeerRef = useRef(peerId);
  const prevLastIdRef = useRef(null);

  const handleScroll = useCallback(() => {
    const element = containerRef.current;
    if (!element) return;
    const distance =
      element.scrollHeight - element.scrollTop - element.clientHeight;
    stickToBottomRef.current = distance < 80;
    setShowScrollButton(distance > 200);
  }, []);

  const scrollToBottom = useCallback(() => {
    const element = containerRef.current;
    if (!element) return;
    stickToBottomRef.current = true;
    setShowScrollButton(false);
    if (typeof element.scrollTo === "function") {
      element.scrollTo({ top: element.scrollHeight, behavior: "smooth" });
    }
    element.scrollTop = element.scrollHeight;
  }, []);

  const handleLoadOlder = useCallback(async () => {
    if (loadingOlder || !hasMore) return;
    const element = containerRef.current;
    anchorRef.current = element
      ? { scrollHeight: element.scrollHeight, scrollTop: element.scrollTop }
      : null;
    const result = await loadOlder();
    if (result?.status !== "ok") anchorRef.current = null;
  }, [hasMore, loadOlder, loadingOlder]);

  useLayoutEffect(() => {
    const element = containerRef.current;
    if (!element) return;

    const peerChanged = prevPeerRef.current !== peerId;
    prevPeerRef.current = peerId;

    const lastMessage = messages.length > 0 ? messages[messages.length - 1] : null;
    const lastId = lastMessage?._id || null;
    const lastChanged = lastId !== prevLastIdRef.current;
    prevLastIdRef.current = lastId;

    if (peerChanged) {
      anchorRef.current = null;
      stickToBottomRef.current = true;
      element.scrollTop = element.scrollHeight;
      return;
    }

    // Restore the viewport after older messages are prepended.
    if (anchorRef.current) {
      const anchor = anchorRef.current;
      anchorRef.current = null;
      element.scrollTop =
        anchor.scrollTop + (element.scrollHeight - anchor.scrollHeight);
      return;
    }

    const isOwnLast =
      lastMessage &&
      authUser &&
      String(lastMessage.senderId) === String(authUser._id);

    if (
      pending ||
      (lastChanged && (stickToBottomRef.current || isOwnLast)) ||
      (lastChanged && stickToBottomRef.current)
    ) {
      stickToBottomRef.current = true;
      element.scrollTop = element.scrollHeight;
    }
  }, [messages, pending, peerId, authUser]);

  const displayName = getDisplayName(selectedConversation);
  let lastRenderedDateKey = null;

  const renderedMessages = messages.map((message) => {
    const key = dateKey(message.createdAt);
    const showSeparator = key !== "unknown" && key !== lastRenderedDateKey;
    if (showSeparator) lastRenderedDateKey = key;
    return (
      <div key={message._id}>
        {showSeparator && <DateSeparator label={dateLabel(message.createdAt)} />}
        <Message message={message} />
      </div>
    );
  });

  return (
    <div className="relative min-h-0 flex-1">
      <div
        className="h-full overflow-y-auto"
        ref={containerRef}
        onScroll={handleScroll}
      >
        <div
          role="log"
          aria-label={`Messages with ${displayName}`}
          aria-busy={loading ? "true" : "false"}
          className="flex min-h-full flex-col justify-end py-3"
        >
          {loading && !loaded ? (
            <div
              role="status"
              aria-live="polite"
              className="flex flex-col items-center gap-3 py-10 text-gray-400"
            >
              <span className="loading loading-spinner loading-md" aria-hidden="true" />
              <span>Loading messages…</span>
            </div>
          ) : error && !loaded ? (
            <div
              role="alert"
              className="mx-auto my-8 max-w-sm rounded-xl border border-red-900/60 bg-red-950/40 p-4 text-center text-sm"
            >
              <p className="text-red-300">{error}</p>
              <button
                type="button"
                onClick={retry}
                className="mt-3 rounded-md bg-slate-800 px-4 py-1.5 font-semibold text-white hover:bg-slate-700"
              >
                Retry
              </button>
            </div>
          ) : (
            <>
              {(hasMore || loadingOlder) && (
                <div className="flex justify-center py-2">
                  {loadingOlder ? (
                    <span role="status" className="text-sm text-gray-400">
                      Loading older messages…
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={handleLoadOlder}
                      className="rounded-full bg-slate-800 px-4 py-1.5 text-sm font-semibold text-gray-200 transition hover:bg-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
                    >
                      Load older messages
                    </button>
                  )}
                </div>
              )}

              {olderError && (
                <div
                  role="alert"
                  className="mx-auto mb-2 flex flex-wrap items-center justify-center gap-2 rounded-lg border border-red-900/60 bg-red-950/40 px-3 py-2 text-sm text-red-300"
                >
                  <span>{olderError}</span>
                  <button
                    type="button"
                    onClick={handleLoadOlder}
                    className="rounded-md bg-slate-800 px-3 py-1 font-semibold text-white hover:bg-slate-700"
                  >
                    Retry
                  </button>
                </div>
              )}

              {loaded && messages.length === 0 && !pending && !error && (
                <div className="flex flex-1 items-center justify-center px-6 py-12 text-center text-gray-400">
                  <p>Say hi to start the conversation with {displayName}.</p>
                </div>
              )}

              {renderedMessages}

              {isPeerTyping && (
                <div
                  role="status"
                  aria-live="polite"
                  className="px-4 py-1 text-sm italic text-gray-400"
                >
                  {displayName} is typing…
                </div>
              )}

              {pending && <PendingMessage pending={pending} onRetry={retryFailed} />}
            </>
          )}
        </div>
      </div>

      {showScrollButton && (
        <button
          type="button"
          onClick={scrollToBottom}
          aria-label="Scroll to latest messages"
          className="absolute bottom-4 right-4 flex h-10 w-10 items-center justify-center rounded-full border border-slate-700 bg-slate-800 text-gray-100 shadow-lg transition hover:bg-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
        >
          <IoChevronDown aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

export default Messages;
