import { useCallback, useEffect, useRef, useState } from "react";
import api, { apiErrorMessage, isCanceled } from "../api/client";

const SEARCH_DEBOUNCE_MS = 300;

export function useDebouncedValue(value, delay = SEARCH_DEBOUNCE_MS) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}

// Searches message content across the current conversation (or all
// conversations when peerId is null) with cursor pagination and stale-response
// protection.
export default function useMessageSearch(query, peerId = null) {
  const trimmed = typeof query === "string" ? query.trim() : "";
  const debounced = useDebouncedValue(trimmed);
  const [messages, setMessages] = useState([]);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState(null);
  const [nextCursor, setNextCursor] = useState(null);
  const [hasMore, setHasMore] = useState(false);
  const requestRef = useRef(0);

  useEffect(() => {
    const requestId = ++requestRef.current;
    if (!debounced) {
      setMessages([]);
      setNextCursor(null);
      setHasMore(false);
      setLoading(false);
      setError(null);
      return undefined;
    }
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    api
      .get("/message/search", {
        params: {
          q: debounced,
          ...(peerId ? { peerId } : {}),
          limit: 30,
        },
        signal: controller.signal,
      })
      .then((response) => {
        if (requestId !== requestRef.current) return;
        const data = response.data || {};
        setMessages(data.messages || []);
        setNextCursor(data.nextCursor || null);
        setHasMore(Boolean(data.hasMore && data.nextCursor));
      })
      .catch((err) => {
        if (isCanceled(err) || requestId !== requestRef.current) return;
        setError(apiErrorMessage(err, "Message search failed."));
        setMessages([]);
        setNextCursor(null);
        setHasMore(false);
      })
      .finally(() => {
        if (requestId === requestRef.current) setLoading(false);
      });
    return () => controller.abort();
  }, [debounced, peerId]);

  const loadMore = useCallback(async () => {
    if (loading || loadingMore || !hasMore || !nextCursor || !debounced) return;
    const requestId = requestRef.current;
    setLoadingMore(true);
    try {
      const response = await api.get("/message/search", {
        params: {
          q: debounced,
          ...(peerId ? { peerId } : {}),
          cursor: nextCursor,
          limit: 30,
        },
      });
      if (requestId !== requestRef.current) return;
      const data = response.data || {};
      setMessages((previous) => {
        const byId = new Map(previous.map((message) => [String(message._id), message]));
        for (const message of data.messages || []) byId.set(String(message._id), message);
        return Array.from(byId.values()).sort((a, b) => {
          const diff = Date.parse(a.createdAt) - Date.parse(b.createdAt);
          if (diff !== 0) return diff;
          return String(a._id).localeCompare(String(b._id));
        });
      });
      setNextCursor(data.nextCursor || null);
      setHasMore(Boolean(data.hasMore && data.nextCursor));
    } catch (err) {
      if (requestId === requestRef.current) {
        setError(apiErrorMessage(err, "Could not load more search results."));
      }
    } finally {
      setLoadingMore(false);
    }
  }, [debounced, hasMore, loading, loadingMore, nextCursor, peerId]);

  return { query: debounced, messages, loading, loadingMore, error, hasMore, loadMore };
}
