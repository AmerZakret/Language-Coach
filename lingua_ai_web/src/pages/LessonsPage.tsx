import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowRight, BookOpen, CheckCircle2, Lock, MessageCircle, Pencil } from "lucide-react";
import { useAuth } from "../context/AuthContext";
import { useTargetLanguage } from "../context/TargetLanguageContext";
import { useProgress } from "../context/ProgressContext";
import { useLanguage } from "../context/LanguageContext";
import { loadLessonCatalog } from "../utils/lessonCatalog";
import type { LessonCatalog } from "../utils/lessonCatalog";
import { isLessonLocked, lessonLevel } from "../utils/lessonLock";
import { checkpointTime } from "../utils/lessonCheckpoint";
import { getUserProgressKey } from "../utils/userKey";

const levelLabels: Record<string, string> = {
  Beginner: "beginner",
  Elementary: "elementary",
  "Pre-Intermediate": "pre_intermediate",
  Intermediate: "intermediate",
  "Upper-Intermediate": "upper_intermediate",
  Advanced: "advanced",
};

export function LessonsPage() {
  const { user, isGuest, token } = useAuth();
  const { targetLanguage } = useTargetLanguage();
  const { progress } = useProgress();
  const { t } = useLanguage();
  const [loaded, setLoaded] = useState<{ language: string; catalog: LessonCatalog }>();

  useEffect(() => {
    let active = true;
    void loadLessonCatalog(targetLanguage).then(catalog => {
      if (active) setLoaded({ language: targetLanguage, catalog });
    });
    return () => { active = false; };
  }, [targetLanguage]);

  const catalog = loaded?.language === targetLanguage ? loaded.catalog : undefined;
  const lessons = catalog?.lessons ?? [];
  const completed = lessons.filter(l => progress.completedLessonIds.includes(l.id)).length;
  const owner = getUserProgressKey(user, isGuest, token);
  const eligible = lessons.filter(lesson => !progress.completedLessonIds.includes(lesson.id)
    && !isLessonLocked(lesson, lessons, progress.completedLessonIds));
  const current = eligible.map(lesson => ({ id: lesson.id, time: checkpointTime(owner, lesson) }))
    .filter(item => item.time > 0).sort((a, b) => b.time - a.time)[0]?.id ?? eligible[0]?.id;
  const groups = new Map<string, typeof lessons>();
  for (const lesson of lessons) {
    const level = lessonLevel(lesson);
    const group = groups.get(level) ?? [];
    group.push(lesson);
    groups.set(level, group);
  }

  return (
    <section className="lugani-reading lugani-catalog">
      <h1>{t("lessons")}</h1>
      <p className="lugani-muted mt-2">{t("lang_" + targetLanguage.toLowerCase())}
        {catalog && ` · ${completed} ${t("of")} ${lessons.length} ${t("lessons_completed_of")}`}
      </p>
      {catalog?.offline && <p className="lugani-muted" role="status">{t("offline_catalog")}</p>}
      {!catalog && <p role="status" className="mt-6">{t("loading")}</p>}
      {catalog && !lessons.length && <p role="status" className="mt-6">{t("no_lessons_title")}</p>}
      {[...Object.keys(levelLabels), ...[...groups.keys()].filter(level => !(level in levelLabels))].map(level => {
        const group = groups.get(level);
        if (!group?.length) return null;
        return (
          <section key={level} className="mt-7">
            <h2>{levelLabels[level] ? t(levelLabels[level]) : level}</h2>
            <ul className="lugani-catalog-list">
              {group.map(lesson => {
                const complete = progress.completedLessonIds.includes(lesson.id);
                const locked = isLessonLocked(lesson, lessons, progress.completedLessonIds);
                const time = !locked && !complete ? checkpointTime(owner, lesson) : 0;
                const Icon = /conversation|speaking/i.test(lesson.category) ? MessageCircle
                  : /grammar|writing/i.test(lesson.category) ? Pencil : BookOpen;
                const StateIcon = locked ? Lock : complete ? CheckCircle2 : ArrowRight;
                const details = <>
                  <div className="lugani-card-top">
                    <span className="lugani-topic-icon"><Icon size={20} aria-hidden="true" /></span>
                    <span>{lesson.category}</span>
                  </div>
                  <div>
                    <h3 dir="auto">{lesson.title}</h3>
                    <p className="lugani-muted">{lesson.duration} {t("min")} <span aria-hidden="true">·</span> {lesson.xpReward} XP</p>
                  </div>
                  <span className="lugani-card-state"><span>{t(locked ? "locked" : complete ? "completed" : time ? "continue_lesson" : "start_lesson")}</span>
                    <StateIcon className="lugani-cue" size={18} aria-hidden="true" /></span>
                </>;
                return (
                  <li key={lesson.id} className="lugani-catalog-row" data-current={lesson.id === current} data-locked={locked}>
                    {locked ? <div className="lugani-catalog-entry">{details}</div>
                      : <Link className="lugani-catalog-entry" to={`/lessons/${encodeURIComponent(lesson.id)}`}>{details}</Link>}
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </section>
  );
}
