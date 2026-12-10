import { BookOpen, Globe, House, Moon, Sun, User, Users, WifiOff } from "lucide-react";
import { Link, NavLink, Outlet, useLocation } from "react-router-dom";
import { Brand } from "../common/Brand";
import { useLanguage } from "../../context/LanguageContext";
import { useNetwork } from "../../context/NetworkContext";
import { useTargetLanguage } from "../../context/TargetLanguageContext";
import { useTheme } from "../../context/ThemeContext";
import { practiceDestinations } from "./practiceDestinations";

const destinations = [
  { path: "/", label: "home", icon: House },
  { path: "/lessons", label: "lessons", icon: BookOpen },
  ...practiceDestinations,
  { path: "/community", label: "community", icon: Users },
  { path: "/profile", label: "profile", icon: User },
];
const compactPaths = new Set(["/", "/lessons", "/ai-coach", "/community"]);

export function AppLayout() {
  const { t, language, setLanguage } = useLanguage();
  const { targetLanguage } = useTargetLanguage();
  const { isDark, toggleTheme } = useTheme();
  const { isOffline } = useNetwork();
  const { pathname } = useLocation();

  function navigation(compact: boolean) {
    return (
      <nav className={compact ? "lugani-dock" : "lugani-rail-links"} aria-label={t("navigation")}>
        {destinations.filter(({ path }) => !compact || compactPaths.has(path)).map(({ path, label, icon: Icon, ...destination }) => (
          <NavLink key={path} to={path} end={path === "/"} data-skill={"skill" in destination ? destination.skill : undefined}
            className={({ isActive }) => isActive ? "selected" : undefined}>
            <Icon aria-hidden="true" size={21} />
            <span>{t(label)}</span>
          </NavLink>
        ))}
      </nav>
    );
  }

  return (
    <div className="lugani-shell">
      <a className="lugani-skip" href="#learning-content">{t("skip_to_content")}</a>
      <aside className="lugani-rail">
        <Link className="lugani-brand-link" to="/"><Brand /></Link>
        {navigation(false)}
      </aside>
      <div className="lugani-workspace">
        <header className="lugani-topbar">
          <Link to="/" className="lugani-mobile-brand"><Brand /></Link>
          <span className="lugani-target">{t("learning")} {t("lang_" + targetLanguage.toLowerCase())}</span>
          <div className="lugani-tools">
            <button type="button" onClick={() => setLanguage(language === "en" ? "tr" : "en")} aria-label={t("switch_interface_language")}>
              <Globe size={17} aria-hidden="true" /><span>{language.toUpperCase()}</span>
            </button>
            <button type="button" onClick={toggleTheme} aria-label={t(isDark ? "theme_light" : "theme_dark")}>
              {isDark ? <Sun size={20} aria-hidden="true" /> : <Moon size={20} aria-hidden="true" />}
            </button>
            <Link to="/profile" aria-label={t("profile")}><User size={22} aria-hidden="true" /></Link>
          </div>
        </header>
        {isOffline && <p className="lugani-offline" role="status"><WifiOff size={16} aria-hidden="true" />{t("offline_banner_text")}</p>}
        <main id="learning-content" tabIndex={-1} className={pathname === "/" ? "lugani-home-main" : "lugani-page"}>
          <Outlet />
        </main>
      </div>
      {navigation(true)}
    </div>
  );
}
