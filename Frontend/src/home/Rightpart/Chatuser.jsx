import useChatStore from "../../statemanage/useConversation.js";
import { useSocketContext } from "../../context/socketContext.js";
import { getDisplayName, getInitials, formatLastSeen } from "../../utils/user.js";
import { CiMenuFries } from "react-icons/ci";
import { IoSearch } from "react-icons/io5";

function Chatuser({ onToggleSearch, searchOpen = false }) {
  const selectedConversation = useChatStore(
    (state) => state.selectedConversation
  );
  const selectConversation = useChatStore((state) => state.selectConversation);
  const typing = useChatStore((state) =>
    selectedConversation ? Boolean(state.typingByUser[selectedConversation._id]) : false
  );
  const lastSeenAt = useChatStore((state) =>
    selectedConversation ? state.lastSeenByUser[selectedConversation._id] || null : null
  );
  const { onlineUsers } = useSocketContext();

  if (!selectedConversation) return null;

  const isOnline = onlineUsers.includes(selectedConversation._id);
  const displayName = getDisplayName(selectedConversation);
  const statusText = isOnline
    ? typing
      ? "typing…"
      : "Online"
    : "Offline";

  return (
    <header className="flex items-center gap-2 border-b border-slate-800 bg-gray-800 px-3 py-3 sm:gap-3 sm:px-4">
      <button
        type="button"
        onClick={() => selectConversation(null)}
        aria-label="Back to conversations"
        className="shrink-0 rounded-lg p-2 text-2xl text-gray-200 hover:bg-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 md:hidden"
      >
        <CiMenuFries aria-hidden="true" />
      </button>
      <span className="relative inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-indigo-600 text-sm font-bold text-white sm:h-11 sm:w-11 sm:text-base">
        {getInitials(selectedConversation)}
        <span
          aria-hidden="true"
          className={`absolute bottom-0 right-0 h-3 w-3 rounded-full border-2 border-gray-800 ${
            isOnline ? "bg-green-500" : "bg-gray-500"
          }`}
        />
      </span>
      <div className="min-w-0 flex-1">
        <h1 className="truncate text-base font-semibold text-gray-100 sm:text-lg">
          {displayName}
        </h1>
        <p className="flex min-w-0 items-center gap-1.5 text-xs text-gray-300">
          <span
            aria-hidden="true"
            className={`inline-block h-2 w-2 shrink-0 rounded-full ${
              isOnline ? "bg-green-500" : "bg-gray-500"
            }`}
          />
          <span className="shrink-0">{statusText}</span>
          {!isOnline && lastSeenAt && (
            <span className="truncate text-gray-400">
              · {formatLastSeen(lastSeenAt)}
            </span>
          )}
          {selectedConversation.email && (
            <span className="hidden truncate text-gray-400 sm:inline">
              · {selectedConversation.email}
            </span>
          )}
        </p>
      </div>
      {onToggleSearch && (
        <button
          type="button"
          onClick={onToggleSearch}
          aria-label={searchOpen ? "Close message search" : "Search messages"}
          aria-pressed={searchOpen}
          className="ml-auto shrink-0 rounded-lg p-2 text-xl text-gray-300 hover:bg-slate-700 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
        >
          <IoSearch aria-hidden="true" />
        </button>
      )}
    </header>
  );
}

export default Chatuser;
