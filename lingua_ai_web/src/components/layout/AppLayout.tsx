import { useState } from "react";
import { useNavigate, useLocation, Outlet } from "react-router-dom";
import {
  LayoutDashboard, BookOpen, PenLine, Bot, CreditCard, User,
  Menu, X, Globe, LogOut, Sun, Moon, Mic, WifiOff, Zap
} from "lucide-react";
import languageLearningImg from "../../assets/images/language-learning.png";
import { useTheme } from "../../context/ThemeContext";
import { useAuth } from "../../context/AuthContext";
import { useProgress } from "../../context/ProgressContext";
import { useTargetLanguage } from "../../context/TargetLanguageContext";
import { useLanguage } from "../../context/LanguageContext";
import { useNetwork } from "../../context/NetworkContext";

const NAV_ITEMS = [
  { icon: LayoutDashboard, labelKey: "dashboard", path: "/" },
  { icon: BookOpen, labelKey: "lessons", path: "/lessons" },
  { icon: PenLine, labelKey: "writing_practice", path: "/writing" },
  { icon: Bot, labelKey: "ai_coach", path: "/ai-coach" },
  { icon: CreditCard, labelKey: "flashcards", path: "/flashcards" },
  { icon: Mic, labelKey: "pronunciation_practice", path: "/pronunciation-practice" },
  { icon: Globe, labelKey: "community", path: "/community" },
  { icon: User, labelKey: "profile", path: "/profile" },
];

export function AppLayout() {
  const navigate = useNavigate();
  const location = useLocation();
  const { isDark, toggleTheme } = useTheme();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const { user, logout } = useAuth();
  const { progress } = useProgress();
  const { targetLanguage } = useTargetLanguage();
  const { language, setLanguage, t } = useLanguage();
  const { isOffline } = useNetwork();

  const isActive = (path: string) => {
    if (path === "/" && location.pathname !== "/") return false;
    return location.pathname.startsWith(path);
  };

  const handleLogout = async () => {
    await logout();
    navigate("/login");
  };

  const toggleLanguage = () => {
    setLanguage(language === "en" ? "tr" : "en");
  };

  const activeItem = NAV_ITEMS.find(({ path }) => isActive(path));
  const targetLabel = t('lang_' + targetLanguage.toLowerCase());

  const brand = (
    <button type="button" className="shell-brand" onClick={() => navigate("/")}>
      <img src={languageLearningImg} alt="" width={34} height={34} />
      <span className="shell-brand__word">LinguaAI</span>
    </button>
  );

  const sidebarBody = (onNavigate?: () => void) => (
    <>
      <div className="shell-learning ui-bubble">
        <span className="ui-meta">{t("learning")}</span>
        <span className="shell-learning__lang">{targetLabel}</span>
      </div>

      <nav className="shell-nav" aria-label="Main">
        {NAV_ITEMS.map(({ icon: Icon, labelKey, path }) => {
          const active = isActive(path);
          return (
            <button
              key={path}
              type="button"
              onClick={() => { navigate(path); onNavigate?.(); }}
              className={`shell-nav__item${active ? " is-active" : ""}`}
              aria-current={active ? "page" : undefined}
            >
              <Icon size={18} strokeWidth={active ? 2.4 : 2} />
              <span>{t(labelKey)}</span>
            </button>
          );
        })}
      </nav>

      <div className="shell-user">
        <div className="shell-user__row">
          <div className="shell-avatar" aria-hidden="true"><User size={15} /></div>
          <div className="min-w-0 flex-1">
            <div className="shell-user__name">{user?.name || "Guest"}</div>
            <div className="ui-meta">{t('level_label')} {Math.floor(progress.totalXp / 500) + 1}</div>
          </div>
        </div>
        <button type="button" onClick={handleLogout} className="shell-logout">
          <LogOut size={15} />
          <span>{t("logout")}</span>
        </button>
      </div>
    </>
  );

  return (
    <div className="shell">
      {/* Mobile drawer overlay */}
      {sidebarOpen && (
        <div className="shell-scrim lg:hidden animate-fade-in" aria-hidden="true" onClick={() => setSidebarOpen(false)} />
      )}

      {/* Mobile drawer */}
      <aside className={`shell-drawer lg:hidden${sidebarOpen ? " is-open" : ""}`} aria-hidden={!sidebarOpen}>
        <div className="shell-sidebar__head">
          {brand}
          <button type="button" className="ui-icon-btn ml-auto" onClick={() => setSidebarOpen(false)} aria-label="Close menu">
            <X size={18} />
          </button>
        </div>
        {sidebarBody(() => setSidebarOpen(false))}
      </aside>

      {/* Desktop sidebar */}
      <aside className="shell-sidebar hidden lg:flex">
        <div className="shell-sidebar__head">{brand}</div>
        {sidebarBody()}
      </aside>

      <div className="shell-main">
        <header className="shell-topbar">
          <div className="flex items-center gap-3 min-w-0">
            <button type="button" className="ui-icon-btn lg:hidden" onClick={() => setSidebarOpen(true)} aria-label="Open menu">
              <Menu size={20} />
            </button>
            <div className="lg:hidden">{brand}</div>
            {activeItem && <span className="shell-topbar__title hidden lg:block">{t(activeItem.labelKey)}</span>}
          </div>

          <div className="flex items-center gap-2 sm:gap-2.5">
            <span className="ui-chip ui-chip--highlight hidden sm:inline-flex" title={t('xp_earned')}>
              <Zap size={13} strokeWidth={2.6} />
              <span className="ui-number">{progress.totalXp} XP</span>
            </span>
            <span className="ui-chip ui-chip--action hidden md:inline-flex">{targetLabel}</span>

            <button type="button" onClick={toggleLanguage} className="shell-lang-toggle ui-press">
              <Globe size={15} />
              <span>{language.toUpperCase()}</span>
            </button>

            <button
              type="button"
              onClick={toggleTheme}
              className="ui-icon-btn"
              title={isDark ? t('theme_light') : t('theme_dark')}
              aria-label={isDark ? t('theme_light') : t('theme_dark')}
            >
              <span key={isDark ? "sun" : "moon"} className="ui-pop inline-flex">
                {isDark ? <Sun size={18} /> : <Moon size={18} />}
              </span>
            </button>

            <button
              type="button"
              onClick={() => navigate("/profile")}
              className="shell-avatar shell-avatar--button ui-press"
              title={user?.name || "Profile"}
              aria-label={user?.name || "Profile"}
            >
              <User size={17} />
            </button>
          </div>
        </header>

        {isOffline && (
          <div className="shell-offline ui-slide-down" role="status">
            <WifiOff size={14} />
            <span>{t("offline_banner_text")}</span>
          </div>
        )}

        <main className="shell-content">
          <div className="shell-content__inner">
            <Outlet />
          </div>
        </main>
      </div>
    </div>
  );
}
