export type ThemePreference = "light" | "dark" | "system";

export function readThemePreference(): ThemePreference {
  try {
    const saved = localStorage.getItem("theme");
    if (saved === "light" || saved === "system") return saved;
  } catch { /* The default theme is available without storage. */ }
  return "dark";
}

export function applyTheme(isDark: boolean) {
  document.documentElement.classList.toggle("light", !isDark);
}
