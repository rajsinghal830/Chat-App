import useChatStore from "../../statemanage/useConversation.js";
import { useSocketContext } from "../../context/socketContext.js";
import useConversationList from "../../context/useConversationList.js";
import { getDisplayName, getInitials, formatMessageTime } from "../../utils/user.js";

function previewText(meta) {
  const message = meta.lastMessage;
  if (!message) return "No messages yet";
  if (message.deletedForEveryone) return "This message was deleted";
  const prefix = message.senderId === meta.selfId ? "You: " : "";
  return `${prefix}${message.message}`;
}

function ConversationList() {
  const { loading, error, refresh } = useConversationList();
  const metaMap = useChatStore((state) => state.conversationMeta);
  const authUserId = useChatStore((state) => state.authUserId);
  const selected = useChatStore((state) => state.selectedConversation);
  const selectConversation = useChatStore((state) => state.selectConversation);
  const unreadCounts = useChatStore((state) => state.unreadCounts);
  const { onlineUsers } = useSocketContext();

  const conversations = Object.values(metaMap)
    .filter((meta) => meta.peer)
    .sort((a, b) => {
      const diff =
        (Date.parse(b.lastActivityAt || b.lastMessage?.createdAt || 0) || 0) -
        (Date.parse(a.lastActivityAt || a.lastMessage?.createdAt || 0) || 0);
      if (diff !== 0) return diff;
      return String(b.peerId).localeCompare(String(a.peerId));
    });

  return (
    <div className="px-2 pb-1">
      <h2 className="mx-2 mb-1 px-2 pt-2 text-xs font-semibold uppercase tracking-wide text-gray-500">
        Recent conversations
      </h2>
      {loading && conversations.length === 0 && (
        <div role="status" aria-live="polite" className="space-y-1 p-2">
          <span className="sr-only">Loading conversations…</span>
          {[0, 1].map((item) => (
            <div key={item} aria-hidden="true" className="flex items-center gap-3 rounded-lg p-2">
              <div className="h-9 w-9 animate-pulse rounded-full bg-slate-800" />
              <div className="flex-1 space-y-2">
                <div className="h-3 w-1/2 animate-pulse rounded bg-slate-800" />
                <div className="h-2.5 w-2/3 animate-pulse rounded bg-slate-800" />
              </div>
            </div>
          ))}
        </div>
      )}
      {error && !loading && (
        <div role="alert" className="mx-2 my-2 flex items-center justify-between gap-2 rounded-lg border border-red-900/60 bg-red-950/40 p-2 text-xs text-red-300">
          <span>{error}</span>
          <button
            type="button"
            onClick={refresh}
            className="rounded bg-slate-800 px-2 py-1 font-semibold text-white hover:bg-slate-700"
          >
            Retry
          </button>
        </div>
      )}
      {!loading && !error && conversations.length === 0 && (
        <p className="px-4 py-3 text-sm text-gray-400">
          No conversations yet. Pick someone below to start chatting.
        </p>
      )}
      {conversations.length > 0 && (
        <ul aria-label="Recent conversations" className="space-y-0.5">
          {conversations.map((meta) => {
            const peer = meta.peer;
            const peerId = String(meta.peerId);
            const unread = unreadCounts[peerId] ?? meta.unreadCount ?? 0;
            const isSelected = selected && String(selected._id) === peerId;
            const displayName = getDisplayName(peer);
            const isOnline = onlineUsers.includes(peerId);
            return (
              <li key={peerId}>
                <button
                  type="button"
                  onClick={() => selectConversation(peer)}
                  aria-current={isSelected ? "true" : undefined}
                  aria-label={`Open conversation with ${displayName}${unread ? `, ${unread} unread` : ""}`}
                  className={`flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left transition hover:bg-slate-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
                    isSelected ? "bg-slate-800" : ""
                  }`}
                >
                  <span className="relative inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-indigo-600 text-xs font-bold text-white">
                    {getInitials(peer)}
                    <span
                      aria-hidden="true"
                      className={`absolute bottom-0 right-0 h-2.5 w-2.5 rounded-full border-2 border-slate-950 ${
                        isOnline ? "bg-green-500" : "bg-gray-600"
                      }`}
                    />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center justify-between gap-2">
                      <span className="truncate text-sm font-semibold text-gray-100">{displayName}</span>
                      <span className="shrink-0 text-[10px] text-gray-500">
                        {formatMessageTime(meta.lastActivityAt)}
                      </span>
                    </span>
                    <span className="flex items-center justify-between gap-2">
                      <span className="truncate text-xs text-gray-400">
                        {previewText({ ...meta, selfId: authUserId })}
                      </span>
                      {unread > 0 && (
                        <span
                          aria-hidden="true"
                          className="inline-flex min-w-4 items-center justify-center rounded-full bg-blue-600 px-1 text-[10px] font-bold text-white"
                        >
                          {unread > 99 ? "99+" : unread}
                        </span>
                      )}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export default ConversationList;
