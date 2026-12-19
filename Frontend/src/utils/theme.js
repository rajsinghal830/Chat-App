const STORAGE_KEY = "chatapp_theme";

export function getInitialTheme() {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored === "light" || stored === "dark") return stored;
  } catch {
    // Storage may be unavailable.
  }
  return "dark";
}

export function applyTheme(theme, { persist = false } = {}) {
  const next = theme === "light" ? "light" : "dark";
  if (typeof document !== "undefined") {
    document.documentElement.classList.toggle("theme-light", next === "light");
    document.documentElement.dataset.theme = next;
    document.documentElement.style.colorScheme = next;
  }
  if (persist) {
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Storage may be unavailable.
    }
  }
  return next;
}
