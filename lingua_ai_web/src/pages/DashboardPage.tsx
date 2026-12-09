import { useEffect, useState } from "react";
import { ArrowRight, BookOpen, CreditCard, Mic } from "lucide-react";
import { Link } from "react-router-dom";
import { useAuth } from "../context/AuthContext";
import { useLanguage } from "../context/LanguageContext";
import { useTargetLanguage } from "../context/TargetLanguageContext";
import { useProgress } from "../context/ProgressContext";
import { isLessonLocked } from "../utils/lessonLock";
import { loadLessonCatalog } from "../utils/lessonCatalog";
import type { LessonCatalog } from "../utils/lessonCatalog";
import { checkpointTime } from "../utils/lessonCheckpoint";
import { getUserProgressKey } from "../utils/userKey";

export function DashboardPage() {
  const { user, isGuest, token } = useAuth();
  const { t } = useLanguage();
  const { targetLanguage } = useTargetLanguage();
  const { progress } = useProgress();
  const [catalog, setCatalog] = useState<{ language: string; catalog: LessonCatalog }>();

  useEffect(() => {
    let active = true;
    void loadLessonCatalog(targetLanguage).then(catalog => {
      if (active) setCatalog({ language: targetLanguage, catalog });
    });
    return () => { active = false; };
  }, [targetLanguage]);

  const loaded = catalog?.language === targetLanguage;
  const lessons = loaded ? catalog.catalog.lessons : [];
  const completed = progress.completedLessonIds;
  const eligible = lessons.filter(lesson => !completed.includes(lesson.id) && !isLessonLocked(lesson, lessons, completed));
  const owner = getUserProgressKey(user, isGuest, token);
  const resume = eligible.map(lesson => ({ lesson, time: checkpointTime(owner, lesson) }))
    .filter(item => item.time > 0).sort((a, b) => b.time - a.time)[0]?.lesson;
  const next = resume ?? eligible[0];
  const allComplete = lessons.length > 0 && lessons.every(lesson => completed.includes(lesson.id));
  const status = !loaded ? "loading" : allComplete ? "course_complete" : lessons.length ? "no_unlocked_lessons" : "no_lessons_title";

  return (
    <section className="lugani-home">
      <h1><span className="lugani-desk-title">{t("learning_desk")}</span><span className="lugani-phone-title">{t("home")}</span></h1>
      <img className="lugani-cover" src="/assets/lugani/lesson-cover.webp" alt="" fetchPriority="high" />
      <div className="lugani-home-lesson">
        {next ? <><p className="lugani-lesson-meta">{t(resume ? "current_lesson" : "next_lesson")} <span aria-hidden="true">·</span> {next.category}</p>
          <h2 dir="auto">{next.title}</h2></> : <h2 role="status">{t(status)}</h2>}
        {loaded && catalog.catalog.offline && <p className="lugani-muted">{t("offline_catalog")}</p>}
        <div className="lugani-home-actions">
          {next ? (
            <Link className="btn-primary" to={`/lessons/${encodeURIComponent(next.id)}`}>
              {t(resume ? "continue_lesson" : completed.length === 0 ? "start_first_lesson" : "start_next_lesson")}<ArrowRight size={18} aria-hidden="true" />
            </Link>
          ) : loaded && <Link className="btn-primary" to="/lessons"><BookOpen size={18} aria-hidden="true" />{t("lessons")}</Link>}
          <Link className="btn-secondary" to="/pronunciation-practice"><Mic size={20} aria-hidden="true" />{t("practice_speaking")}</Link>
        </div>
      </div>
      <div className="lugani-home-details">
        <Link to="/flashcards"><CreditCard size={20} aria-hidden="true" /><strong>{t("review_words")}</strong><ArrowRight size={17} aria-hidden="true" /></Link>
        <Link to="/profile"><span>{completed.length} {t("lessons_done")} <span aria-hidden="true">·</span> {progress.totalXp} XP</span><ArrowRight size={17} aria-hidden="true" /></Link>
      </div>
    </section>
  );
}
