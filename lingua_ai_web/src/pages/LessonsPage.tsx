import { readTimelineCache, writeTimelineCache } from '../utils/timelineCache';
import { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { BookOpen, CheckCircle2, Lock, Star } from "lucide-react";

import { useTargetLanguage } from "../context/TargetLanguageContext";
import { useProgress } from "../context/ProgressContext";
import { useLanguage } from "../context/LanguageContext";
import { getLessons } from "../api/lessonsApi";
import { fallbackLessons } from "../data/fallbackLessons";
import type { Lesson } from "../types/lesson";
import { isLessonLocked } from "../utils/lessonLock";
import { lessonLanguageCode } from "../utils/lessonLanguage";

export function LessonsPage() {

  const { targetLanguage } = useTargetLanguage();
  const { progress } = useProgress();
  const { t } = useLanguage();
  const navigate = useNavigate();

  const [lessons, setLessons] = useState<Lesson[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const loadLessons = async () => {
      setLoading(true);
      const cacheKey = `linguaai_lessons_${targetLanguage}`;
      try {
        const data = await getLessons(targetLanguage);
        setLessons(data);
        writeTimelineCache(cacheKey, JSON.stringify(data));
      } catch (e) {
        console.error("Failed to load lessons, using cache or fallback", e);
        const cached = readTimelineCache(cacheKey);
        if (cached) {
          try {
            setLessons(JSON.parse(cached));
          } catch {
            setLessons(fallbackLessons.filter((l) => l.targetLanguage === lessonLanguageCode(targetLanguage)));
          }
        } else {
          setLessons(fallbackLessons.filter((l) => l.targetLanguage === lessonLanguageCode(targetLanguage)));
        }
      } finally {
        setLoading(false);
      }
    };
    loadLessons();
  }, [targetLanguage]);

  const groupedLessons = lessons.reduce((acc, lesson) => {
    const level = lesson.level || "Beginner";
    if (!acc[level]) acc[level] = [];
    acc[level].push(lesson);
    return acc;
  }, {} as Record<string, Lesson[]>);

  const isSectionLocked = (level: string) => {
    if (level === "Beginner") return false;
    const levelLessons = groupedLessons[level] || [];
    if (levelLessons.length === 0) return false;
    return isLessonLocked(levelLessons[0], lessons, progress.completedLessonIds);
  };

  const SECTIONS = [
    { level: "Beginner", desc: t('beginner') + " — " + t('lesson_desc_beginner'), color: "var(--l-positive)" },
    { level: "Elementary", desc: t('elementary') + " — " + t('lesson_desc_elementary'), color: "var(--l-action-text)" },
    { level: "Pre-Intermediate", desc: t('pre_intermediate') + " — " + t('lesson_desc_pre_intermediate'), color: "var(--l-highlight-text)" },
  ];

  const totalCompleted = lessons.filter(l => progress.completedLessonIds.includes(l.id)).length;

  const levelKey = (level: string) => level.toLowerCase().replace(' ', '_').replace('-', '_');

  return (
    <div className="page page--narrow">
      <header className="page-head ui-rise">
        <h1>{t('curriculum')}</h1>
        <p className="ui-lede">
          {t('lang_' + targetLanguage.toLowerCase())} {t('learning_path')} · <strong className="text-[var(--l-text)]">{totalCompleted} {t('of')} {lessons.length}</strong> {t('lessons_completed_of')}
        </p>
      </header>

      {loading ? (
        <div className="space-y-4" aria-busy="true">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="route-row ui-skeleton-row">
              <div className="ui-skeleton w-10 h-10 rounded-full" />
              <div className="flex-1 space-y-2">
                <div className="ui-skeleton h-4 w-1/3" />
                <div className="ui-skeleton h-3.5 w-2/3" />
              </div>
              <div className="ui-skeleton h-10 w-24 rounded-xl" />
            </div>
          ))}
        </div>
      ) : lessons.length === 0 ? (
        <div className="ui-empty ui-bubble">
          <span className="ui-icon-tile ui-icon-tile--action ui-empty__icon"><BookOpen size={26} /></span>
          <h3>{t('no_lessons_title')}</h3>
          <p className="ui-meta max-w-sm">
            {t('no_lessons_available')} {t('lang_' + targetLanguage.toLowerCase())}. {t('check_back_later')}
          </p>
        </div>
      ) : (
        SECTIONS.map((section, sectionIndex) => {
          const levelLessons = groupedLessons[section.level];
          if (!levelLessons || levelLessons.length === 0) return null;
          const isLocked = isSectionLocked(section.level);
          const completedCount = levelLessons.filter((l) => progress.completedLessonIds.includes(l.id)).length;
          const totalCount = levelLessons.length;
          const levelCompleted = completedCount === totalCount && totalCount > 0;

          return (
            <section key={section.level} className={`route ui-rise${isLocked ? " is-locked" : ""}`} style={{ ["--i" as string]: sectionIndex + 1 }}>
              {/* Level header */}
              <div className="route-head">
                <span className={`ui-icon-tile ${levelCompleted ? "ui-icon-tile--positive" : isLocked ? "" : "ui-icon-tile--action"}`}>
                  {isLocked ? <Lock size={17} /> : <Star size={18} />}
                </span>
                <div className="flex-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <h2 className="route-head__title">{t(levelKey(section.level))}</h2>
                    <span className={`ui-chip ${levelCompleted ? "ui-chip--positive" : ""}`}>
                      {completedCount}/{totalCount} {t('done_badge')}
                    </span>
                  </div>
                  <p className="ui-meta mt-1">{section.desc}</p>
                  <div className="ui-progress mt-3" style={{ height: 8 }}>
                    <div className={`ui-progress__fill${levelCompleted ? " ui-progress__fill--positive" : ""}`} style={{ width: `${(completedCount / totalCount) * 100}%` }} />
                  </div>
                </div>
              </div>

              {/* Lessons, in order */}
              <ol className="route-list">
                {levelLessons.map((lesson, index) => {
                  const isCompleted = progress.completedLessonIds.includes(lesson.id);
                  const locked = isLocked;
                  return (
                    <li key={lesson.id} className={`route-row${isCompleted ? " is-done" : ""}${locked ? " is-locked" : ""}`}>
                      <span className="route-node" aria-hidden="true">
                        {isCompleted ? <CheckCircle2 size={18} strokeWidth={2.6} /> : locked ? <Lock size={14} /> : <span className="ui-number">{index + 1}</span>}
                      </span>

                      <div className="route-row__body">
                        <div className="route-row__meta">
                          <span className="route-row__category">{t(lesson.category ? lesson.category.toLowerCase().replace(' ', '_') : 'general')}</span>
                          <span className="ui-meta">{t(levelKey(section.level))}</span>
                        </div>
                        <h3 className="route-row__title">{lesson.title}</h3>
                        <p className="route-row__desc">{lesson.description}</p>
                        <div className="flex flex-wrap gap-1.5 mt-2.5">
                          <span className="ui-chip">{t('difficulty_' + (lesson.difficulty || "Medium").toLowerCase())}</span>
                          <span className="ui-chip">{lesson.duration} {t('min')}</span>
                          <span className="ui-chip">{lesson.questions?.length || 10} {t('questions')}</span>
                        </div>
                      </div>

                      <div className="route-row__aside">
                        <div className="route-row__xpwrap">
                          <div className="route-row__xp ui-number">{lesson.xpReward} XP</div>
                          <div className="ui-meta">{t('xp_reward_label')}</div>
                        </div>
                        <button
                          disabled={locked}
                          onClick={() => navigate(`/lessons/${lesson.id}`)}
                          className={isCompleted ? "btn-secondary route-row__cta" : "btn-primary route-row__cta"}
                        >
                          {locked ? t('locked') : isCompleted ? t('review') : t('start')}
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ol>
            </section>
          );
        })
      )}
    </div>
  );
}
