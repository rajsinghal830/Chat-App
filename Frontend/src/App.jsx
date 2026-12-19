import { useEffect } from "react";
import Left from "./home/Leftpart/Left";
import Right from "./home/Rightpart/Right";
import Signup from "./components/Signup";
import Login from "./components/Login";
import Loading from "./components/Loading";
import { useAuth } from "./context/authContext";
import useRealtimeEvents from "./context/useGetSocketMessage";
import { Toaster } from "react-hot-toast";
import Logout from "./home/left1/Logout";
import { Navigate, Route, Routes } from "react-router-dom";
import { getInitialTheme, applyTheme } from "./utils/theme";

function Home() {
  return (
    <div className="flex h-[100dvh] w-full overflow-hidden bg-slate-950 text-gray-100">
      <Logout />
      <Left />
      <Right />
    </div>
  );
}

function App() {
  const { authUser, loading } = useAuth();

  useEffect(() => {
    applyTheme(getInitialTheme());
  }, []);

  // Subscribed once per authenticated socket, independent of the active chat.
  useRealtimeEvents();

  if (loading) return <Loading />;

  return (
    <>
      <Routes>
        <Route
          path="/"
          element={
            authUser ? (
              <Home />
            ) : (
              <Navigate to="/login" replace />
            )
          }
        />
        <Route
          path="/login"
          element={authUser ? <Navigate to="/" replace /> : <Login />}
        />
        <Route
          path="/signup"
          element={authUser ? <Navigate to="/" replace /> : <Signup />}
        />
        <Route
          path="*"
          element={<Navigate to={authUser ? "/" : "/login"} replace />}
        />
      </Routes>
      <Toaster position="top-right" />
    </>
  );
}

export default App;
