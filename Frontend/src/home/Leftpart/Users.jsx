import User from "./User";
import useGetAllUsers from "../../context/useGetAllUsers";

function Users({ search }) {
  const { allUsers, loading, loadingMore, error, hasMore, loadMore, retry } =
    useGetAllUsers(search);

  return (
    <div>
      <h2 className="mx-3 mb-2 rounded-md bg-slate-800 px-3 py-2 font-semibold text-white sm:mx-4 sm:px-4">
        Messages
      </h2>
      <div className="px-2 pb-2">
        {loading && allUsers.length === 0 && (
          <div role="status" aria-live="polite" className="space-y-2 p-2">
            <span className="sr-only">Loading users…</span>
            {[0, 1, 2, 3].map((item) => (
              <div
                key={item}
                aria-hidden="true"
                className="flex items-center gap-3 rounded-lg p-2"
              >
                <div className="h-11 w-11 shrink-0 animate-pulse rounded-full bg-slate-800" />
                <div className="flex-1 space-y-2">
                  <div className="h-3 w-1/2 animate-pulse rounded bg-slate-800" />
                  <div className="h-3 w-2/3 animate-pulse rounded bg-slate-800" />
                </div>
              </div>
            ))}
          </div>
        )}

        {error && !loading && (
          <div
            role="alert"
            className="mx-2 my-2 rounded-lg border border-red-900/60 bg-red-950/40 p-3 text-sm"
          >
            <p className="text-red-300">{error}</p>
            <button
              type="button"
              onClick={retry}
              className="mt-2 rounded-md bg-slate-800 px-3 py-1 text-sm font-semibold text-white hover:bg-slate-700"
            >
              Retry
            </button>
          </div>
        )}

        {!loading && !error && allUsers.length === 0 && (
          <p className="px-4 py-6 text-center text-sm text-gray-400">
            {search.trim()
              ? `No users match “${search.trim()}”.`
              : "No other users yet. Invite someone to sign up and start chatting."}
          </p>
        )}

        <ul aria-label="Users">
          {allUsers.map((user) => (
            <li key={user._id}>
              <User user={user} />
            </li>
          ))}
        </ul>

        {hasMore && !loading && (
          <div className="flex justify-center py-3">
            <button
              type="button"
              onClick={loadMore}
              disabled={loadingMore}
              className="rounded-md bg-slate-800 px-4 py-1.5 text-sm font-semibold text-white transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {loadingMore ? "Loading more…" : "Load more"}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

export default Users;
