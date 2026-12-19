export function getDisplayName(user) {
  if (!user) return "Unknown user";
  const fullname = typeof user.fullname === "string" ? user.fullname.trim() : "";
  return fullname || user.email || "Unknown user";
}

export function getInitials(user) {
  const name = getDisplayName(user);
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function formatMessageTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function formatLastSeen(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const diff = Date.now() - date.getTime();
  if (diff >= 0 && diff < 60_000) return "last seen just now";
  if (diff >= 0 && diff < 3_600_000) {
    return `last seen ${Math.floor(diff / 60_000)}m ago`;
  }
  const today = new Date();
  if (date.toDateString() === today.toDateString()) {
    return `last seen today at ${formatMessageTime(date)}`;
  }
  return `last seen ${date.toLocaleDateString(undefined, { month: "short", day: "numeric" })}`;
}
