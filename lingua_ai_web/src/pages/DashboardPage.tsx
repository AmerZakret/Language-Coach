import { useState, useEffect, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { Zap, Flame, Trophy, BookOpen, Plus, ArrowRight, CheckCircle2, Star, Lock } from "lucide-react";
import { useAuth } from "../context/AuthContext";
import { useLanguage } from "../context/LanguageContext";
import { useTargetLanguage } from "../context/TargetLanguageContext";
import { useProgress } from "../context/ProgressContext";
import { getProgressToNextLevel } from "../utils/levelUtils";
import { getLessons } from "../api/lessonsApi";
import { fallbackLessons } from "../data/fallbackLessons";
import type { Lesson } from "../types/lesson";
import { isLessonLocked } from "../utils/lessonLock";
import { lessonLanguageCode } from "../utils/lessonLanguage";

export function DashboardPage() {
  const { user, isGuest } = useAuth();
  const { t } = useLanguage();
  const { targetLanguage } = useTargetLanguage();
  const { progress } = useProgress();
  const navigate = useNavigate();

  const [lessons, setLessons] = useState<Lesson[]>([]);
  const [loadingLessons, setLoadingLessons] = useState(true);



  useEffect(() => {
    const loadLessons = async () => {
      setLoadingLessons(true);
      try {
        const data = await getLessons(targetLanguage);
        setLessons(data);
      } catch (e) {
        console.error("Failed to load lessons", e);
        setLessons(fallbackLessons.filter((l) => l.targetLanguage === lessonLanguageCode(targetLanguage)));
      } finally {
        setLoadingLessons(false);
      }
    };
    loadLessons();
  }, [targetLanguage]);

  const levelInfo = getProgressToNextLevel(progress.totalXp);

  const recommendedLesson = useMemo(() => {
    return (
      lessons.find((l) => !progress.completedLessonIds.includes(l.id) && l.level === levelInfo.currentLevel && !isLessonLocked(l, lessons, progress.completedLessonIds)) ||
      lessons.find((l) => !progress.completedLessonIds.includes(l.id) && !isLessonLocked(l, lessons, progress.completedLessonIds))
    );
  }, [lessons, progress.completedLessonIds, levelInfo.currentLevel]);

  const STATS = [
    { label: t('xp_earned'), value: progress.totalXp.toString(), icon: Zap, tone: "highlight" },
    { label: t('current_level'), value: t((levelInfo.currentLevel.replace("Level", "").trim() || levelInfo.currentLevel).toLowerCase().replace(' ', '_').replace('-', '_')), icon: Star, tone: "action" },
    { label: t('day_streak'), value: progress.streak.toString(), icon: Flame, tone: "negative" },
    { label: t('lessons_done'), value: progress.completedLessonIds.length.toString(), icon: Trophy, tone: "positive" },
  ];

  const levels = ["Beginner", "Elementary", "Pre-Intermediate"];
  const levelKey = (level: string) => level.toLowerCase().replace(' ', '_').replace('-', '_');

  return (
    <div className="dash">
      {/* Welcome header */}
      <header className="dash-head ui-rise" style={{ ["--i" as string]: 0 }}>
        <h1>{isGuest ? t('welcome_guest') : `${t('welcome_back')}, ${user?.name}`}</h1>
        <p className="ui-lede">
          {t('keep_learning')} <strong className="dash-lang">{t('lang_' + targetLanguage.toLowerCase())}</strong> {t('today')}. {t('streak_roll')}
        </p>
      </header>

      {/* Hero: next lesson (the one loud element) + level progress */}
      <section className="dash-hero">
        <div className="dash-next ui-sticker ui-rise" style={{ ["--i" as string]: 1 }}>
          <span className="dash-next__label">{t('next_up')}</span>
          {loadingLessons ? (
            <div className="dash-next__title">{t('loading')}</div>
          ) : recommendedLesson ? (
            <>
              <h2 className="dash-next__title">{recommendedLesson.title}</h2>
              <p className="dash-next__desc">{recommendedLesson.description}</p>
              <div className="dash-next__meta">
                <span>{recommendedLesson.duration} min</span>
                <span aria-hidden="true">/</span>
                <span>{recommendedLesson.xpReward} XP</span>
                {recommendedLesson.level && (
                  <>
                    <span aria-hidden="true">/</span>
                    <span className="inline-flex items-center gap-1.5"><BookOpen size={14} />{t(levelKey(recommendedLesson.level))}</span>
                  </>
                )}
              </div>
            </>
          ) : (
            <div className="dash-next__title">{t('start_learning_now')}</div>
          )}
          {recommendedLesson && !loadingLessons && (
            <button
              onClick={() => navigate(`/lessons/${recommendedLesson.id}`)}
              className="dash-next__cta ui-press"
            >
              {t('continue')} <ArrowRight size={16} strokeWidth={2.6} />
            </button>
          )}
        </div>

        <div className="dash-level ui-bubble ui-rise" style={{ ["--i" as string]: 2 }}>
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="ui-title">{t(levelKey(levelInfo.currentLevel))} {t('progress')}</div>
              <div className="ui-meta mt-0.5">
                {progress.totalXp} / {progress.totalXp + levelInfo.xpRemaining} {t('xp_to').replace('{level}', t(levelKey(levelInfo.nextLevel)))}
              </div>
            </div>
            <span className="dash-level__pct ui-number">{Math.round(levelInfo.progress)}%</span>
          </div>
          <div className="ui-progress mt-5" role="progressbar" aria-valuenow={Math.round(levelInfo.progress)} aria-valuemin={0} aria-valuemax={100}>
            <div className="ui-progress__fill" style={{ width: `${levelInfo.progress}%` }} />
          </div>
          <div className="flex justify-between mt-2.5 gap-3">
            <span className="ui-meta">0 XP</span>
            <span className="dash-level__away">{t('xp_away_from').replace('{xp}', levelInfo.xpRemaining.toString()).replace('{level}', t(levelKey(levelInfo.nextLevel)))}</span>
          </div>
        </div>
      </section>

      {/* Stats strip */}
      <section className="dash-stats ui-rise" style={{ ["--i" as string]: 3 }}>
        {STATS.map(({ label, value, icon: Icon, tone }) => (
          <div key={label} className="dash-stat">
            <span className={`ui-icon-tile ui-icon-tile--${tone}`}><Icon size={17} strokeWidth={2.3} /></span>
            <div className="min-w-0">
              <div className="dash-stat__value ui-number">{value}</div>
              <div className="ui-meta">{label}</div>
            </div>
          </div>
        ))}
      </section>

      {/* Flashcards deck */}
      <section className="dash-deck ui-bubble ui-rise" style={{ ["--i" as string]: 4 }}>
        <span className="ui-icon-tile ui-icon-tile--positive"><Plus size={18} strokeWidth={2.4} /></span>
        <div className="flex-1 min-w-0">
          <div className="ui-title">{t('flashcards_deck')}</div>
          <p className="ui-meta mt-0.5">{t('flashcards_deck_desc')}</p>
        </div>
        <button onClick={() => navigate("/flashcards")} className="btn-secondary dash-deck__cta">
          {t('manage_study_cards')}
        </button>
      </section>

      {/* Lesson categories */}
      {levels.map((level) => {
        const levelLessons = lessons.filter((l) => l.level === level);
        if (levelLessons.length === 0) return null;
        const doneCount = levelLessons.filter((l) => progress.completedLessonIds.includes(l.id)).length;

        return (
          <section key={level} className="dash-level-group">
            <div className="dash-level-group__head">
              <h3>{t(levelKey(level))}</h3>
              <span className="ui-meta ui-number">{doneCount}/{levelLessons.length}</span>
            </div>
            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {levelLessons.map((lesson) => {
                const isCompleted = progress.completedLessonIds.includes(lesson.id);
                const locked = isLessonLocked(lesson, lessons, progress.completedLessonIds);
                return (
                  <button
                    key={lesson.id}
                    onClick={() => !locked && navigate(`/lessons/${lesson.id}`)}
                    className={`lesson-tile ui-press${locked ? " is-locked" : ""}${isCompleted ? " is-done" : ""}`}
                    aria-disabled={locked || undefined}
                  >
                    <span className={`ui-icon-tile${isCompleted ? " ui-icon-tile--positive" : locked ? "" : " ui-icon-tile--action"}`}>
                      {locked ? <Lock size={15} /> : isCompleted ? <CheckCircle2 size={17} /> : <BookOpen size={16} />}
                    </span>
                    <span className="flex-1 min-w-0">
                      <span className="lesson-tile__title">{lesson.title}</span>
                      <span className="ui-meta">{locked ? t('locked') : `${lesson.duration} min`}</span>
                    </span>
                    <span className={`ui-chip${locked ? "" : " ui-chip--highlight"}`}>{lesson.xpReward} XP</span>
                  </button>
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
}
