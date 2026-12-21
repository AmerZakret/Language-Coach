import { useEffect, useMemo, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Link } from "react-router-dom";
import { Button } from "../ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "../ui/dialog";
import { Progress } from "../ui/progress";
import { LuganiIcon } from "../common/LuganiIcon";
import { useLanguage } from "../../context/LanguageContext";
import { useTheme } from "../../context/ThemeContext";
import { luganiMotion, settled, useLuganiMotion, useMediaQuery } from "../../design/motion";
import { playFeedback } from "../../utils/soundService";
import { newlyEarned } from "../../utils/progressInsights";
import type { MilestoneStatus } from "../../utils/progressInsights";
import { BADGE_ART, BADGE_PALETTES } from "./badgeArt";

export function MilestoneBadge({ art, earned, size = 64 }: { art: string; earned: boolean; size?: number }) {
  const { isDark } = useTheme();
  const badge = BADGE_ART[art];
  if (!badge) return null;
  const palette = BADGE_PALETTES[isDark ? "dark" : "light"][earned ? badge.family : "locked"];
  return <svg className="lugani-badge-art" viewBox="0 0 64 64" width={size} height={size} aria-hidden="true" focusable="false">
    <circle cx="32" cy="32" r="30" fill={palette.ring} />
    <circle cx="32" cy="32" r="26.5" fill={palette.bg} />
    {badge.shapes.map((shape, index) => shape.t === "c"
      ? <circle key={index} cx={shape.cx} cy={shape.cy} r={shape.r} fill={palette[shape.f]} />
      : shape.t === "r"
        ? <rect key={index} x={shape.x} y={shape.y} width={shape.w} height={shape.h} rx={shape.rx} fill={palette[shape.f]} />
        : <path key={index} d={shape.d} fill={palette[shape.f]} />)}
  </svg>;
}

function useMilestoneText() {
  const { t } = useLanguage();
  return (status: MilestoneStatus) => ({
    title: t(`pg_ms_${status.id}`),
    description: t(`pg_ms_${status.id}_desc`),
    state: t(status.state === "earned" ? "pg_earned" : status.state === "locked" ? "pg_locked" : "pg_unknown"),
  });
}

function MilestoneTile({ status, onOpen, compact = false }: { status: MilestoneStatus; onOpen: () => void; compact?: boolean }) {
  const text = useMilestoneText();
  const reduced = useLuganiMotion();
  const { title, description, state } = text(status);
  const earned = status.state === "earned";
  return <motion.button type="button" className="lugani-milestone" data-state={status.state} data-compact={compact}
    onClick={() => { playFeedback("select"); onOpen(); }} aria-haspopup="dialog"
    aria-label={`${title}. ${state}. ${description}`}
    whileHover={reduced ? undefined : { y: -2 }} whileTap={reduced ? undefined : { scale: .975 }}
    transition={reduced ? settled : luganiMotion.hover}>
    <span className="lugani-milestone-art">
      <MilestoneBadge art={status.art} earned={earned} size={compact ? 52 : 68} />
      {status.state === "locked" && <span className="lugani-milestone-lock"><LuganiIcon name="lock-simple" /></span>}
      {earned && <span className="lugani-milestone-check"><LuganiIcon name="check" /></span>}
    </span>
    <span className="lugani-milestone-copy">
      <strong>{title}</strong>
      {!compact && <span className="lugani-milestone-desc">{description}</span>}
      <MilestoneMeter status={status} />
    </span>
  </motion.button>;
}

function MilestoneMeter({ status }: { status: MilestoneStatus }) {
  const { t, language } = useLanguage();
  const number = new Intl.NumberFormat(language === "tr" ? "tr-TR" : "en-US");
  if (status.state === "earned") return <span className="lugani-milestone-state"><LuganiIcon name="check" />{t("pg_earned")}</span>;
  if (status.state === "unknown" || status.current === null) return <span className="lugani-milestone-state">{t("pg_unknown")}</span>;
  return <span className="lugani-milestone-meter">
    <Progress value={status.current} max={status.target} aria-hidden="true" />
    <span>{number.format(status.current)} / {number.format(status.target)}</span>
  </span>;
}

export function MilestoneDetail({ status, onClose }: { status: MilestoneStatus | undefined; onClose: () => void }) {
  const { t, language } = useLanguage();
  const text = useMilestoneText();
  const compact = useMediaQuery("(max-width: 640px)");
  const reduced = useLuganiMotion();
  // Keep the last milestone rendered while the dialog animates closed.
  const [shown, setShown] = useState(status);
  if (status && status !== shown) setShown(status);
  const number = new Intl.NumberFormat(language === "tr" ? "tr-TR" : "en-US");
  const info = shown && text(shown);
  return <Dialog open={!!status} onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent open={!!status} presentation={compact ? "sheet" : "dialog"} className="lugani-milestone-dialog">
      {shown && info && <>
        <div className="lugani-sheet-title">
          <span className="lugani-milestone-pill" data-state={shown.state}>{info.state}</span>
          <DialogClose asChild><Button variant="ghost" aria-label={t("close")}><LuganiIcon name="x" /></Button></DialogClose>
        </div>
        <motion.div className="lugani-milestone-hero" initial={reduced ? false : { scale: .9, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }} transition={reduced ? settled : luganiMotion.celebration}>
          <MilestoneBadge art={shown.art} earned={shown.state === "earned"} size={128} />
        </motion.div>
        <DialogTitle className="lugani-milestone-title">{info.title}</DialogTitle>
        <DialogDescription className="lugani-muted">{t("pg_how_to_earn")}: {info.description}</DialogDescription>
        <section className="lugani-milestone-progress" aria-label={t("pg_your_progress")}>
          {shown.state === "unknown" || shown.current === null ? <p>{t("pg_unknown_detail")}</p> : <>
            <div><span>{t("pg_your_progress")}</span>
              <strong>{number.format(Math.min(shown.current, shown.target))} / {number.format(shown.target)}</strong></div>
            <Progress value={Math.min(shown.current, shown.target)} max={shown.target}
              aria-label={`${info.title} ${t("pg_your_progress")}`} />
          </>}
        </section>
        <Button asChild variant={shown.state === "earned" ? "outline" : "default"}>
          <Link to={shown.action} onClick={() => playFeedback("select")}>
            {t(shown.action === "/flashcards" ? "pg_go_flashcards" : "pg_go_lessons")}
            <LuganiIcon name="arrow-right" className="lugani-directional" />
          </Link>
        </Button>
      </>}
    </DialogContent>
  </Dialog>;
}

type Filter = "all" | "earned" | "locked";

export function MilestoneCollection({ statuses }: { statuses: MilestoneStatus[] }) {
  const { t, language } = useLanguage();
  const [filter, setFilter] = useState<Filter>("all");
  const [open, setOpen] = useState<string>();
  const reduced = useLuganiMotion();
  const earned = statuses.filter(status => status.state === "earned").length;
  const visible = statuses.filter(status => filter === "all" || (filter === "earned"
    ? status.state === "earned" : status.state !== "earned"));
  const number = new Intl.NumberFormat(language === "tr" ? "tr-TR" : "en-US");
  return <section className="lugani-progress-card lugani-milestone-collection" aria-labelledby="milestones-title">
    <header className="lugani-progress-card-head">
      <div>
        <h2 id="milestones-title">{t("pg_milestones")}</h2>
        <p className="lugani-muted">{number.format(earned)} / {number.format(statuses.length)} · {t("pg_earned").toLocaleLowerCase(language)}</p>
      </div>
      <div className="lugani-segmented" role="group" aria-label={t("pg_filter")}>
        {(["all", "earned", "locked"] as const).map(item => <Button key={item} variant="plain" aria-pressed={filter === item}
          onClick={() => { setFilter(item); playFeedback("toggle"); }}>{t(`pg_filter_${item}`)}</Button>)}
      </div>
    </header>
    <motion.ul className="lugani-milestone-grid" layout={!reduced}>
      <AnimatePresence initial={false}>
        {visible.map(status => <motion.li key={status.id} layout={!reduced}
          initial={reduced ? false : { opacity: 0, scale: .96 }} animate={{ opacity: 1, scale: 1 }}
          exit={reduced ? undefined : { opacity: 0, scale: .96 }} transition={reduced ? settled : luganiMotion.component}>
          <MilestoneTile status={status} onOpen={() => setOpen(status.id)} />
        </motion.li>)}
      </AnimatePresence>
    </motion.ul>
    {visible.length === 0 && <p className="lugani-muted lugani-progress-empty-line">{t("pg_period_empty")}</p>}
    <MilestoneDetail status={statuses.find(status => status.id === open)} onClose={() => setOpen(undefined)} />
  </section>;
}

/** Overview preview: earned first, then the closest locked milestones. */
export function MilestonePreview({ statuses, onViewAll }: { statuses: MilestoneStatus[]; onViewAll: () => void }) {
  const { t } = useLanguage();
  const [open, setOpen] = useState<string>();
  const ordered = useMemo(() => [...statuses].sort((a, b) => rank(a) - rank(b)).slice(0, 4), [statuses]);
  return <section className="lugani-progress-card lugani-milestone-preview" aria-labelledby="milestone-preview-title">
    <header className="lugani-progress-card-head">
      <h2 id="milestone-preview-title"><LuganiIcon name="trophy" />{t("pg_milestones")}</h2>
      <Button variant="plain" className="lugani-text-link" onClick={onViewAll}>
        {t("pg_view_all")}<LuganiIcon name="arrow-right" className="lugani-directional" />
      </Button>
    </header>
    <ul className="lugani-milestone-row">
      {ordered.map(status => <li key={status.id}><MilestoneTile compact status={status} onOpen={() => setOpen(status.id)} /></li>)}
    </ul>
    <MilestoneDetail status={statuses.find(status => status.id === open)} onClose={() => setOpen(undefined)} />
  </section>;
}

function rank(status: MilestoneStatus) {
  if (status.state === "earned") return 0;
  if (status.state === "unknown" || status.current === null) return 3;
  return 1 + (1 - Math.min(1, status.current / status.target));
}

const seenKey = (owner: string, language: string) => `lugani_progress_milestones_v1:${owner}:${language}`;

function readSeen(key: string): string[] | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
    return Array.isArray(value) && value.every(item => typeof item === "string") ? value : null;
  } catch {
    return null;
  }
}

/**
 * Short, once-only acknowledgement for milestones that became true since the
 * learner last saw this owner/language. `confirmed` must only be true when the
 * inputs came from the account (not a cache) with nothing waiting to sync.
 */
export function MilestoneCelebration({ statuses, owner, language, confirmed }:
  { statuses: MilestoneStatus[]; owner: string; language: string; confirmed: boolean }) {
  const { t } = useLanguage();
  const reduced = useLuganiMotion();
  const text = useMilestoneText();
  const scope = seenKey(owner, language);
  const [toast, setToast] = useState<{ scope: string; status: MilestoneStatus }>();
  // A toast belongs to the owner/language it was raised for.
  const fresh = toast?.scope === scope ? toast.status : undefined;
  useEffect(() => {
    if (!confirmed) return;
    const { celebrate, baseline } = newlyEarned(statuses, readSeen(scope));
    if (!baseline) return;
    try { localStorage.setItem(scope, JSON.stringify(baseline)); } catch { return; }
    const first = statuses.find(status => status.id === celebrate[0]);
    if (!first) return;
    // A short beat after the page settles, then a single acknowledgement.
    const show = window.setTimeout(() => {
      setToast({ scope, status: first });
      playFeedback("achievement");
    }, 320);
    const hide = window.setTimeout(() => setToast(undefined), 4800);
    return () => { window.clearTimeout(show); window.clearTimeout(hide); };
  }, [confirmed, scope, statuses]);

  return <div className="lugani-milestone-toast-region" role="status" aria-live="polite">
    <AnimatePresence>
      {fresh && <motion.div className="lugani-milestone-toast" key={fresh.id}
        initial={reduced ? false : { opacity: 0, y: 14, scale: .97 }} animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={reduced ? { opacity: 0 } : { opacity: 0, y: 8 }} transition={reduced ? settled : luganiMotion.celebration}>
        <MilestoneBadge art={fresh.art} earned size={44} />
        <div><strong>{t("pg_new_milestone")}</strong><span>{text(fresh).title}</span></div>
        <Button variant="ghost" aria-label={t("close")} onClick={() => setToast(undefined)}><LuganiIcon name="x" /></Button>
      </motion.div>}
    </AnimatePresence>
  </div>;
}
