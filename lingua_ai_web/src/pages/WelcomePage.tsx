import { motion } from "motion/react";
import { Link, useNavigate } from "react-router-dom";
import { Button } from "../components/ui/button";
import { LuganiIcon } from "../components/common/LuganiIcon";
import { EntryHeader } from "../components/welcome/EntryChrome";
import { WelcomeArt } from "../components/welcome/WelcomeArt";
import { readOnboardingDraft, writeOnboardingDraft } from "../components/welcome/entry";
import type { EntryPath } from "../components/welcome/entry";
import { welcomeCopy } from "../components/welcome/welcomeCopy";
import { useLanguage } from "../context/LanguageContext";
import { luganiMotion, settled, useLuganiMotion } from "../design/motion";

export function WelcomePage() {
  const { language } = useLanguage();
  const reduced = useLuganiMotion();
  const navigate = useNavigate();
  const c = (key: Parameters<typeof welcomeCopy>[1]) => welcomeCopy(language, key);
  const reveal = (delay: number) => reduced
    ? { initial: false as const, animate: { opacity: 1, y: 0 }, transition: settled }
    : { initial: { opacity: 0, y: 10 }, animate: { opacity: 1, y: 0 }, transition: { ...luganiMotion.page, delay } };

  function begin(path: EntryPath) {
    const draft = readOnboardingDraft();
    // Resume an interrupted setup instead of restarting it; switching paths keeps the chosen language.
    const next = draft?.path === path ? draft : { step: "language" as const, path, language: draft?.language };
    writeOnboardingDraft(next);
    navigate(`/onboarding?step=${next.step}`);
  }

  return <main className="welcome" aria-labelledby="welcome-title">
    <EntryHeader />
    <div className="welcome-layout">
      <motion.section className="welcome-copy" {...reveal(0)}>
        <h1 id="welcome-title">{c("welcomeTitle")}</h1>
        <p className="welcome-lede">{c("welcomeBody")}</p>
        <div className="welcome-actions">
          <Button className="welcome-primary" onClick={() => begin("setup")}>
            {c("getStarted")}<LuganiIcon name="arrow-right" className="entry-directional" />
          </Button>
          <Button variant="outline" asChild><Link to="/login">{c("haveAccount")}</Link></Button>
          <button type="button" className="welcome-guest" onClick={() => begin("guest")} aria-describedby="welcome-guest-hint">
            {c("continueGuest")}
          </button>
          <p id="welcome-guest-hint" className="welcome-hint">{c("guestHint")}</p>
        </div>
        <Link className="entry-legal" to="/privacy">{c("privacy")}</Link>
      </motion.section>
      <motion.div className="welcome-stage" {...reveal(reduced ? 0 : 0.08)}>
        <WelcomeArt />
      </motion.div>
    </div>
  </main>;
}
