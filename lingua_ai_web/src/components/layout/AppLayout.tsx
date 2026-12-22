import { useState } from "react";
import { LayoutGroup, motion } from "motion/react";
import { Link, NavLink, Outlet, useLocation } from "react-router-dom";
import { LuganiIcon } from "../common/LuganiIcon";
import type { LuganiIconName } from "../common/LuganiIcon";
import { useAuth } from "../../context/AuthContext";
import { useLanguage } from "../../context/LanguageContext";
import { useNetwork } from "../../context/NetworkContext";
import { useProgress } from "../../context/ProgressContext";
import { useTheme } from "../../context/ThemeContext";
import { AccountMenu } from "./account-menu";
import { Button } from "../ui/button";
import { Tooltip, TooltipProvider } from "../ui/tooltip";
import { RouteMotion } from "../../design/motion-boundary";
import { luganiMotion, settled, useLuganiMotion } from "../../design/motion";
import { playFeedback } from "../../utils/soundService";

type Destination = [path: string, label: string, icon: LuganiIconName];
const home: Destination = ["/", "home", "house"];
const lessons: Destination = ["/lessons", "lessons", "book-open"];
const chat: Destination = ["/ai-coach", "chat_short", "chat-circle-dots"];
const community: Destination = ["/community", "community", "users-three"];
const profile: Destination = ["/profile", "profile", "user"];
const settings: Destination = ["/settings", "settings", "gear"];
const practice: Destination = ["/practice", "practice", "microphone"];
const progressPage: Destination = ["/progress", "progress", "trophy"];
const learning: Destination[] = [lessons, ["/flashcards", "flashcards", "cards"], progressPage];
const practicing: Destination[] = [practice, ["/writing", "writing", "pencil-line"],
  ["/pronunciation-practice", "pronunciation_nav", "microphone"], chat];
const practiceRoutes = new Set(["/writing", "/pronunciation-practice", "/flashcards"]);

export function AppLayout() {
  const { t } = useLanguage();
  const { user, isGuest } = useAuth();
  const { progress } = useProgress();
  const { isDark, toggleTheme } = useTheme();
  const { isOffline } = useNetwork();
  const { pathname } = useLocation();
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem("lugani_sidebar_collapsed") === "true");
  const reduced = useLuganiMotion();
  const mediaRoute = pathname === "/pronunciation-practice";
  const wordmark = `/assets/lugani/wordmark${isDark ? "-dark" : ""}.svg`;
  const mark = `/assets/lugani/emblem${isDark ? "-dark" : ""}.svg`;
  const isOverview = pathname === "/" || pathname === "/lessons";
  const offlineNotice = isOffline && <p className="lugani-offline" role="status"><LuganiIcon name="globe" />{t("offline_banner_text")}</p>;

  if (mediaRoute || /^\/lessons\/[^/]+\/?$/i.test(pathname) || pathname.startsWith("/lessons/learning/")) {
    return <div className="lugani-lesson-focus">
      <a className="lugani-skip" href="#learning-content">{t("skip_to_content")}</a>
      {offlineNotice}
      <main id="learning-content" tabIndex={-1}><RouteMotion><Outlet /></RouteMotion></main>
    </div>;
  }

  function destination([path, label, icon]: Destination, compact = false) {
    const practiceActive = compact && path === "/practice" && practiceRoutes.has(pathname);
    return <NavLink key={path} to={path} end={path === "/"} title={t(label)} aria-label={t(label)}
      aria-current={practiceActive ? "location" : undefined}
      onClick={() => { if (pathname !== path && !mediaRoute) playFeedback("select"); }}
      className={({ isActive }) => isActive || practiceActive ? "selected" : undefined}>
      {({ isActive }) => <>
        {(isActive || practiceActive) && <motion.span aria-hidden="true" className="lugani-nav-indicator"
          layoutId={reduced ? undefined : compact ? "dock-active" : "rail-active"} transition={luganiMotion.component} />}
        <LuganiIcon name={icon} /><span className="lugani-nav-label">{t(label)}</span>
      </>}
    </NavLink>;
  }

  return <TooltipProvider delayDuration={450}><motion.div className="lugani-shell" data-collapsed={collapsed}
    data-overview={isOverview} initial={false} animate={{ "--rail-collapse": collapsed ? 1 : 0 }}
    transition={reduced ? settled : luganiMotion.component}>
    <a className="lugani-skip" href="#learning-content">{t("skip_to_content")}</a>
    <aside className="lugani-rail">
      <div className="lugani-rail-head">
        <Link className="lugani-brand-link" to="/"><img src={collapsed ? mark : wordmark} alt="Lugani" /></Link>
        <Tooltip label={t(collapsed ? "expand_nav" : "collapse_nav")}><Button variant="ghost" className="lugani-collapse" aria-controls="lugani-desktop-nav"
          aria-expanded={!collapsed}
          aria-label={t(collapsed ? "expand_nav" : "collapse_nav")} onClick={() => {
            const next = !collapsed;
            setCollapsed(next);
            localStorage.setItem("lugani_sidebar_collapsed", String(next));
            if (!mediaRoute) playFeedback("toggle");
          }}><LuganiIcon name="sidebar" /></Button></Tooltip>
      </div>
      <LayoutGroup id="lugani-sidebar"><nav id="lugani-desktop-nav" className="lugani-rail-links" aria-label={t("navigation")}>
        {destination(home)}
        <div className="lugani-nav-group"><p>{t("learn_nav")}</p>{learning.map(item => destination(item))}</div>
        <div className="lugani-nav-group"><p>{t("practice")}</p>{practicing.map(item => destination(item))}</div>
        <div className="lugani-nav-community">{destination(community)}</div>
        <div className="lugani-nav-account">{destination(profile)}{destination(settings)}</div>
      </nav></LayoutGroup>
    </aside>
    <div className="lugani-workspace">
      <header className="lugani-topbar">
        <Link to="/" className="lugani-mobile-brand"><img src={wordmark} alt="Lugani" /></Link>
        <div className="lugani-tools">
          {progress.available && <Link className="lugani-streak" to="/progress" title={t("pg_view")}
            aria-label={`${t("day_streak")} ${progress.streak}. ${t("pg_view")}`}>
            <LuganiIcon name="flame" /> <span>{progress.streak}<span className="lugani-streak-unit"> {t(progress.streak === 1 ? "day_short" : "days_short")}</span></span>
          </Link>}
          <Tooltip label={t(isDark ? "theme_light" : "theme_dark")}>
            <Button variant="ghost" onClick={() => {
              toggleTheme();
              if (!mediaRoute) playFeedback("toggle");
            }} aria-label={t(isDark ? "theme_light" : "theme_dark")}>
              <motion.span key={String(isDark)} aria-hidden="true" className="lugani-motion-icon"
                initial={reduced ? false : { opacity: 0.55, rotate: -18 }} animate={{ opacity: 1, rotate: 0 }}
                transition={luganiMotion.component}><LuganiIcon name={isDark ? "sun" : "moon"} /></motion.span>
            </Button>
          </Tooltip>
          <AccountMenu name={isGuest ? undefined : user?.name} quiet={mediaRoute} />
        </div>
      </header>
      {offlineNotice}
      <main id="learning-content" tabIndex={-1} className={isOverview ? "lugani-overview-main" : "lugani-page"}>
        <RouteMotion><Outlet /></RouteMotion>
      </main>
    </div>
    <LayoutGroup id="lugani-compact"><nav className="lugani-dock" aria-label={t("navigation")}>
      {[home, lessons, practice, chat, community].map(item => destination(item, true))}
    </nav></LayoutGroup>
  </motion.div></TooltipProvider>;
}
