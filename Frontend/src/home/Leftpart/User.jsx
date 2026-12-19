import useChatStore from "../../statemanage/useConversation.js";
import { useSocketContext } from "../../context/socketContext.js";
import { getDisplayName, getInitials } from "../../utils/user.js";

function User({ user }) {
  const selectedConversation = useChatStore(
    (state) => state.selectedConversation
  );
  const setSelectedConversation = useChatStore(
    (state) => state.selectConversation
  );
  const unread = useChatStore((state) => state.unreadCounts[user._id] || 0);
  const { onlineUsers } = useSocketContext();

  const isSelected = selectedConversation?._id === user._id;
  const isOnline = onlineUsers.includes(user._id);
  const displayName = getDisplayName(user);

  return (
    <button
      type="button"
      onClick={() => setSelectedConversation(user)}
      aria-current={isSelected ? "true" : undefined}
      className={`flex w-full items-center gap-3 rounded-lg px-3 py-3 text-left transition hover:bg-slate-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
        isSelected ? "bg-slate-700" : ""
      }`}
    >
      <span className="relative inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-indigo-600 text-sm font-bold text-white">
        {getInitials(user)}
        <span
          aria-label={isOnline ? "Online" : "Offline"}
          title={isOnline ? "Online" : "Offline"}
          className={`absolute bottom-0 right-0 h-3 w-3 rounded-full border-2 border-slate-900 ${
            isOnline ? "bg-green-500" : "bg-gray-600"
          }`}
        />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center justify-between gap-2">
          <span className="truncate font-bold text-gray-100">{displayName}</span>
          {unread > 0 && (
            <span
              aria-label={`${unread} unread ${
                unread === 1 ? "message" : "messages"
              } from ${displayName}`}
              className="inline-flex min-w-5 items-center justify-center rounded-full bg-blue-600 px-1.5 py-0.5 text-xs font-bold text-white"
            >
              {unread > 99 ? "99+" : unread}
            </span>
          )}
        </span>
        <span className="block truncate text-sm text-gray-400">
          {user.email}
        </span>
      </span>
    </button>
  );
}

export default User;
