import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { useLanguage } from "../../context/LanguageContext";
import { useTheme } from "../../context/ThemeContext";
import type { ThemePreference } from "../../utils/themePreference";
import { Brand } from "../common/Brand";
import { LuganiIcon } from "../common/LuganiIcon";
import { welcomeCopy } from "./welcomeCopy";
import "../../lugani-welcome.css";

const INTERFACE_LANGUAGES = [["en", "English", "EN"], ["tr", "Türkçe", "TR"]] as const;

function SystemGlyph() {
  return <svg className="entry-glyph" viewBox="0 0 256 256" aria-hidden="true">
    <circle cx="128" cy="128" r="88" fill="none" stroke="currentColor" strokeWidth="20" />
    <path d="M128 40 A88 88 0 0 1 128 216 Z" fill="currentColor" />
  </svg>;
}

/** Minimal pre-authentication controls: interface language and appearance. */
export function EntryPreferences() {
  const { language, setLanguage } = useLanguage();
  const { preference, setPreference } = useTheme();
  const themes: [ThemePreference, "themeLight" | "themeDark" | "themeSystem", ReactNode][] = [
    ["light", "themeLight", <LuganiIcon name="sun" key="sun" />],
    ["dark", "themeDark", <LuganiIcon name="moon" key="moon" />],
    ["system", "themeSystem", <SystemGlyph key="system" />],
  ];
  return <div className="entry-preferences">
    <div className="entry-segment" role="group" aria-label={welcomeCopy(language, "interfaceLanguage")}>
      <LuganiIcon name="globe" className="entry-segment-icon" />
      {INTERFACE_LANGUAGES.map(([code, name, short]) => <button key={code} type="button" lang={code}
        aria-pressed={language === code} aria-label={name} onClick={() => setLanguage(code)}>{short}</button>)}
    </div>
    <div className="entry-segment" role="group" aria-label={welcomeCopy(language, "appearance")}>
      {themes.map(([value, label, icon]) => <button key={value} type="button" aria-pressed={preference === value}
        aria-label={welcomeCopy(language, label)} title={welcomeCopy(language, label)} onClick={() => setPreference(value)}>{icon}</button>)}
    </div>
  </div>;
}

export function EntryHeader({ children }: { children?: ReactNode }) {
  return <header className="entry-header">
    <Link to="/welcome" className="entry-brand-link"><Brand /></Link>
    <div className="entry-header-end">{children}<EntryPreferences /></div>
  </header>;
}
