import { createContext, useContext, useLayoutEffect, useState } from "react";
import { useMediaQuery } from "../design/motion";
import { applyTheme, readThemePreference } from "../utils/themePreference";
import type { ThemePreference } from "../utils/themePreference";

interface ThemeCtx {
  isDark: boolean;
  preference: ThemePreference;
  setPreference: (preference: ThemePreference) => void;
  toggleTheme: () => void;
}

const ThemeContext = createContext<ThemeCtx>({
  isDark: true, preference: "dark", setPreference: () => {}, toggleTheme: () => {},
});

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [preference, setPreference] = useState(readThemePreference);
  const systemDark = useMediaQuery("(prefers-color-scheme: dark)");
  const isDark = preference === "system" ? systemDark : preference === "dark";

  useLayoutEffect(() => {
    applyTheme(isDark);
  }, [isDark]);
  useLayoutEffect(() => {
    try { localStorage.setItem("theme", preference); } catch { /* The current session still works. */ }
  }, [preference]);

  return (
    <ThemeContext.Provider value={{ isDark, preference, setPreference, toggleTheme: () => setPreference(isDark ? "light" : "dark") }}>
      {children}
    </ThemeContext.Provider>
  );
}

export const useTheme = () => useContext(ThemeContext);
