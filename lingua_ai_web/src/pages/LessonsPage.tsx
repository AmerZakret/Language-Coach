import { useEffect, useState } from "react";
import { motion } from "motion/react";
import { Accordion, AccordionContent, AccordionHeader, AccordionItem, AccordionTrigger } from "../components/ui/accordion";
import { Button } from "../components/ui/button";
import { Progress } from "../components/ui/progress";
import { Skeleton } from "../components/ui/skeleton";
import { luganiMotion, settled, useLuganiMotion } from "../design/motion";
import { Link } from "react-router-dom";
import { useAuth } from "../context/AuthContext";
import { useTargetLanguage } from "../context/TargetLanguageContext";
import { useProgress } from "../context/ProgressContext";
import { useLanguage } from "../context/LanguageContext";
import { loadLessonCatalog } from "../utils/lessonCatalog";
import type { LessonCatalog } from "../utils/lessonCatalog";
import { isLessonLocked, lessonLevel, lessonLevels } from "../utils/lessonLock";
import { checkpointProgress, checkpointTime } from "../utils/lessonCheckpoint";
import { getUserProgressKey } from "../utils/userKey";
import { artUrl, lessonArt, nextLearningLesson } from "../utils/learningOverview";
import { LuganiIcon } from "../components/common/LuganiIcon";
import { playFeedback } from "../utils/soundService";
import { ManagedCourses } from "../components/learning/ManagedCourses";

const levelLabels: Record<string, string> = {
  Beginner: "beginner", Elementary: "elementary", "Pre-Intermediate": "pre_intermediate",
  Intermediate: "intermediate", "Upper-Intermediate": "upper_intermediate", Advanced: "advanced",
};

export function LessonsPage() {
  const { user, isGuest, token } = useAuth();
  const { targetLanguage } = useTargetLanguage();
  const { progress } = useProgress();
  const { t } = useLanguage();
  const reduced = useLuganiMotion();
  const [loaded, setLoaded] = useState<{ language: string; catalog: LessonCatalog }>();
  const [disclosures, setDisclosures] = useState<Record<string, boolean>>({});
  const owner = getUserProgressKey(user, isGuest, token);

  useEffect(() => {
    let active = true;
    void loadLessonCatalog(targetLanguage).then(catalog => {
      if (active) setLoaded({ language: targetLanguage, catalog });
    });
    return () => { active = false; };
  }, [targetLanguage]);

  const catalog = loaded?.language === targetLanguage ? loaded.catalog : undefined;
  const lessons = catalog?.lessons ?? [];
  const completed = progress.completedLessonIds;
  const completedCount = lessons.filter(lesson => completed.includes(lesson.id)).length;
  const { next } = nextLearningLesson(lessons, completed, owner);
  const currentLevel = next ? lessonLevel(next) : undefined;
  const groups = new Map<string, typeof lessons>();
  for (const lesson of lessons) {
    const level = lessonLevel(lesson);
    const group = groups.get(level) ?? [];
    group.push(lesson);
    groups.set(level, group);
  }
  const levels = [...lessonLevels, ...[...groups.keys()].filter(level => !levelLabels[level])].filter(level => groups.has(level));

  const placementForLevel = (level: string) => groups.get(level)?.find(lesson => lesson.curriculum)?.curriculum;
  const keyForLevel = (level: string) => {
    const placement = placementForLevel(level);
    return JSON.stringify([owner, placement?.courseId ?? targetLanguage, placement?.unitId ?? level]);
  };
  const openLevels = levels.filter(level => disclosures[keyForLevel(level)] ?? level === (currentLevel ?? levels[0]));

  return <section className="lugani-overview lugani-catalog">
    <div className="lugani-overview-title">
      <h1>{t("lessons")}</h1>
      <p>{t("lang_" + targetLanguage.toLowerCase())}{catalog && ` · ${completedCount} ${t("of")} ${lessons.length} ${t("lessons_completed_of")}`}</p>
    </div>
    <ManagedCourses key={owner + ":" + targetLanguage} />
    {catalog?.offline && <p className="lugani-muted" role="status">{t("offline_catalog")}</p>}
    {!catalog && <div role="status">{t("loading")}<Skeleton className="lugani-unit-placeholder" /></div>}
    {catalog && !lessons.length && <p role="status">{t("no_lessons_title")}</p>}
    <Accordion dir={document.documentElement.dir === "rtl" ? "rtl" : "ltr"} type="multiple" className="lugani-units" value={openLevels}
      onValueChange={opened => {
        setDisclosures(previous => ({
          ...previous,
          ...Object.fromEntries(levels.filter(level => opened.includes(level) !== openLevels.includes(level))
            .map(level => [keyForLevel(level), opened.includes(level)])),
        }));
        playFeedback("toggle");
      }}>
      {levels.map((level, index) => {
        const group = groups.get(level)!;
        const count = group.filter(lesson => completed.includes(lesson.id)).length;
        const complete = count === group.length;
        const locked = group.every(lesson => isLessonLocked(lesson, lessons, completed));
        const knownIndex = lessonLevels.indexOf(level);
        const key = keyForLevel(level);
        const open = openLevels.includes(level);
        const placement = placementForLevel(level);
        const unitTitle = levelLabels[level] ? t(levelLabels[level]) : level;
        const visualLesson = group.find(lesson => lesson.id === next?.id) ?? group[0];
        const countText = `${count} ${t("of")} ${group.length} ${t("lessons_completed_of")}`;
        const prior = lessonLevels.slice(0, knownIndex).find(candidate => {
          const required = groups.get(candidate) ?? [];
          return !required.length || required.some(lesson => !completed.includes(lesson.id));
        });
        const requirement = prior && groups.has(prior)
          ? t("unlock_previous").replace("{unit}", () => t(levelLabels[prior])) : t("unlock_earlier_lessons");
        return <AccordionItem key={key} value={level} className="lugani-unit" data-curriculum-unit={placement?.unitId} data-open={open} data-state={complete ? "done" : locked ? "locked" : "active"}>
          <AccordionHeader asChild><h2 className="lugani-unit-heading">
            <AccordionTrigger className="lugani-unit-toggle">
              <img src={artUrl(complete ? "trophy" : lessonArt(visualLesson))} alt="" />
              <span className="lugani-unit-copy"><span className="lugani-unit-number">{t("unit_number").replace("{number}", String(knownIndex < 0 ? index + 1 : knownIndex + 1))}</span>
                <strong>{unitTitle}</strong></span>
              <span className="lugani-unit-status">
                {(complete || locked) && <span><LuganiIcon name={complete ? "check" : "lock-simple"} />{t(complete ? "completed" : "locked")}</span>}
                <span>{countText}</span>
              </span>
              <motion.span aria-hidden="true" className="lugani-unit-caret lugani-motion-icon"
                initial={false} animate={{ rotate: open ? 180 : 0 }}
                transition={reduced ? settled : luganiMotion.component}><LuganiIcon name="caret-down" /></motion.span>
            </AccordionTrigger>
          </h2></AccordionHeader>
          <AccordionContent open={open}>
            <div className="lugani-unit-rows">
              {locked && <p className="lugani-lock-note"><LuganiIcon name="lock-simple" />{requirement}</p>}
              <ol className="lugani-path">
                {group.map(lesson => {
                  const done = completed.includes(lesson.id);
                  const gated = isLessonLocked(lesson, lessons, completed);
                  const inProgress = !gated && !done && checkpointTime(owner, lesson) > 0;
                  const current = lesson.id === next?.id;
                  const percent = inProgress ? checkpointProgress(owner, lesson) : 0;
                  return <li key={lesson.id} data-current={current} data-done={done} data-locked={gated}>
                    <span className="lugani-path-node"><LuganiIcon name={gated ? "lock-simple" : done ? "check" : "play"} /></span>
                    <div className="lugani-path-row">
                      <div><h3 dir="auto">{lesson.title}</h3>
                        {inProgress && <div className="lugani-progress-line">
                          <Progress value={percent} aria-label={t("lesson_progress")} /><span>{percent}%</span>
                        </div>}
                      </div>
                      {gated ? <span className="lugani-path-locked"><LuganiIcon name="lock-simple" />{t("locked")}</span>
                        : <Button asChild variant={current ? "default" : "outline"}><Link
                          onClick={() => playFeedback("select")} to={`/lessons/${encodeURIComponent(lesson.id)}`}
                          aria-label={`${t(done ? "review_lesson" : inProgress ? "continue_lesson" : "start_lesson")} ${lesson.title}`}>
                          {t(done ? "review_lesson" : inProgress ? "continue_lesson" : "start_lesson")}
                          {current && <LuganiIcon name="arrow-right" className="lugani-directional" />}
                        </Link></Button>}
                    </div>
                  </li>;
                })}
              </ol>
              {placement?.checkpoint === "unavailable" && placement.skipTest === "unavailable" &&
                <p className="lugani-muted lugani-lock-note">{t("legacy_assessments_unavailable")}</p>}
            </div>
          </AccordionContent>
        </AccordionItem>;
      })}
    </Accordion>
  </section>;
}
