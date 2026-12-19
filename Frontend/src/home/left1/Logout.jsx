import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { TbLogout2 } from "react-icons/tb";
import toast from "react-hot-toast";
import { useAuth } from "../../context/authContext";

function Logout() {
  const { logout } = useAuth();
  const navigate = useNavigate();
  const [loading, setLoading] = useState(false);

  const handleLogout = async () => {
    if (loading) return;
    setLoading(true);
    try {
      const serverConfirmed = await logout();
      if (serverConfirmed) {
        toast.success("Logged out successfully");
      } else {
        toast.error(
          "Logged out on this device, but the server could not be reached."
        );
      }
      navigate("/login", { replace: true });
    } finally {
      setLoading(false);
    }
  };

  return (
    <aside className="flex w-14 shrink-0 flex-col justify-end border-r border-slate-800 bg-slate-950 text-white">
      <div className="p-2">
        <button
          type="button"
          onClick={handleLogout}
          disabled={loading}
          aria-label="Log out"
          title="Log out"
          className="flex h-10 w-10 items-center justify-center rounded-lg text-2xl text-gray-300 transition hover:bg-slate-700 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
        >
          <TbLogout2 aria-hidden="true" />
        </button>
      </div>
    </aside>
  );
}

export default Logout;
