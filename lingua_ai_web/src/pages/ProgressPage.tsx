import { useEffect, useMemo, useRef } from "react";
import type { ReactNode } from "react";
import { animate, motion } from "motion/react";
import { Link, useSearchParams } from "react-router-dom";
import { Button } from "../components/ui/button";
import { Card } from "../components/ui/card";
import { Progress } from "../components/ui/progress";
import { Skeleton } from "../components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../components/ui/tabs";
import { Tooltip } from "../components/ui/tooltip";
import { LuganiIcon } from "../components/common/LuganiIcon";
import type { LuganiIconName } from "../components/common/LuganiIcon";
import { ActivityChart } from "../components/progress/ActivityChart";
import { ActivityHeatmap } from "../components/progress/ActivityHeatmap";
import { MilestoneCelebration, MilestoneCollection, MilestonePreview } from "../components/progress/ProgressAchievements";
import { useProgressData } from "../components/progress/useProgressData";
import { useProgressMilestones } from "../components/progress/useProgressMilestones";
import { activityUrl } from "../api/learningApi";
import type { Course } from "../api/learningApi";
import { useAuth } from "../context/AuthContext";
import { useLanguage } from "../context/LanguageContext";
import { useProgress } from "../context/ProgressContext";
import { useTargetLanguage } from "../context/TargetLanguageContext";
import { luganiMotion, settled, useLuganiMotion } from "../design/motion";
import { getProgressToNextLevel } from "../utils/levelUtils";
import { nextLearningLesson } from "../utils/learningOverview";
import { learningDays, personalRecords, weekConsistency } from "../utils/progressInsights";
import type { ActivityIndex } from "../utils/progressInsights";
import { playFeedback } from "../utils/soundService";
import { getUserProgressKey } from "../utils/userKey";
import "../lugani-progress.css";

type Tab = "overview" | "activity" | "achievements";
const TABS: readonly Tab[] = ["overview", "activity", "achievements"];

export function ProgressPage() {
  const { t, language } = useLanguage();
  const { isGuest } = useAuth();
  const { targetLanguage } = useTargetLanguage();
  const { progress, progressError, reloadProgress } = useProgress();
  const { owner, cards, courses, lessons } = useProgressData();
  const [params, setParams] = useSearchParams();
  const tab: Tab = TABS.includes(params.get("tab") as Tab) ? params.get("tab") as Tab : "overview";
  const select = (next: string) => {
    playFeedback("select");
    setParams(next === "overview" ? {} : { tab: next }, { replace: true });
  };
  const languageName = t("lang_" + targetLanguage.toLowerCase());

  const { index, statuses } = useProgressMilestones(progress, cards, courses);
  const datedLessons = progress.lessonCompletionDates ? Object.keys(progress.lessonCompletionDates) : null;
  // Completions queued offline have no server date yet; they are counted, not charted.
  const pendingLessons = datedLessons ? progress.completedLessonIds.filter(id => !datedLessons.includes(id)).length : 0;
  const courseList = courses.status === "ready" ? courses.data : null;
  const confirmed = progress.available === true && !progressError && pendingLessons === 0
    && cards.status === "ready" && cards.origin === "server" && courses.status === "ready" && courses.origin === "server";
  const newLearner = progress.completedLessonIds.length === 0 && (cards.status !== "ready" || cards.data.length === 0);

  return <section className="lugani-progress-page" aria-labelledby="progress-title">
    <header className="lugani-progress-header">
      <div>
        <h1 id="progress-title">{t("progress")}</h1>
        <p>{t("pg_subtitle").replace("{language}", languageName)}</p>
      </div>
      <span className="lugani-progress-language"><LuganiIcon name="globe" />{languageName}</span>
    </header>
    {progressError && <div className="lugani-progress-alert" role="status">
      <p>{t("pg_error")}</p>
      {!progressError.terminal && <Button variant="outline" onClick={() => { playFeedback("tap"); void reloadProgress(); }}>{t("retry")}</Button>}
    </div>}
    {isGuest && <p className="lugani-progress-note lugani-progress-guest">{t("pg_guest")}</p>}
    <Tabs value={tab} onValueChange={select}>
      <TabsList aria-label={t("pg_sections")}>
        {TABS.map(item => <TabsTrigger key={item} value={item}>{t(`pg_tab_${item}`)}</TabsTrigger>)}
      </TabsList>
      <TabsContent value="overview">
        {newLearner && <NewLearner />}
        <KeyStats pending={pendingLessons} words={cards} index={index} />
        <div className="lugani-progress-grid">
          <ActivityChart index={index} />
          <StreakCard index={index} />
          <Journey courses={courses.status === "loading" ? undefined : courseList ?? []} catalog={lessons} />
          <MilestonePreview statuses={statuses} onViewAll={() => select("achievements")} />
        </div>
      </TabsContent>
      <TabsContent value="activity">
        <div className="lugani-progress-stack">
          {index.lessons === null && index.reviews === null
            ? <Card className="lugani-progress-card"><h2>{t("pg_heatmap")}</h2><p className="lugani-progress-note">{t("pg_lessons_unavailable")}</p></Card>
            : <ActivityHeatmap index={index} languageName={languageName} />}
          <div className="lugani-progress-pair">
            <WeekCard index={index} />
            <Records index={index} language={language} />
          </div>
        </div>
      </TabsContent>
      <TabsContent value="achievements">
        <p className="lugani-progress-note">{t("pg_milestones_note").replace("{language}", languageName)}</p>
        <MilestoneCollection statuses={statuses} />
      </TabsContent>
    </Tabs>
    <MilestoneCelebration statuses={statuses} owner={owner} language={targetLanguage} confirmed={confirmed} />
  </section>;
}

function useNumber() {
  const { language } = useLanguage();
  return useMemo(() => new Intl.NumberFormat(language === "tr" ? "tr-TR" : "en-US"), [language]);
}

/** Counts up once when first shown; later changes settle without replaying. */
function CountUp({ value }: { value: number }) {
  const number = useNumber();
  const reduced = useLuganiMotion();
  const node = useRef<HTMLSpanElement>(null);
  const played = useRef(false);
  useEffect(() => {
    const element = node.current;
    if (!element) return;
    if (reduced || played.current || value === 0) {
      element.textContent = number.format(value);
      played.current = true;
      return;
    }
    played.current = true;
    const controls = animate(0, value, { duration: .5, ease: [0.22, 0.72, 0.2, 1],
      onUpdate: latest => { element.textContent = number.format(Math.round(latest)); } });
    return () => controls.stop();
  }, [value, reduced, number]);
  return <span ref={node}>{number.format(value)}</span>;
}

function Stat({ icon, label, value, children, tone }:
  { icon: LuganiIconName; label: string; value: number | null; children?: ReactNode; tone: string }) {
  const { t } = useLanguage();
  return <div className="lugani-stat" data-tone={tone}>
    <span className="lugani-stat-icon"><LuganiIcon name={icon} /></span>
    <div>
      <p className="lugani-stat-label">{label}</p>
      <p className="lugani-stat-value">{value === null ? <span className="lugani-stat-missing">{t("pg_unavailable")}</span> : <CountUp value={value} />}</p>
      {children}
    </div>
  </div>;
}

function KeyStats({ pending, words, index }: { pending: number; words: ReturnType<typeof useProgressData>["cards"]; index: ActivityIndex }) {
  const { t } = useLanguage();
  const { progress } = useProgress();
  const number = useNumber();
  const reduced = useLuganiMotion();
  const level = progress.available ? getProgressToNextLevel(progress.totalXp) : null;
  const levelName = (name: string) => t(name.toLowerCase().replace("-", "_"));
  const reviewed = words.status === "ready" ? words.data.filter(card => (card.reviewCount ?? 0) > 0).length : null;
  const days = learningDays(index);
  return <motion.div className="lugani-stats" initial={reduced ? false : { opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }}
    transition={reduced ? settled : luganiMotion.page}>
    <div className="lugani-stat lugani-stat-xp" data-tone="xp">
      <span className="lugani-stat-icon"><LuganiIcon name="lightning" /></span>
      <div>
        <p className="lugani-stat-label">{t("total_xp")}</p>
        <p className="lugani-stat-value">{level ? <CountUp value={progress.totalXp} /> : <span className="lugani-stat-missing">{t("pg_unavailable")}</span>}</p>
        {level && <>
          <p className="lugani-stat-hint"><Tooltip label={t("pg_xp_note")}><span tabIndex={0} className="lugani-stat-level">
            {t("pg_xp_level")}: {levelName(level.currentLevel)}</span></Tooltip></p>
          <Progress value={level.progress} aria-label={t("pg_xp_level")} />
          <p className="lugani-stat-hint">{level.xpRemaining ? t("pg_xp_to_next").replace("{n}", number.format(level.xpRemaining)).replace("{level}", levelName(level.nextLevel)) : t("pg_xp_max")}</p>
        </>}
      </div>
    </div>
    <Stat icon="book-open" tone="lessons" label={t("pg_lessons_done")} value={progress.available || progress.completedLessonIds.length ? progress.completedLessonIds.length : null}>
      {pending > 0 && <p className="lugani-stat-hint">{t("pg_lessons_pending").replace("{n}", number.format(pending))}</p>}
    </Stat>
    <Stat icon="cards" tone="words" label={t("pg_saved_words")} value={words.status === "ready" ? words.data.length : null}>
      {words.status === "loading" && <Skeleton className="lugani-stat-skeleton" />}
      {reviewed !== null && <p className="lugani-stat-hint">{t("pg_words_reviewed").replace("{n}", number.format(reviewed))}</p>}
    </Stat>
    <Stat icon="check" tone="days" label={t("pg_record_days")} value={days} />
  </motion.div>;
}

function Flame({ lit }: { lit: boolean }) {
  return <svg className="lugani-flame" viewBox="0 0 64 64" aria-hidden="true" data-lit={lit}>
    <path className="lugani-flame-outer" d="M32 6 Q36 17 44 23 Q53 31 52 41 Q50 56 32 58 Q14 56 12 41 Q11 32 18 25 Q19 33 25 35 Q21 19 32 6 Z" />
    <path className="lugani-flame-inner" d="M32 30 Q35 37 40 40 Q44 44 42 49 Q39 55 32 55 Q25 55 22 49 Q20 44 25 40 Q31 37 32 30 Z" />
    <path className="lugani-flame-core" d="M32 42 Q34 46 36 48 Q37 52 32 53 Q27 52 28 48 Q30 46 32 42 Z" />
  </svg>;
}

function StreakCard({ index }: { index: ActivityIndex }) {
  const { t } = useLanguage();
  const { progress } = useProgress();
  const reduced = useLuganiMotion();
  const number = useNumber();
  const week = weekConsistency(index);
  const today = week ? (index.lessons!.get(week[6].key) ?? 0) : null;
  const done = today !== null && today > 0;
  const circumference = 2 * Math.PI * 26;
  return <section className="lugani-progress-card lugani-streak-card" aria-labelledby="streak-title">
    <header className="lugani-progress-card-head">
      <h2 id="streak-title"><LuganiIcon name="target" />{t("daily_goal")}</h2>
      {today !== null && <strong className="lugani-goal-count">{done ? 1 : 0} / 1</strong>}
    </header>
    <div className="lugani-streak-hero">
      <div className="lugani-goal-ring" role="img" aria-label={`${t("daily_goal")}: ${done ? t("daily_complete") : t("daily_one_lesson")}`}>
        <svg viewBox="0 0 64 64" aria-hidden="true">
          <circle className="lugani-goal-track" cx="32" cy="32" r="26" />
          <motion.circle className="lugani-goal-fill" cx="32" cy="32" r="26" strokeDasharray={circumference}
            initial={reduced ? false : { strokeDashoffset: circumference }}
            animate={{ strokeDashoffset: done ? 0 : circumference }}
            transition={reduced ? settled : { duration: .55, ease: [0.22, 0.72, 0.2, 1] }} />
        </svg>
        <Flame lit={progress.available === true && progress.streak > 0} />
      </div>
      <div>
        {progress.available
          ? <p className="lugani-streak-value">{progress.streak > 0
            ? t("pg_streak_days").replace("{n}", number.format(progress.streak)) : t("pg_streak_start")}</p>
          : <p className="lugani-streak-value">{t("pg_unavailable")}</p>}
        <p className="lugani-muted">{today === null ? t("daily_unavailable") : t(done ? "daily_complete" : "daily_one_lesson")}</p>
      </div>
    </div>
    {week && <WeekDots week={week} />}
    <p className="lugani-progress-fine">{t("pg_streak_note")}</p>
    {!done && <Button asChild><Link to="/lessons" onClick={() => playFeedback("select")}>{t("pg_continue")}
      <LuganiIcon name="arrow-right" className="lugani-directional" /></Link></Button>}
  </section>;
}

function WeekDots({ week }: { week: NonNullable<ReturnType<typeof weekConsistency>> }) {
  const { t, language } = useLanguage();
  const locale = language === "tr" ? "tr-TR" : "en-US";
  return <ol className="lugani-week" aria-label={t("pg_week")}>
    {week.map((day, n) => <li key={day.key} data-done={day.done} data-today={n === 6 || undefined}
      aria-label={`${day.date.toLocaleDateString(locale, { weekday: "long", day: "numeric", month: "long" })}: ${t(day.done ? "pg_day_done" : "pg_day_none")}`}>
      <span aria-hidden="true">{day.done ? <LuganiIcon name="check" /> : null}</span>
      <small aria-hidden="true">{day.date.toLocaleDateString(locale, { weekday: "narrow" })}</small>
    </li>)}
  </ol>;
}

function WeekCard({ index }: { index: ActivityIndex }) {
  const { t } = useLanguage();
  const number = useNumber();
  const week = weekConsistency(index);
  return <section className="lugani-progress-card" aria-labelledby="week-title">
    <h2 id="week-title">{t("pg_week")}</h2>
    {week ? <>
      <p className="lugani-week-count">{t("pg_week_count").replace("{n}", number.format(week.filter(day => day.done).length))}</p>
      <WeekDots week={week} />
    </> : <p className="lugani-progress-note">{t("pg_lessons_unavailable")}</p>}
  </section>;
}

function Records({ index, language }: { index: ActivityIndex; language: string }) {
  const { t } = useLanguage();
  const number = useNumber();
  const records = personalRecords(index);
  const locale = language === "tr" ? "tr-TR" : "en-US";
  const date = (key: string) => new Date(`${key}T12:00:00`).toLocaleDateString(locale, { day: "numeric", month: "long", year: "numeric" });
  const rows = [
    records.bestLessonDay && { label: t("pg_record_lesson_day"), value: `${number.format(records.bestLessonDay.count)} ${t(records.bestLessonDay.count === 1 ? "pg_unit_lesson" : "pg_unit_lessons")}`, date: date(records.bestLessonDay.key), icon: "book-open" as const },
    records.bestReviewDay && { label: t("pg_record_review_day"), value: `${number.format(records.bestReviewDay.count)} ${t(records.bestReviewDay.count === 1 ? "pg_unit_review" : "pg_unit_reviews")}`, date: date(records.bestReviewDay.key), icon: "cards" as const },
  ].filter(Boolean) as { label: string; value: string; date: string; icon: LuganiIconName }[];
  return <section className="lugani-progress-card" aria-labelledby="records-title">
    <h2 id="records-title"><LuganiIcon name="trophy" />{t("pg_records")}</h2>
    {rows.length ? <dl className="lugani-records">{rows.map(row => <div key={row.label}>
      <dt><LuganiIcon name={row.icon} />{row.label}</dt>
      <dd><strong>{row.value}</strong><span>{row.date}</span></dd>
    </div>)}</dl> : <p className="lugani-progress-note">{t("pg_new_body")}</p>}
  </section>;
}

function Journey({ courses, catalog }: { courses: Course[] | undefined; catalog: ReturnType<typeof useProgressData>["lessons"] }) {
  const { t, language } = useLanguage();
  const { user, isGuest, token } = useAuth();
  const { progress } = useProgress();
  const number = useNumber();
  const display = (value: { en: string; tr?: string }) => language === "tr" ? value.tr ?? value.en : value.en;
  const course = courses?.find(item => item.enrolled && !item.passed && item.next) ?? courses?.find(item => item.enrolled);
  const lessons = catalog.status === "ready" ? catalog.data.lessons : [];
  const completed = progress.completedLessonIds;
  const { next } = nextLearningLesson(lessons, completed, getUserProgressKey(user, isGuest, token));
  const doneInCatalog = lessons.filter(lesson => completed.includes(lesson.id)).length;
  const unit = course?.units.find(item => item.id === course.next?.unitId);
  const required = unit?.lessons.filter(lesson => lesson.required) ?? [];
  const passedUnits = course?.units.filter(item => item.passedVia).length ?? 0;
  const nextLesson = unit?.lessons.find(lesson => lesson.id === course?.next?.lessonId);
  const continueTo = course?.next ? activityUrl(course.id, course.next.unitId, "lesson", course.next.lessonId)
    : next ? `/lessons/${encodeURIComponent(next.id)}` : "/lessons";
  const loading = courses === undefined || catalog.status === "loading";

  return <section className="lugani-progress-card lugani-journey" aria-labelledby="journey-title">
    <h2 id="journey-title"><LuganiIcon name="book-open" />{t("pg_journey")}</h2>
    {loading && <><Skeleton className="lugani-loading-line" /><Skeleton className="lugani-loading-line" /></>}
    {course && <div className="lugani-journey-course">
      <div className="lugani-journey-row">
        <strong dir="auto">{display(course.title)}</strong>
        {course.passed && <span className="lugani-milestone-pill" data-state="earned"><LuganiIcon name="check" />{t("pg_course_passed")}</span>}
      </div>
      <Progress value={passedUnits} max={Math.max(1, course.units.length)} aria-label={display(course.title)} />
      <p className="lugani-muted">{t("pg_units_passed").replace("{done}", number.format(passedUnits)).replace("{total}", number.format(course.units.length))}</p>
      {unit && <p className="lugani-muted">{display(unit.title)} · {t("pg_required_progress")
        .replace("{done}", number.format(required.filter(lesson => lesson.passed).length)).replace("{total}", number.format(required.length))}</p>}
    </div>}
    {!loading && lessons.length > 0 && <div className="lugani-journey-course">
      <div className="lugani-journey-row"><strong>{t("lessons")}</strong>
        <span className="lugani-muted">{t("pg_lessons_progress").replace("{done}", number.format(doneInCatalog)).replace("{total}", number.format(lessons.length))}</span></div>
      <Progress value={doneInCatalog} max={lessons.length} aria-label={t("lessons")} />
    </div>}
    {!loading && <div className="lugani-journey-next">
      {(nextLesson || next) ? <p><span className="lugani-muted">{t("pg_up_next")}</span>
        <strong dir="auto">{nextLesson ? display(nextLesson.title) : next!.title}</strong></p>
        : <p className="lugani-muted">{completed.length ? t("pg_journey_complete") : t("pg_journey_start")}</p>}
      <Button asChild variant={nextLesson || next ? "default" : "outline"}>
        <Link to={continueTo} onClick={() => playFeedback("select")}>{t(nextLesson || next ? "pg_continue" : "lessons")}
          <LuganiIcon name="arrow-right" className="lugani-directional" /></Link>
      </Button>
    </div>}
  </section>;
}

function NewLearner() {
  const { t } = useLanguage();
  return <Card className="lugani-progress-welcome">
    <img src="/assets/lugani/art/trophy.webp" alt="" />
    <div><h2>{t("pg_new_title")}</h2><p className="lugani-muted">{t("pg_new_body")}</p></div>
  </Card>;
}
