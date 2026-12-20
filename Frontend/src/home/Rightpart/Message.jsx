import { useState } from "react";
import toast from "react-hot-toast";
import api, { apiErrorMessage } from "../../api/client.js";
import { useAuth } from "../../context/authContext.js";
import useChatStore from "../../statemanage/useConversation.js";
import { formatMessageTime } from "../../utils/user.js";

function deliveryLabel(message) {
  if (message.readAt) return "Read";
  if (message.deliveredAt) return "Delivered";
  return "Sent";
}

function Message({ message }) {
  const { authUser } = useAuth();
  const selected = useChatStore((state) => state.selectedConversation);
  const itsMe = authUser && String(message.senderId) === String(authUser._id);
  const deleted = Boolean(message.deletedForEveryone);
  const [editing, setEditing] = useState(false);
  const [editText, setEditText] = useState(message.message || "");
  const [busy, setBusy] = useState(false);

  const created = new Date(message.createdAt);
  const validDate = !Number.isNaN(created.getTime());
  const formattedTime = formatMessageTime(message.createdAt);

  const handleReply = () => {
    if (deleted) return;
    useChatStore.getState().setReplyTo(selected?._id, message);
  };

  const startEdit = () => {
    setEditText(message.message || "");
    setEditing(true);
  };

  const submitEdit = async () => {
    const nextText = editText.trim();
    if (!nextText || nextText === message.message) {
      setEditing(false);
      return;
    }
    setBusy(true);
    try {
      const response = await api.patch(`/message/${message._id}`, { message: nextText });
      useChatStore.getState().updateMessage(response.data);
      setEditing(false);
    } catch (error) {
      toast.error(apiErrorMessage(error, "Could not edit the message."));
    } finally {
      setBusy(false);
    }
  };

  const deleteForMe = async () => {
    setBusy(true);
    try {
      await api.delete(`/message/${message._id}`, { params: { scope: "me" } });
      const state = useChatStore.getState();
      state.applyMessageDeleted({
        messageId: message._id,
        scope: "me",
        peerId: selected?._id,
      });
    } catch (error) {
      toast.error(apiErrorMessage(error, "Could not delete the message."));
    } finally {
      setBusy(false);
    }
  };

  const deleteForEveryone = async () => {
    if (typeof window !== "undefined" && typeof window.confirm === "function") {
      const confirmed = window.confirm("Delete this message for everyone?");
      if (!confirmed) return;
    }
    setBusy(true);
    try {
      await api.delete(`/message/${message._id}`, { params: { scope: "everyone" } });
      const state = useChatStore.getState();
      state.applyMessageDeleted({
        messageId: message._id,
        scope: "everyone",
        peerId: selected?._id,
      });
    } catch (error) {
      toast.error(apiErrorMessage(error, "Could not delete the message."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={`group flex px-2 py-1 ${itsMe ? "justify-end" : "justify-start"}`}>
      <div className={`flex max-w-[90%] flex-col ${itsMe ? "items-end" : "items-start"} sm:max-w-[75%]`}>
        <div
          className={`w-full rounded-2xl px-4 py-2 shadow-sm ${
            itsMe
              ? "rounded-br-sm bg-blue-600 text-white"
              : "rounded-bl-sm bg-slate-800 text-gray-100"
          }`}
        >
          {message.replyTo && (
            <div
              className={`mb-1.5 rounded-lg border-l-2 px-2 py-1 text-xs ${
                itsMe
                  ? "border-blue-200/70 bg-blue-700/50 text-blue-50"
                  : "border-slate-400/70 bg-slate-900/60 text-gray-300"
              }`}
            >
              <span className="block truncate font-semibold">Reply</span>
              <span className="line-clamp-2 break-words">{message.replyTo.message}</span>
            </div>
          )}

          {editing ? (
            <div className="space-y-2">
              <textarea
                aria-label="Edit message"
                value={editText}
                onChange={(event) => setEditText(event.target.value)}
                maxLength={4000}
                rows={2}
                className="w-full resize-y rounded-lg border border-blue-300/50 bg-slate-900 p-2 text-sm text-white outline-none focus:border-white"
              />
              <div className="flex justify-end gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => setEditing(false)}
                  disabled={busy}
                  className="rounded px-2 py-1 hover:bg-white/10"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={submitEdit}
                  disabled={busy || !editText.trim()}
                  className="rounded bg-white px-2 py-1 font-semibold text-blue-700 disabled:opacity-50"
                >
                  Save
                </button>
              </div>
            </div>
          ) : (
            <p
              className={`whitespace-pre-wrap break-words ${
                deleted ? (itsMe ? "italic text-blue-100" : "italic text-gray-300") : ""
              }`}
            >
              {deleted || !message.message ? "This message was deleted" : message.message}
            </p>
          )}

          <div
            className={`mt-1 flex items-center justify-end gap-1.5 text-[11px] ${
              itsMe ? "text-blue-100" : "text-gray-400"
            }`}
          >
            <time
              dateTime={validDate ? created.toISOString() : undefined}
              title={validDate ? created.toLocaleString() : undefined}
            >
              {formattedTime}
            </time>
            {message.editedAt && !deleted && <span>· edited</span>}
            {itsMe && (
              <span
                aria-label={`Message status: ${deliveryLabel(message)}`}
                className={message.readAt ? "text-green-200" : undefined}
              >
                {deliveryLabel(message)}
              </span>
            )}
          </div>
        </div>

        {!editing && (
          <div
            className={`mt-0.5 flex flex-wrap items-center gap-1 text-[11px] opacity-100 transition sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100 ${
              itsMe ? "justify-end" : "justify-start"
            }`}
          >
            {!deleted && (
              <button
                type="button"
                onClick={handleReply}
                aria-label="Reply to message"
                className="rounded px-1.5 py-0.5 text-gray-400 hover:bg-slate-800 hover:text-gray-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
              >
                Reply
              </button>
            )}
            {itsMe && !deleted && (
              <button
                type="button"
                onClick={startEdit}
                disabled={busy}
                aria-label="Edit message"
                className="rounded px-1.5 py-0.5 text-gray-400 hover:bg-slate-800 hover:text-gray-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
              >
                Edit
              </button>
            )}
            <button
              type="button"
              onClick={deleteForMe}
              disabled={busy}
              aria-label="Delete message for me"
              className="rounded px-1.5 py-0.5 text-gray-400 hover:bg-slate-800 hover:text-gray-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
            >
              Delete for me
            </button>
            {itsMe && !deleted && (
              <button
                type="button"
                onClick={deleteForEveryone}
                disabled={busy}
                aria-label="Delete message for everyone"
                className="rounded px-1.5 py-0.5 text-red-400 hover:bg-slate-800 hover:text-red-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
              >
                Delete for everyone
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export function DateSeparator({ label }) {
  return (
    <div className="my-3 flex items-center gap-3 px-4" role="separator" aria-label={label}>
      <span className="h-px flex-1 bg-slate-800" />
      <span className="rounded-full bg-slate-900 px-3 py-1 text-[11px] font-medium text-gray-400">
        {label}
      </span>
      <span className="h-px flex-1 bg-slate-800" />
    </div>
  );
}

export function PendingMessage({ pending, onRetry }) {
  const failed = pending.status === "failed";
  return (
    <div className="flex justify-end px-2 py-1">
      <div
        className={`max-w-[85%] rounded-2xl rounded-br-sm px-4 py-2 text-white sm:max-w-[70%] ${
          failed
            ? "border border-amber-400/70 bg-blue-900/70"
            : "bg-blue-600/70"
        }`}
      >
        <p className="whitespace-pre-wrap break-words">{pending.message}</p>
        <div className="mt-1 flex items-center justify-end gap-2 text-[11px] text-blue-100">
          {failed ? (
            <>
              <span role="status">Not sent</span>
              <button
                type="button"
                onClick={onRetry}
                className="rounded px-1 font-semibold underline hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
                aria-label={`Retry sending message: ${pending.message}`}
              >
                Retry
              </button>
            </>
          ) : (
            <span role="status">Sending…</span>
          )}
        </div>
      </div>
    </div>
  );
}

export default Message;
