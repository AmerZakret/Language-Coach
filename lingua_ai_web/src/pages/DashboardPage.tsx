import { useEffect, useState } from "react";
import { ArrowRight, BookOpen, ChartNoAxesColumnIncreasing, CreditCard } from "lucide-react";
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
import { practiceDestinations } from "../components/layout/practiceDestinations";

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
  const upcoming = eligible.find(lesson => lesson.id !== next?.id);
  const allComplete = lessons.length > 0 && lessons.every(lesson => completed.includes(lesson.id));
  const status = !loaded ? "loading" : allComplete ? "course_complete" : lessons.length ? "no_unlocked_lessons" : "no_lessons_title";

  return (
    <section className="lugani-home">
      <h1>{t("home")}</h1>
      <div className="lugani-home-grid">
        <section className="lugani-home-lesson">
          <span className="lugani-topic-icon"><BookOpen size={22} aria-hidden="true" /></span>
          {next ? <><p className="lugani-lesson-meta">{t(resume ? "current_lesson" : "next_lesson")} <span aria-hidden="true">·</span> {next.duration} {t("min")}</p>
            <h2 dir="auto">{next.title}</h2></> : <h2 role="status">{t(status)}</h2>}
          {loaded && catalog.catalog.offline && <p className="lugani-muted">{t("offline_catalog")}</p>}
          <div className="lugani-home-actions">
            {next ? (
              <Link className="btn-primary" to={`/lessons/${encodeURIComponent(next.id)}`}>
                {t(resume ? "continue_lesson" : completed.length === 0 ? "start_first_lesson" : "start_next_lesson")}<ArrowRight size={18} aria-hidden="true" />
              </Link>
            ) : loaded && <Link className="btn-primary" to="/lessons">{t("lessons")}<ArrowRight size={18} aria-hidden="true" /></Link>}
          </div>
        </section>
        <section className="lugani-home-practice">
          <h2>{t("practice")}</h2>
          <ul>
            {[...practiceDestinations.slice(1), practiceDestinations[0]].map(({ path, label, skill, icon: Icon }) => (
              <li key={path} data-skill={skill}>
                <Link to={path}><span className="lugani-skill-icon"><Icon size={20} aria-hidden="true" /></span>
                  <span>{t(label)}</span><ArrowRight className="lugani-cue" size={16} aria-hidden="true" /></Link>
              </li>
            ))}
          </ul>
        </section>
      </div>
      <div className="lugani-home-details">
        {upcoming && <Link to={`/lessons/${encodeURIComponent(upcoming.id)}`}>
          <BookOpen size={20} aria-hidden="true" /><span><strong>{t("up_next")}</strong><span dir="auto">{upcoming.title}</span></span><ArrowRight size={17} aria-hidden="true" />
        </Link>}
        <Link to="/flashcards"><CreditCard size={20} aria-hidden="true" /><strong>{t("review_words")}</strong><ArrowRight size={17} aria-hidden="true" /></Link>
        <Link to="/profile"><ChartNoAxesColumnIncreasing size={20} aria-hidden="true" /><span>{completed.length} {t("lessons_done")} <span aria-hidden="true">·</span> {progress.totalXp} XP</span><ArrowRight size={17} aria-hidden="true" /></Link>
      </div>
    </section>
  );
}
