import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import toast from "react-hot-toast";
import api, { apiErrorMessage, setUnauthorizedHandler } from "../api/client";
import useChatStore from "../statemanage/useConversation";
import { AuthContext } from "./authContext";

function normalizeUser(value) {
  if (!value) return null;
  const candidate = value.user && value.user._id ? value.user : value;
  if (!candidate || !candidate._id) return null;
  return {
    _id: String(candidate._id),
    fullname: candidate.fullname,
    email: candidate.email,
  };
}

function removeLegacyLocalAuth() {
  try {
    window.localStorage.removeItem("ChatApp");
  } catch {
    // localStorage may be unavailable; nothing to clean up.
  }
  try {
    const hasLegacyJwt = document.cookie
      .split("; ")
      .some((part) => part.startsWith("jwt="));
    if (hasLegacyJwt) {
      document.cookie = "jwt=; Max-Age=0; path=/";
    }
  } catch {
    // Ignore cookie access errors.
  }
}

export const AuthProvider = ({ children }) => {
  // undefined = still restoring identity from /api/user/me, null = signed out
  const [authUser, setAuthUserState] = useState(undefined);
  const [loading, setLoading] = useState(true);
  const activeRef = useRef(false);

  const setAuthUser = useCallback((value) => {
    const user = normalizeUser(value);
    if (!user) {
      activeRef.current = false;
      setAuthUserState(null);
      useChatStore.getState().resetSession();
      return;
    }
    activeRef.current = true;
    const store = useChatStore.getState();
    if (store.authUserId !== user._id) {
      store.setSession(user._id);
    }
    setAuthUserState(user);
  }, []);

  const invalidateSession = useCallback((message) => {
    if (!activeRef.current) {
      // Still make sure no private data lingers even if state was already reset.
      useChatStore.getState().resetSession();
      return;
    }
    activeRef.current = false;
    setAuthUserState(null);
    useChatStore.getState().resetSession();
    if (message) toast.error(message);
  }, []);

  // Restore identity from the HttpOnly session cookie on first load.
  useEffect(() => {
    let active = true;
    removeLegacyLocalAuth();
    (async () => {
      try {
        const response = await api.get("/user/me", {
          suppressAuthHandler: true,
        });
        if (active) setAuthUser(response.data?.user);
      } catch (error) {
        if (!active) return;
        activeRef.current = false;
        setAuthUserState(null);
        useChatStore.getState().resetSession();
        if (error?.response?.status !== 401) {
          toast.error(
            apiErrorMessage(error, "Could not restore your session.")
          );
        }
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [setAuthUser]);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      invalidateSession("Your session has expired. Please log in again.");
    });
    return () => setUnauthorizedHandler(null);
  }, [invalidateSession]);

  const refreshUser = useCallback(async () => {
    try {
      const response = await api.get("/user/me", {
        suppressAuthHandler: true,
      });
      setAuthUser(response.data?.user);
      return true;
    } catch (error) {
      if (error?.response?.status === 401) {
        invalidateSession("Your session has expired. Please log in again.");
      }
      return false;
    }
  }, [invalidateSession, setAuthUser]);

  // Revokes the server-side session and always clears local private state.
  // Returns true when the server confirmed the logout.
  const logout = useCallback(async () => {
    let serverConfirmed = false;
    try {
      await api.post("/user/logout", null, { suppressAuthHandler: true });
      serverConfirmed = true;
    } catch (error) {
      if (error?.response?.status === 401) serverConfirmed = true;
    }
    activeRef.current = false;
    setAuthUserState(null);
    useChatStore.getState().resetSession();
    return serverConfirmed;
  }, []);

  const value = useMemo(
    () => ({
      authUser: authUser ?? null,
      loading,
      setAuthUser,
      refreshUser,
      invalidateSession,
      logout,
    }),
    [authUser, loading, setAuthUser, refreshUser, invalidateSession, logout]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};
