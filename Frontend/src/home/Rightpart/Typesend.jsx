import { useCallback, useId } from "react";
import { IoSend, IoClose } from "react-icons/io5";
import useChatStore from "../../statemanage/useConversation.js";
import useSendMessage, { MESSAGE_MAX_LENGTH } from "../../context/useSendMessage.js";
import useTyping from "../../context/useTyping.js";

function Typesend() {
  const inputId = useId();
  const selectedConversation = useChatStore(
    (state) => state.selectedConversation
  );
  const peerId = selectedConversation?._id || null;
  const draft = useChatStore((state) => (peerId ? state.drafts[peerId] || "" : ""));
  const setDraft = useChatStore((state) => state.setDraft);
  const replyTo = useChatStore((state) => (peerId ? state.replyTo[peerId] || null : null));
  const setReplyTo = useChatStore((state) => state.setReplyTo);
  const connectionStatus = useChatStore((state) => state.connectionStatus);
  const { startTyping, stopTyping } = useTyping(peerId);

  const { sendMessages, retryFailed, pending, isSending } =
    useSendMessage(peerId);

  const offline = connectionStatus === "offline";
  const connecting = connectionStatus === "connecting";
  const trimmed = draft.trim();
  const canSend =
    !offline && !isSending && trimmed.length > 0 && draft.length <= MESSAGE_MAX_LENGTH;

  const submit = useCallback(async () => {
    if (!canSend) return;
    stopTyping();
    await sendMessages(draft);
  }, [canSend, draft, sendMessages, stopTyping]);

  const handleSubmit = async (event) => {
    event.preventDefault();
    await submit();
  };

  const handleChange = (event) => {
    const value = event.target.value;
    setDraft(peerId, value);
    if (value.trim()) startTyping();
    else stopTyping();
  };

  const handleKeyDown = (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      if (event.nativeEvent?.isComposing) return;
      event.preventDefault();
      submit();
    }
  };

  return (
    <div className="border-t border-slate-800 bg-gray-800">
      {pending?.status === "failed" && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/30 bg-amber-950/40 px-4 py-2 text-sm text-amber-200"
        >
          <span>
            Message not sent{pending.error ? `: ${pending.error}` : "."} Your
            draft was kept.
          </span>
          <button
            type="button"
            onClick={retryFailed}
            disabled={offline}
            className="rounded-md bg-slate-800 px-3 py-1 font-semibold text-white hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-60"
          >
            Retry
          </button>
        </div>
      )}

      {(offline || connecting) && (
        <p
          role="status"
          className="border-b border-slate-700 bg-slate-900 px-4 py-1.5 text-xs text-gray-300"
        >
          {offline
            ? "You are offline. Your draft is kept; sending resumes when you reconnect."
            : "Connecting… sending is available once you are online."}
        </p>
      )}

      {replyTo && (
        <div className="px-3 pt-3">
          <div className="flex items-start justify-between gap-2 rounded-lg border-l-2 border-blue-500 bg-slate-900 px-3 py-2 text-xs text-gray-300">
            <div className="min-w-0">
              <span className="block font-semibold text-blue-300">Replying to message</span>
              <span className="block truncate">{replyTo.message}</span>
            </div>
            <button
              type="button"
              onClick={() => setReplyTo(peerId, null)}
              aria-label="Cancel reply"
              className="rounded p-1 text-gray-400 hover:bg-slate-800 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
            >
              <IoClose aria-hidden="true" />
            </button>
          </div>
        </div>
      )}
      <form onSubmit={handleSubmit} className="flex items-end gap-2 px-3 pb-3 pt-3">
        <label htmlFor={inputId} className="sr-only">
          Message
        </label>
        <textarea
          id={inputId}
          rows={1}
          maxLength={MESSAGE_MAX_LENGTH}
          value={draft}
          onChange={handleChange}
          onBlur={stopTyping}
          onKeyDown={handleKeyDown}
          placeholder={offline ? "You are offline" : "Type a message"}
          autoComplete="off"
          className="max-h-32 min-h-[44px] flex-1 resize-y rounded-xl border border-gray-700 bg-slate-900 px-3 py-2.5 text-gray-100 outline-none placeholder:text-gray-500 focus:border-blue-500 disabled:opacity-60"
        />
        <div className="flex flex-col items-end gap-1">
          <button
            type="submit"
            disabled={!canSend}
            aria-label={isSending ? "Sending message" : "Send message"}
            className="flex h-11 w-11 items-center justify-center rounded-xl bg-blue-600 text-white transition hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isSending ? (
              <span
                className="loading loading-spinner loading-sm"
                aria-hidden="true"
              />
            ) : (
              <IoSend className="text-xl" aria-hidden="true" />
            )}
          </button>
          {draft.length > 3500 && (
            <span
              className={`text-[11px] ${
                draft.length >= MESSAGE_MAX_LENGTH ? "text-red-400" : "text-gray-400"
              }`}
            >
              {draft.length}/{MESSAGE_MAX_LENGTH}
            </span>
          )}
        </div>
      </form>
    </div>
  );
}

export default Typesend;
