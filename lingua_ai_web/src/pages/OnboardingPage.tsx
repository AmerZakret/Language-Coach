import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Button } from "../components/ui/button";
import { Progress } from "../components/ui/progress";
import { Skeleton } from "../components/ui/skeleton";
import { Switch } from "../components/ui/switch";
import { Label } from "../components/ui/label";
import { LuganiIcon } from "../components/common/LuganiIcon";
import { FeedbackMessage } from "../design/motion-boundary";
import { EntryHeader } from "../components/welcome/EntryChrome";
import { ReadyArt } from "../components/welcome/WelcomeArt";
import {
  LEARNING_LANGUAGES, STEPS_BY_PATH, firstAvailableLesson, learningLanguageName, readOnboardingDraft, setPendingDestination,
  storedLearningLanguage, writeOnboardingDraft,
} from "../components/welcome/entry";
import type { EntryPath, OnboardingStep } from "../components/welcome/entry";
import { welcomeCopy } from "../components/welcome/welcomeCopy";
import type { WelcomeCopyKey } from "../components/welcome/welcomeCopy";
import { useAuth } from "../context/AuthContext";
import { useLanguage } from "../context/LanguageContext";
import { useSound } from "../context/SoundContext";
import { useTargetLanguage } from "../context/TargetLanguageContext";
import { luganiMotion, settled, useLuganiMotion } from "../design/motion";
import { loadLessonCatalog } from "../utils/lessonCatalog";
import type { LessonCatalog } from "../utils/lessonCatalog";
import { playFeedback } from "../utils/soundService";
import type { TargetLanguageCode } from "../types/language";

const AUTONYMS: Record<TargetLanguageCode, { autonym: string; hello: string; dir: "ltr" | "rtl"; lang: string }> = {
  en: { autonym: "English", hello: "Hello", dir: "ltr", lang: "en" },
  de: { autonym: "Deutsch", hello: "Hallo", dir: "ltr", lang: "de" },
  es: { autonym: "Español", hello: "Hola", dir: "ltr", lang: "es" },
  fr: { autonym: "Français", hello: "Bonjour", dir: "ltr", lang: "fr" },
  ar: { autonym: "العربية", hello: "مرحبا", dir: "rtl", lang: "ar" },
};
const LOCALIZED: Record<TargetLanguageCode, [string, string]> = {
  en: ["English", "İngilizce"], de: ["German", "Almanca"], es: ["Spanish", "İspanyolca"],
  fr: ["French", "Fransızca"], ar: ["Arabic", "Arapça"],
};

export function OnboardingPage() {
  const { language } = useLanguage();
  const c = (key: WelcomeCopyKey, values?: Record<string, string | number>) => welcomeCopy(language, key, values);
  const reduced = useLuganiMotion();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const { user, loginAsGuest } = useAuth();
  const { setTargetLanguage } = useTargetLanguage();
  const { soundEnabled, toggleSound, reducedMotion, toggleReducedMotion } = useSound();

  const [draft] = useState(() => readOnboardingDraft() ?? { step: "language" as OnboardingStep, path: "setup" as EntryPath });
  const path = draft.path;
  const steps = STEPS_BY_PATH[path];
  const [choice, setChoice] = useState<TargetLanguageCode | undefined>(() => draft.language ?? storedLearningLanguage());
  const requested = params.get("step") as OnboardingStep | null;
  // The URL owns the step so browser Back/Forward match the visible question.
  const wanted: OnboardingStep = requested && steps.includes(requested) ? requested : "language";
  // Later steps need a learning language; never render them without one.
  const step: OnboardingStep = choice ? wanted : "language";
  const index = steps.indexOf(step);
  const heading = useRef<HTMLHeadingElement>(null);
  const focusedStep = useRef(step);
  const [direction, setDirection] = useState(1);
  const [missing, setMissing] = useState(false);
  const [starting, setStarting] = useState(false);
  const [failed, setFailed] = useState(false);
  const busy = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  useEffect(() => { writeOnboardingDraft({ step, path, language: choice }); }, [step, path, choice]);
  // Focus moves to the new question after a step change (never on first render),
  // once the outgoing step has left so the new heading exists.
  function focusQuestion() {
    if (focusedStep.current === step) return;
    focusedStep.current = step;
    window.requestAnimationFrame(() => heading.current?.focus());
  }

  const [catalog, setCatalog] = useState<{ code: TargetLanguageCode; catalog?: LessonCatalog; failed?: boolean }>();
  useEffect(() => {
    if (step !== "ready" || !choice) return;
    let active = true;
    loadLessonCatalog(learningLanguageName(choice))
      .then(result => { if (active) setCatalog({ code: choice, catalog: result }); })
      .catch(() => { if (active) setCatalog({ code: choice, failed: true }); });
    return () => { active = false; };
  }, [step, choice]);

  function go(target: OnboardingStep) {
    setDirection(steps.indexOf(target) >= index ? 1 : -1);
    navigate(`/onboarding?step=${target}`);
  }

  function choose(code: TargetLanguageCode) {
    setChoice(code);
    setMissing(false);
    playFeedback("select");
    void setTargetLanguage(learningLanguageName(code));
  }

  async function enter(destination: string) {
    if (busy.current) return;
    busy.current = true;
    setFailed(false);
    setStarting(true);
    setPendingDestination(destination);
    // An existing session (including another tab's guest) is reused, never duplicated.
    if (user) { navigate(destination, { replace: true }); return; }
    try { await loginAsGuest(); }
    catch { /* Reported below if no session was installed. */ }
    // On success the session boundary remounts this route and the entry redirect
    // takes over. If this instance is still mounted shortly after, nothing was installed.
    window.setTimeout(() => {
      if (!mounted.current) return;
      busy.current = false;
      setStarting(false);
      setFailed(true);
    }, 400);
  }

  function next() {
    if (step === "language") {
      if (!choice) { setMissing(true); return; }
      if (path === "guest") { void enter("/"); return; }
    }
    const following = steps[index + 1];
    if (following) go(following);
  }

  function back() {
    if (index === 0) navigate("/welcome");
    else go(steps[index - 1]!);
  }

  const lessons = catalog?.code === choice ? catalog?.catalog?.lessons ?? [] : [];
  const firstLesson = firstAvailableLesson(lessons);
  const catalogReady = catalog?.code === choice;
  const total = steps.length;
  const enter$ = reduced ? { initial: false as const, animate: { opacity: 1, x: 0 }, exit: { opacity: 0, transition: settled }, transition: settled }
    : { initial: { opacity: 0, x: 28 * direction }, animate: { opacity: 1, x: 0 }, exit: { opacity: 0, x: -20 * direction }, transition: { duration: 0.3, ease: luganiMotion.page.ease } };

  return <main className="onboarding" aria-labelledby="onboarding-title">
    <EntryHeader />
    <div className="onboarding-shell">
      <nav className="onboarding-bar" aria-label={c("setupLabel")}>
        <button type="button" className="onboarding-icon-button" onClick={back} aria-label={c("back")} disabled={starting}>
          <LuganiIcon name="caret-left" className="entry-directional" />
        </button>
        <div className="onboarding-progress">
          <Progress value={((index + 1) / total) * 100} aria-label={c("stepOf", { n: index + 1, total })} />
          <span>{c("stepOf", { n: index + 1, total })}</span>
        </div>
        <Link className="onboarding-icon-button" to="/welcome" aria-label={c("close")}><LuganiIcon name="x" /></Link>
      </nav>

      <AnimatePresence mode="wait" initial={false} onExitComplete={focusQuestion}>
        <motion.section key={step} className={`onboarding-step onboarding-step-${step}`} {...enter$}>
          {step === "language" && <>
            <h1 id="onboarding-title" ref={heading} tabIndex={-1}>{path === "guest" ? c("guestPathTitle") : c("languageTitle")}</h1>
            <p className="onboarding-lede">{c("languageBody")}</p>
            <fieldset className="language-grid" aria-describedby={missing ? "language-missing" : undefined}>
              <legend className="sr-only">{c("languageTitle")}</legend>
              {LEARNING_LANGUAGES.map(code => {
                const meta = AUTONYMS[code];
                const selected = choice === code;
                const localized = LOCALIZED[code][language === "tr" ? 1 : 0];
                return <motion.label key={code} className="language-card" data-selected={selected}
                  whileTap={reduced ? undefined : { scale: 0.98 }} transition={luganiMotion.press}>
                  <input type="radio" name="learning-language" value={code} checked={selected} onChange={() => choose(code)} />
                  <span className="language-badge" aria-hidden="true">{code.toUpperCase()}</span>
                  <span className="language-names">
                    <span className="language-autonym" lang={meta.lang} dir={meta.dir}>{meta.autonym}</span>
                    {localized !== meta.autonym && <span className="language-localized">{localized}</span>}
                  </span>
                  <span className="language-hello" lang={meta.lang} dir={meta.dir} aria-hidden="true">{meta.hello}</span>
                  <AnimatePresence initial={false}>
                    {selected && <motion.span className="language-check" key="check"
                      initial={reduced ? false : { scale: 0.4, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.4, opacity: 0 }}
                      transition={reduced ? settled : { type: "spring", stiffness: 520, damping: 30 }}>
                      <LuganiIcon name="check" /><span className="sr-only">{c("selected")}</span>
                    </motion.span>}
                  </AnimatePresence>
                </motion.label>;
              })}
            </fieldset>
            {missing && <p id="language-missing" className="onboarding-error" role="alert">{c("languageRequired")}</p>}
          </>}

          {step === "feedback" && <>
            <h1 id="onboarding-title" ref={heading} tabIndex={-1}>{c("feedbackTitle")}</h1>
            <p className="onboarding-lede">{c("feedbackBody")}</p>
            <div className="feedback-options">
              <div className="feedback-option">
                <span className="feedback-icon" aria-hidden="true"><LuganiIcon name="speaker-high" /></span>
                <span className="feedback-text">
                  <Label htmlFor="onboarding-sound">{c("soundTitle")}</Label>
                  <span id="onboarding-sound-help">{c("soundBody")}</span>
                </span>
                <Switch id="onboarding-sound" checked={soundEnabled} aria-describedby="onboarding-sound-help"
                  onCheckedChange={() => toggleSound()} />
              </div>
              <div className="feedback-option">
                <span className="feedback-icon" aria-hidden="true"><LuganiIcon name="lightning" /></span>
                <span className="feedback-text">
                  <Label htmlFor="onboarding-motion">{c("motionTitle")}</Label>
                  <span id="onboarding-motion-help">{c("motionBody")}</span>
                </span>
                <Switch id="onboarding-motion" checked={reducedMotion} aria-describedby="onboarding-motion-help"
                  onCheckedChange={() => toggleReducedMotion()} />
              </div>
            </div>
          </>}

          {step === "ready" && choice && <>
            <motion.div className="ready-art" initial={reduced ? false : { opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }}
              transition={reduced ? settled : luganiMotion.celebration}><ReadyArt /></motion.div>
            <h1 id="onboarding-title" ref={heading} tabIndex={-1}>{c("readyTitle")}</h1>
            <p className="onboarding-lede">{c("readyBody")}</p>
            <dl className="ready-summary">
              <div><dt>{c("readyLanguage")}</dt><dd><span lang={AUTONYMS[choice].lang} dir={AUTONYMS[choice].dir}>{AUTONYMS[choice].autonym}</span></dd></div>
              <div><dt>{c("readyLesson")}</dt><dd>
                {!catalogReady ? <Skeleton className="ready-skeleton" />
                  : firstLesson ? <><span dir="auto">{firstLesson.title}</span>{firstLesson.duration ? <span className="ready-meta"> · {c("readyMinutes", { n: firstLesson.duration })}</span> : null}</>
                  : <span className="ready-meta">{c("readyNoLesson")}</span>}
              </dd></div>
            </dl>
            {catalogReady && catalog?.catalog?.offline && <p className="onboarding-note">{c("readyOffline")}</p>}
            {!user && <p className="onboarding-note">{c("readyGuestNote")}</p>}
          </>}
        </motion.section>
      </AnimatePresence>

      <div className="onboarding-footer">
        {failed && <FeedbackMessage tone="error" className="onboarding-error">{c("guestFailed")}</FeedbackMessage>}
        {starting && <p className="sr-only" role="status">{c("starting")}</p>}
        {step === "feedback" && <button type="button" className="onboarding-skip" onClick={() => go("ready")}>{c("skip")}</button>}
        {step === "ready"
          ? <Button className="onboarding-next" disabled={starting || !catalogReady}
              onClick={() => void enter(firstLesson ? `/lessons/${encodeURIComponent(firstLesson.id)}` : "/")}>
              {starting ? c("starting") : firstLesson ? c("startLesson") : c("goHome")}
              {!starting && <LuganiIcon name="arrow-right" className="entry-directional" />}
            </Button>
          : <Button className="onboarding-next" onClick={next} disabled={starting} aria-disabled={!choice && step === "language" ? true : undefined}>
              {starting ? c("starting") : path === "guest" ? c("startLearning") : c("continue")}
              {!starting && <LuganiIcon name="arrow-right" className="entry-directional" />}
            </Button>}
      </div>
    </div>
  </main>;
}
