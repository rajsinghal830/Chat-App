import { useCallback, useEffect, useRef, useState } from "react";
import api, { apiErrorMessage, isCanceled } from "../api/client";

const USERS_PAGE_SIZE = 20;

export function useDebouncedValue(value, delayMs = 300) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

const INITIAL_STATE = {
  users: [],
  nextCursor: null,
  hasMore: false,
  loading: true,
  loadingMore: false,
  error: null,
};

function useGetAllUsers(search = "") {
  const debouncedSearch = useDebouncedValue(search, 300);
  const [state, setState] = useState(INITIAL_STATE);
  const stateRef = useRef(state);
  stateRef.current = state;
  const requestSeqRef = useRef(0);
  const abortRef = useRef(null);
  const loadingMoreRef = useRef(false);

  const loadFirstPage = useCallback(async (query, signal) => {
    const seq = requestSeqRef.current + 1;
    requestSeqRef.current = seq;
    loadingMoreRef.current = false;
    setState({
      ...INITIAL_STATE,
      loading: true,
    });
    try {
      const response = await api.get("/user/allusers", {
        params: {
          search: query.trim() || undefined,
          limit: USERS_PAGE_SIZE,
        },
        signal,
      });
      if (seq !== requestSeqRef.current) return;
      const data = response.data || {};
      setState({
        users: Array.isArray(data.users) ? data.users : [],
        nextCursor: data.nextCursor || null,
        hasMore: Boolean(data.hasMore),
        loading: false,
        loadingMore: false,
        error: null,
      });
    } catch (error) {
      if (isCanceled(error) || seq !== requestSeqRef.current) return;
      setState((previous) => ({
        ...previous,
        loading: false,
        loadingMore: false,
        error: apiErrorMessage(error, "Could not load users."),
      }));
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    abortRef.current?.abort();
    abortRef.current = controller;
    loadFirstPage(debouncedSearch, controller.signal);
    return () => controller.abort();
  }, [debouncedSearch, loadFirstPage]);

  const loadMore = useCallback(async () => {
    const current = stateRef.current;
    if (
      current.loading ||
      loadingMoreRef.current ||
      !current.hasMore ||
      !current.nextCursor
    ) {
      return;
    }
    const seq = requestSeqRef.current;
    loadingMoreRef.current = true;
    setState((previous) => ({
      ...previous,
      loadingMore: true,
      error: null,
    }));
    try {
      const response = await api.get("/user/allusers", {
        params: {
          search: debouncedSearch.trim() || undefined,
          cursor: current.nextCursor,
          limit: USERS_PAGE_SIZE,
        },
        signal: abortRef.current?.signal,
      });
      if (seq !== requestSeqRef.current) return;
      const data = response.data || {};
      const incoming = Array.isArray(data.users) ? data.users : [];
      setState((previous) => {
        const seen = new Set(previous.users.map((user) => user._id));
        const merged = [...previous.users];
        for (const user of incoming) {
          if (!seen.has(user._id)) {
            seen.add(user._id);
            merged.push(user);
          }
        }
        return {
          ...previous,
          users: merged,
          nextCursor: data.nextCursor || null,
          hasMore: Boolean(data.hasMore),
          loadingMore: false,
          error: null,
        };
      });
    } catch (error) {
      if (isCanceled(error) || seq !== requestSeqRef.current) return;
      setState((previous) => ({
        ...previous,
        loadingMore: false,
        error: apiErrorMessage(error, "Could not load more users."),
      }));
    } finally {
      // Only the request for the current query may release the guard; a newer
      // search or retry resets it synchronously when it starts.
      if (seq === requestSeqRef.current) loadingMoreRef.current = false;
    }
  }, [debouncedSearch]);

  const retry = useCallback(() => {
    const controller = new AbortController();
    abortRef.current?.abort();
    abortRef.current = controller;
    loadFirstPage(debouncedSearch, controller.signal);
  }, [debouncedSearch, loadFirstPage]);

  return {
    allUsers: state.users,
    loading: state.loading,
    loadingMore: state.loadingMore,
    error: state.error,
    hasMore: state.hasMore,
    loadMore,
    retry,
  };
}

export default useGetAllUsers;
