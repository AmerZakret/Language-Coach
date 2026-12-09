import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { BookOpen, CheckCircle2, ChevronRight, Lock } from "lucide-react";
import { useTargetLanguage } from "../context/TargetLanguageContext";
import { useProgress } from "../context/ProgressContext";
import { useLanguage } from "../context/LanguageContext";
import { loadLessonCatalog } from "../utils/lessonCatalog";
import type { LessonCatalog } from "../utils/lessonCatalog";
import { isLessonLocked } from "../utils/lessonLock";

const levelLabels: Record<string, string> = {
  Beginner: "beginner",
  Elementary: "elementary",
  "Pre-Intermediate": "pre_intermediate",
  Intermediate: "intermediate",
  "Upper-Intermediate": "upper_intermediate",
  Advanced: "advanced",
};

export function LessonsPage() {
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
  const groups = new Map<string, typeof lessons>();
  for (const lesson of lessons) {
    const level = lesson.level || "Beginner";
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
                const Icon = locked ? Lock : complete ? CheckCircle2 : BookOpen;
                const details = <>
                  <Icon size={22} aria-hidden="true" />
                  <div>
                    <h3 dir="auto">{lesson.title}</h3>
                    <p className="lugani-muted">{locked ? t("locked") : complete ? t("completed") : `${lesson.duration} ${t("min")} · ${lesson.xpReward} XP`}</p>
                    {lesson.description && <p className="lugani-muted" dir="auto">{lesson.description}</p>}
                  </div>
                  {!locked && <ChevronRight size={19} aria-hidden="true" />}
                </>;
                return (
                  <li key={lesson.id} className="lugani-catalog-row">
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
