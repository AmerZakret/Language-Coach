import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { motion } from "motion/react";
import { AccountDeletion } from "../components/AccountSafety";
import { ProfileIdentity } from "../components/common/ProfileIdentity";
import { LuganiIcon } from "../components/common/LuganiIcon";
import { Button } from "../components/ui/button";
import { Card } from "../components/ui/card";
import { Input } from "../components/ui/input";
import { Switch } from "../components/ui/switch";
import { BlockedUsers, DataSettings, SignOut } from "../components/profile/SettingsSafety";
import { profileCopy } from "../components/profile/profileCopy";
import { useAuth } from "../context/AuthContext";
import { useLanguage } from "../context/LanguageContext";
import { useTargetLanguage } from "../context/TargetLanguageContext";
import { useTheme } from "../context/ThemeContext";
import type { ThemePreference } from "../utils/themePreference";
import { useSound } from "../context/SoundContext";
import { luganiMotion, settled, useLuganiMotion, useMediaQuery } from "../design/motion";
import { WEB_BUILD_ID } from "../utils/clientProtocol";
import { soundService } from "../utils/soundService";
import { getUserProgressKey } from "../utils/userKey";
import { useSessionGuard } from "../utils/useSessionGuard";
import type { TargetLanguage } from "../types/language";
import "../lugani-personal.css";

const TARGETS = ["English", "German", "Spanish", "French", "Arabic"] as const;
const THEMES = [["light", "sun"], ["dark", "moon"], ["system", "sidebar"]] as const;
const PREVIEWS = [["correct", "correct"], ["incorrect", "incorrect"], ["lessonComplete", "complete"]] as const;

export function SettingsPage() {
  const { user, isGuest, token } = useAuth();
  const owner = getUserProgressKey(user, isGuest, token);
  return <Settings key={owner} owner={owner} />;
}

function Settings({ owner }: { owner: string }) {
  const { user, isGuest, token } = useAuth();
  const { t, language, setLanguage } = useLanguage();
  const { targetLanguage, setTargetLanguage } = useTargetLanguage();
  const sound = useSound();
  const { preference, setPreference } = useTheme();
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const shouldFocus = useRef(false);
  const compact = useMediaQuery("(max-width: 720px)");
  const reduced = useLuganiMotion();
  const capture = useSessionGuard(owner);
  const c = (key: Parameters<typeof profileCopy>[1]) => profileCopy(language, key);
  const categories = [
    { id: "account", title: t("account_settings"), icon: "user", terms: [t("email"), t("logout"), c("signInChoices")] },
    { id: "appearance", title: t("appearance"), icon: "sun", terms: [c("theme"), c("light"), c("dark"), c("system"), t("interface_language")] },
    { id: "learning", title: t("learning_settings"), icon: "book-open", terms: [t("target_language"), t("daily_goal")] },
    { id: "feedback", title: c("feedback"), icon: "speaker-high", terms: [t("sound_effects"), t("haptic_feedback"), c("preview")] },
    { id: "accessibility", title: c("access"), icon: "check", terms: [t("reduce_motion")] },
    { id: "privacy", title: c("privacy"), icon: "lock-simple", terms: [t("privacy_title"), t("blocked_users"), t("deletion_request")] },
    { id: "data", title: c("data"), icon: "globe", terms: [t("reset_progress_btn"), c("offline"), c("pending")] },
    { id: "about", title: c("about"), icon: "chat-circle-dots", terms: [c("build")] },
  ] as const;
  const requested = categories.find(category => category.id === params.get("section"));
  const category = requested ?? (compact ? undefined : categories[0]);
  const active = category?.id;
  const query = search.trim().toLocaleLowerCase(language);
  const visible = categories.filter(item => [item.title, ...item.terms].some(term => term.toLocaleLowerCase(language).includes(query)));

  useEffect(() => {
    if (shouldFocus.current) (active ? heading.current : searchInput.current)?.focus();
    shouldFocus.current = false;
  }, [active]);

  function select(section?: string) {
    if (section && active === section) {
      heading.current?.focus();
      return;
    }
    shouldFocus.current = true;
    setParams(section ? { section } : {});
  }

  const vibration = typeof navigator.vibrate === "function";

  return <section className="lugani-personal personal-settings" aria-labelledby="personal-settings-title">
    <header className="personal-section-head">
      <h1 id="personal-settings-title">{t("settings")}</h1>
      <Button asChild variant="outline"><Link to="/profile"><LuganiIcon name="user" />{t("profile")}</Link></Button>
    </header>
    <div className="personal-settings-grid">
      {(!compact || !category) && <div className="personal-settings-index">
        <Input ref={searchInput} type="search" aria-label={c("search")} placeholder={c("search")} value={search} onChange={event => setSearch(event.target.value)} />
        <nav aria-label={t("settings")}>
          {visible.map(item => <Button key={item.id} variant="plain" className="personal-settings-link"
            aria-current={active === item.id ? "page" : undefined} onClick={() => select(item.id)}>
            <LuganiIcon name={item.icon} /><span>{item.title}</span><LuganiIcon name="caret-left" className="personal-chevron" />
          </Button>)}
        </nav>
        {visible.length === 0 && <p role="status">{c("noResults")}</p>}
      </div>}
      {category && <Card className="personal-settings-panel">
        {compact && <Button variant="plain" className="personal-settings-back" onClick={() => select()}>
          <LuganiIcon name="caret-left" className="lugani-directional" />{t("settings")}
        </Button>}
        <motion.section key={category.id} aria-labelledby="settings-category"
          initial={reduced ? false : { opacity: .65, y: 5 }} animate={{ opacity: 1, y: 0 }}
          transition={reduced ? settled : luganiMotion.component}>
          <h2 id="settings-category" ref={heading} tabIndex={-1}>{category.title}</h2>
          <div className="personal-settings-controls">
            {active === "account" && <>
              <div className="personal-account">
                <div className="personal-portrait"><ProfileIdentity name={isGuest ? undefined : user?.name} /></div>
                <div><strong dir="auto">{isGuest ? c("guest") : user?.name}</strong>
                  {!isGuest && user?.email && <p dir="auto">{user.email}</p>}</div>
              </div>
              {isGuest && <p>{c("guestHelp")}</p>}
              <SignOut capture={capture} guest={isGuest} />
            </>}
            {active === "appearance" && <>
              <fieldset className="personal-theme">
                <legend>{c("theme")}</legend>
                <div className="personal-themes">
                  {THEMES.map(([mode, icon]) => <label key={mode} className="personal-theme-option" data-selected={preference === mode}>
                    <input type="radio" name="lugani-theme" value={mode} checked={preference === mode}
                      onChange={() => setPreference(mode)} />
                    <ThemePreview mode={mode} />
                    <span><LuganiIcon name={icon} />{c(mode)}</span>
                    {preference === mode && <motion.span aria-hidden="true" className="personal-theme-check" layoutId={reduced ? undefined : "theme-check"}>
                      <LuganiIcon name="check" />
                    </motion.span>}
                  </label>)}
                </div>
              </fieldset>
              <label className="personal-setting-field"><span>{t("interface_language")}</span>
                <select className="form-input" value={language} onChange={event => setLanguage(event.target.value === "tr" ? "tr" : "en")}>
                  <option value="en" lang="en">English</option><option value="tr" lang="tr">Türkçe</option>
                </select>
              </label>
              <p>{c("device")}</p>
            </>}
            {active === "learning" && <>
              <label className="personal-setting-field"><span>{t("target_language")}</span>
                <select className="form-input" value={targetLanguage} onChange={event => setTargetLanguage(event.target.value as TargetLanguage)}>
                  {TARGETS.map(target => <option key={target} value={target}>{t("lang_" + target.toLowerCase())}</option>)}
                </select>
              </label>
              <div className="personal-row"><strong>{t("daily_goal")}</strong><span>{t("daily_one_lesson")}</span></div>
            </>}
            {active === "feedback" && <>
              <label className="personal-row"><span>{t("sound_effects")}</span><Switch checked={sound.soundEnabled} onCheckedChange={() => sound.toggleSound({ quiet: true })} /></label>
              {vibration ? <label className="personal-row"><span>{t("haptic_feedback")}</span><Switch checked={sound.hapticsEnabled} onCheckedChange={() => sound.toggleHaptics({ quiet: true })} /></label>
                : <p>{c("hapticsUnavailable")}</p>}
              <div>
                <h3>{c("preview")}</h3>
                <div className="personal-actions">{PREVIEWS.map(([event, label]) =>
                  <Button key={event} variant="outline" disabled={!sound.soundEnabled} onClick={() => soundService.play(event, { haptic: false })}>
                    <LuganiIcon name="play" />{c(label)}
                  </Button>)}</div>
              </div>
              <p>{c("device")}</p>
            </>}
            {active === "accessibility" && <>
              <label className="personal-row"><span>{t("reduce_motion")}</span><Switch checked={sound.reducedMotion} onCheckedChange={() => sound.toggleReducedMotion({ quiet: true })} /></label>
              <p>{c("accessible")}</p>
            </>}
            {active === "privacy" && <>
              <Button asChild variant="outline"><Link to="/privacy">{t("privacy_title")}</Link></Button>
              {!isGuest && token && <BlockedUsers capture={capture} />}
              {token && <div className="personal-danger"><AccountDeletion guest={isGuest} /></div>}
            </>}
            {active === "data" && <DataSettings capture={capture} />}
            {active === "about" && <>
              <strong className="lugani-editorial">Lugani</strong>
              <p>{c("build")} <bdi>{WEB_BUILD_ID}</bdi></p>
              <Link to="/privacy">{t("privacy_title")}</Link>
            </>}
          </div>
        </motion.section>
      </Card>}
    </div>
  </section>;
}

function ThemePreview({ mode }: { mode: ThemePreference }) {
  const miniature = (theme: "light" | "dark") => <span className="personal-mini" data-theme={theme}>
    <i /><span><i /><i /><i /></span>
  </span>;
  return <span className="personal-preview" aria-hidden="true">
    {mode === "system" ? <>{miniature("light")}{miniature("dark")}</> : miniature(mode)}
  </span>;
}
