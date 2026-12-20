import { useEffect, useState } from "react";
import toast from "react-hot-toast";
import api, { apiErrorMessage } from "../api/client.js";
import { useAuth } from "../context/authContext.js";
import { IoClose } from "react-icons/io5";

function ProfileDialog({ open, onClose }) {
  const { authUser, refreshUser } = useAuth();
  const [fullname, setFullname] = useState("");
  const [email, setEmail] = useState("");
  const [showLastSeen, setShowLastSeen] = useState(true);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [changing, setChanging] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!open) return undefined;
    let active = true;
    setLoading(true);
    setError(null);
    api
      .get("/user/profile")
      .then((response) => {
        if (!active) return;
        const profile = response.data?.user;
        if (profile) {
          setFullname(profile.fullname || "");
          setEmail(profile.email || "");
          setShowLastSeen(profile.showLastSeen !== false);
        }
      })
      .catch((err) => {
        if (active) setError(apiErrorMessage(err, "Could not load your profile."));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const handleKeyDown = (event) => {
      if (event.key === "Escape") onClose?.();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const saveProfile = async (event) => {
    event.preventDefault();
    const trimmed = fullname.trim();
    if (!trimmed) {
      toast.error("Full name is required.");
      return;
    }
    setSaving(true);
    try {
      await api.patch("/user/profile", { fullname: trimmed, showLastSeen });
      await refreshUser();
      toast.success("Profile updated.");
    } catch (err) {
      toast.error(apiErrorMessage(err, "Could not update your profile."));
    } finally {
      setSaving(false);
    }
  };

  const changePassword = async (event) => {
    event.preventDefault();
    if (newPassword.length < 8) {
      toast.error("New password must be at least 8 characters.");
      return;
    }
    if (newPassword !== confirmPassword) {
      toast.error("New passwords do not match.");
      return;
    }
    setChanging(true);
    try {
      const response = await api.post("/user/change-password", {
        currentPassword,
        newPassword,
        confirmPassword,
      });
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      toast.success(
        response.data?.revokedSessions
          ? "Password changed. Other sessions were signed out."
          : "Password changed."
      );
    } catch (err) {
      toast.error(apiErrorMessage(err, "Could not change your password."));
    } finally {
      setChanging(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="profile-dialog-title"
    >
      <div className="max-h-[90dvh] w-full max-w-md overflow-y-auto rounded-2xl border border-slate-700 bg-slate-900 p-5 text-gray-100 shadow-2xl">
        <div className="mb-4 flex items-center justify-between">
          <h2 id="profile-dialog-title" className="text-lg font-semibold">
            Profile settings
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close profile settings"
            className="rounded-lg p-1.5 text-gray-400 hover:bg-slate-800 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
          >
            <IoClose aria-hidden="true" />
          </button>
        </div>

        {loading ? (
          <p role="status" className="py-6 text-center text-sm text-gray-400">
            Loading profile…
          </p>
        ) : (
          <>
            {error && (
              <p role="alert" className="mb-3 rounded-lg bg-red-950/50 p-2 text-sm text-red-300">
                {error}
              </p>
            )}
            <form onSubmit={saveProfile} className="space-y-3">
              <div>
                <label htmlFor="profile-fullname" className="mb-1 block text-sm font-medium text-gray-300">
                  Full name
                </label>
                <input
                  id="profile-fullname"
                  value={fullname}
                  onChange={(event) => setFullname(event.target.value)}
                  maxLength={80}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-gray-100 outline-none focus:border-blue-500"
                />
              </div>
              <div>
                <label htmlFor="profile-email" className="mb-1 block text-sm font-medium text-gray-300">
                  Email
                </label>
                <input
                  id="profile-email"
                  value={email || authUser?.email || ""}
                  readOnly
                  className="w-full cursor-not-allowed rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2 text-sm text-gray-400 outline-none"
                />
              </div>
              <label className="flex items-center gap-2 text-sm text-gray-300">
                <input
                  type="checkbox"
                  checked={showLastSeen}
                  onChange={(event) => setShowLastSeen(event.target.checked)}
                  className="checkbox checkbox-sm"
                />
                Show when I was last seen
              </label>
              <button
                type="submit"
                disabled={saving}
                className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-500 disabled:opacity-60 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
              >
                {saving ? "Saving…" : "Save profile"}
              </button>
            </form>

            <hr className="my-5 border-slate-800" />

            <form onSubmit={changePassword} className="space-y-3">
              <h3 className="text-sm font-semibold text-gray-200">Change password</h3>
              <div>
                <label htmlFor="profile-current-password" className="mb-1 block text-xs text-gray-400">
                  Current password
                </label>
                <input
                  id="profile-current-password"
                  type="password"
                  value={currentPassword}
                  onChange={(event) => setCurrentPassword(event.target.value)}
                  autoComplete="current-password"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-gray-100 outline-none focus:border-blue-500"
                />
              </div>
              <div>
                <label htmlFor="profile-new-password" className="mb-1 block text-xs text-gray-400">
                  New password
                </label>
                <input
                  id="profile-new-password"
                  type="password"
                  value={newPassword}
                  onChange={(event) => setNewPassword(event.target.value)}
                  autoComplete="new-password"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-gray-100 outline-none focus:border-blue-500"
                />
              </div>
              <div>
                <label htmlFor="profile-confirm-password" className="mb-1 block text-xs text-gray-400">
                  Confirm new password
                </label>
                <input
                  id="profile-confirm-password"
                  type="password"
                  value={confirmPassword}
                  onChange={(event) => setConfirmPassword(event.target.value)}
                  autoComplete="new-password"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-gray-100 outline-none focus:border-blue-500"
                />
              </div>
              <button
                type="submit"
                disabled={changing}
                className="rounded-lg bg-slate-800 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-700 disabled:opacity-60 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
              >
                {changing ? "Changing…" : "Change password"}
              </button>
            </form>
          </>
        )}
      </div>
    </div>
  );
}

export default ProfileDialog;
