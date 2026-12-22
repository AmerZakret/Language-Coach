import { useEffect, useState } from "react";
import { useLanguage } from "../../context/LanguageContext";
import { Brand } from "../common/Brand";
import { welcomeCopy } from "./welcomeCopy";
import "../../lugani-welcome.css";

/*
 * Shown only while the stored session is being verified. It never delays a
 * ready app: the brand entrance is CSS-only and disappears with restoration.
 */
export function StartupSplash() {
  const { language } = useLanguage();
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setSlow(true), 6000);
    return () => window.clearTimeout(timer);
  }, []);
  return <div className="startup" role="status" aria-live="polite">
    <div className="startup-mark"><Brand /></div>
    <span className="sr-only">{welcomeCopy(language, "splashLoading")}</span>
    {slow && <p className="startup-slow">{welcomeCopy(language, "splashSlow")}</p>}
  </div>;
}
