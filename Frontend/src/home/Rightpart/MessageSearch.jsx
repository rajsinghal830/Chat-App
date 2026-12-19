import { useState } from "react";
import { IoClose, IoSearch } from "react-icons/io5";
import useMessageSearch from "../../context/useMessageSearch.js";
import { formatMessageTime } from "../../utils/user.js";

function MessageSearch({ peerId, peerName, onClose }) {
  const [query, setQuery] = useState("");
  const { messages, loading, loadingMore, error, hasMore, loadMore } =
    useMessageSearch(query, peerId);

  return (
    <div className="border-b border-slate-800 bg-slate-950/70 px-3 py-2" role="search">
      <div className="flex items-center gap-2">
        <label htmlFor="message-search-input" className="sr-only">
          Search messages
        </label>
        <div className="relative flex-1">
          <IoSearch
            aria-hidden="true"
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-gray-500"
          />
          <input
            id="message-search-input"
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={`Search messages with ${peerName}`}
            className="w-full rounded-lg border border-slate-700 bg-slate-900 py-1.5 pl-8 pr-3 text-sm text-gray-100 outline-none placeholder:text-gray-500 focus:border-blue-500"
          />
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close message search"
          className="rounded-lg p-2 text-gray-400 hover:bg-slate-800 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
        >
          <IoClose aria-hidden="true" />
        </button>
      </div>

      {query.trim() && (
        <div className="mt-2 max-h-48 overflow-y-auto rounded-lg border border-slate-800 bg-slate-900/80">
          {loading && (
            <p role="status" className="px-3 py-2 text-sm text-gray-400">
              Searching…
            </p>
          )}
          {error && (
            <p role="alert" className="px-3 py-2 text-sm text-red-300">
              {error}
            </p>
          )}
          {!loading && !error && messages.length === 0 && (
            <p className="px-3 py-2 text-sm text-gray-400">No matching messages.</p>
          )}
          <ul aria-label="Message search results">
            {messages.map((message) => (
              <li key={message._id} className="border-b border-slate-800/70 px-3 py-1.5 last:border-b-0">
                <p className="break-words text-sm text-gray-200">{message.message}</p>
                <p className="text-[11px] text-gray-500">
                  {formatMessageTime(message.createdAt)}
                </p>
              </li>
            ))}
          </ul>
          {hasMore && (
            <div className="flex justify-center p-2">
              <button
                type="button"
                onClick={loadMore}
                disabled={loadingMore}
                className="rounded bg-slate-800 px-3 py-1 text-xs font-semibold text-white hover:bg-slate-700 disabled:opacity-60"
              >
                {loadingMore ? "Loading…" : "Load more results"}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default MessageSearch;
