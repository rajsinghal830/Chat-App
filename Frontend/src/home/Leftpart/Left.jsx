import { useEffect, useState } from "react";
import Search from "./Search";
import Users from "./Users";
import ConversationList from "./ConversationList";
import useChatStore from "../../statemanage/useConversation";
import ProfileDialog from "../../components/ProfileDialog";
import { getInitialTheme, applyTheme } from "../../utils/theme";
import { IoSettingsOutline, IoMoonOutline, IoSunnyOutline } from "react-icons/io5";

function ConnectionBanner() {
  const status = useChatStore((state) => state.connectionStatus);
  if (status === "online") return null;
  return (
    <p
      role="status"
      aria-live="polite"
      className={`px-4 py-1.5 text-xs font-medium ${
        status === "connecting"
          ? "bg-amber-950/60 text-amber-200"
          : "bg-red-950/60 text-red-200"
      }`}
    >
      {status === "connecting"
        ? "Connecting to chat…"
        : "You are offline. Messages will load when you reconnect."}
    </p>
  );
}

function Left() {
  const [search, setSearch] = useState("");
  const [profileOpen, setProfileOpen] = useState(false);
  const [theme, setTheme] = useState(getInitialTheme);
  const selected = useChatStore((state) => state.selectedConversation);

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  const toggleTheme = () => {
    setTheme((current) => (current === "dark" ? "light" : "dark"));
    applyTheme(theme === "dark" ? "light" : "dark", { persist: true });
  };

  return (
    <section
      aria-label="Chats"
      className={`${
        selected ? "hidden md:flex" : "flex"
      } min-w-0 flex-1 flex-col border-r border-slate-800 bg-black text-gray-300 md:w-[340px] md:flex-none md:shrink-0 lg:w-[380px]`}
    >
      <div className="flex items-center justify-between gap-2 px-3 pb-1 pt-3 sm:px-5 sm:pt-4">
        <h1 className="truncate text-2xl font-bold text-gray-100 sm:text-3xl">Chats</h1>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={toggleTheme}
            aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
            title={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
            className="rounded-lg p-2 text-gray-400 transition hover:bg-slate-800 hover:text-gray-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
          >
            {theme === "dark" ? (
              <IoSunnyOutline aria-hidden="true" />
            ) : (
              <IoMoonOutline aria-hidden="true" />
            )}
          </button>
          <button
            type="button"
            onClick={() => setProfileOpen(true)}
            aria-label="Open profile settings"
            title="Profile settings"
            className="rounded-lg p-2 text-gray-400 transition hover:bg-slate-800 hover:text-gray-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
          >
            <IoSettingsOutline aria-hidden="true" />
          </button>
        </div>
      </div>
      <ConnectionBanner />
      <Search value={search} onChange={setSearch} />
      <div className="flex-1 overflow-y-auto">
        {!search.trim() && <ConversationList />}
        <Users search={search} />
      </div>
      <ProfileDialog open={profileOpen} onClose={() => setProfileOpen(false)} />
    </section>
  );
}

export default Left;
