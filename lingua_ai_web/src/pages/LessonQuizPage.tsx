import { useState, useEffect } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { ArrowLeft, ArrowRight, CheckCircle2, XCircle, Trophy, Zap, Lock } from "lucide-react";

import { useTargetLanguage } from "../context/TargetLanguageContext";
import { useProgress } from "../context/ProgressContext";
import { useLanguage } from "../context/LanguageContext";
import { getLessonById, getLessons, LessonNotFoundError } from "../api/lessonsApi";
import { fallbackLessons } from "../data/fallbackLessons";
import type { Lesson } from "../types/lesson";
import { soundService } from "../utils/soundService";
import { isLessonLocked } from "../utils/lessonLock";
import { lessonLanguageCode } from "../utils/lessonLanguage";

type AnswerState = "idle" | "correct" | "incorrect";

export function LessonQuizPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();

  const { targetLanguage } = useTargetLanguage();
  const { progress: userProgress, completeLesson } = useProgress();
  const { t } = useLanguage();

  const [lesson, setLesson] = useState<Lesson | null>(null);
  const [isLocked, setIsLocked] = useState(false);
  const [current, setCurrent] = useState(0);
  const [selected, setSelected] = useState<number | null>(null);
  const [answerState, setAnswerState] = useState<AnswerState>("idle");
  const [score, setScore] = useState(0);
  const [done, setDone] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setCurrent(0);
    setSelected(null);
    setAnswerState("idle");
    setScore(0);
    setDone(false);
  }, [id]);

  useEffect(() => {
    let active = true;
    const loadLesson = async () => {
      setLoading(true);
      setLesson(null);
      setIsLocked(false);
      try {
        if (id) {
          const found = await getLessonById(id);
          if (!active) return;
          setLesson(found);
          const all = await getLessons(targetLanguage);
          if (!active) return;
          if (found) {
            setIsLocked(isLessonLocked(found, all, userProgress.completedLessonIds));
          }
        }
      } catch (e) {
        if (!active) return;
        if (e instanceof LessonNotFoundError) return;
        console.error("Failed to load lesson by ID, trying fallback", e);
        const fallback = fallbackLessons.find((l) => l.id === id);
        if (fallback) {
          setLesson(fallback);
          setIsLocked(isLessonLocked(fallback, fallbackLessons.filter(l => l.targetLanguage === lessonLanguageCode(targetLanguage)), userProgress.completedLessonIds));
        }
      } finally {
        if (active) setLoading(false);
      }
    };
    loadLesson();
    return () => { active = false; };
  }, [id, targetLanguage, userProgress.completedLessonIds]);

  if (loading) return (
    <div className="quiz-state" aria-busy="true">
      <div className="spinner" />
      <span className="ui-meta">{t('loading')}</span>
    </div>
  );

  if (isLocked) {
    return (
      <div className="quiz-state animate-fade-in">
        <div className="quiz-state__card">
          <span className="ui-icon-tile quiz-state__icon"><Lock size={28} /></span>
          <h2>{t('lesson_locked_title') || 'Lesson Locked'}</h2>
          <p className="ui-meta">{t('lesson_locked_desc') || 'Please complete the previous lessons first to unlock this lesson.'}</p>
          <button onClick={() => navigate("/lessons")} className="btn-primary w-full">
            {t('back_to_lessons')}
          </button>
        </div>
      </div>
    );
  }

  if (!lesson || !lesson.questions || lesson.questions.length === 0) {
    return (
      <div className="quiz-state">
        <div className="quiz-state__card">
          <h2>{t('lesson_unavailable')}</h2>
          <p className="ui-meta">{t('no_questions_found')}</p>
          <button onClick={() => navigate("/lessons")} className="btn-secondary w-full">
            {t('back_to_lessons')}
          </button>
        </div>
      </div>
    );
  }

  const q = lesson.questions[current];
  const progress = (current / lesson.questions.length) * 100;

  const handleSelect = (idx: number) => {
    if (answerState !== "idle") return;
    setSelected(idx);
    const isCorrect = q.options[idx] === q.correctAnswer;
    if (isCorrect) {
      setAnswerState("correct");
      setScore((s) => s + 1);
      soundService.playCorrect();
    } else {
      setAnswerState("incorrect");
      soundService.playWrong();
    }
  };

  const handleNext = () => {
    if (current + 1 >= (lesson.questions?.length || 0)) {
      setDone(true);
      const totalQuestions = lesson.questions?.length || 1;
      // score is current correct count; +1 if the final answer was also correct
      // but score state is already updated by handleSelect before handleNext is called
      const pct = Math.round((score / totalQuestions) * 100);
      completeLesson(lesson.id, lesson.xpReward, pct, lesson.targetLanguage);
    } else {
      setCurrent((c) => c + 1);
      setSelected(null);
      setAnswerState("idle");
    }
  };

  if (done) {
    const pct = Math.round((score / lesson.questions.length) * 100);
    const msg = pct >= 80 ? t('excellent_result') : pct >= 60 ? t('good_job_result') : t('keep_practicing');
    return (
      <div className="quiz-state">
        <div className="quiz-result">
          <div className="quiz-result__badge ui-pop" aria-hidden="true">
            <Trophy size={40} strokeWidth={2.2} />
          </div>
          <h2 className="quiz-result__title ui-rise" style={{ ["--i" as string]: 2 }}>{msg}</h2>
          <p className="ui-meta ui-rise" style={{ ["--i" as string]: 3 }}>{lesson.title}</p>
          <div className="quiz-result__stats ui-rise" style={{ ["--i" as string]: 4 }}>
            <div className="quiz-result__stat">
              <div className="quiz-result__num ui-number">{score}/{lesson.questions.length}</div>
              <div className="ui-meta">{t('score')}</div>
            </div>
            <div className="quiz-result__stat quiz-result__stat--xp">
              <div className="quiz-result__num ui-number">+{lesson.xpReward}</div>
              <div className="ui-meta">{t('xp_earned_label')}</div>
            </div>
          </div>
          <button onClick={() => navigate("/lessons")} className="btn-primary w-full quiz-cta ui-rise" style={{ ["--i" as string]: 5 }}>
            {t('continue')}
          </button>
        </div>
      </div>
    );
  }

  const correctOptionIndex = q.options.indexOf(q.correctAnswer);

  return (
    <div className="quiz">
      {/* Header */}
      <div className="quiz-head">
        <button
          onClick={() => navigate("/lessons")}
          className="ui-icon-btn"
          aria-label={t('back_to_lessons')}
        >
          <ArrowLeft size={18} />
        </button>
        <div className="flex-1">
          <div className="flex items-center justify-between mb-2">
            <span className="ui-meta ui-number">{t('question')} {current + 1} {t('of')} {lesson.questions.length}</span>
            <span className="ui-chip ui-chip--highlight"><Zap size={12} strokeWidth={2.6} />{t('xp_points')}</span>
          </div>
          <div className="ui-progress" role="progressbar" aria-valuenow={Math.round(progress)} aria-valuemin={0} aria-valuemax={100}>
            <div className="ui-progress__fill quiz-progress" style={{ width: `${progress}%` }} />
          </div>
        </div>
      </div>

      {/* Question: shown as the tutor's speech bubble */}
      <div key={current} className="quiz-question ui-bubble ui-rise">
        <span className="ui-chip ui-chip--action">
          {q.type === 'fill_blank' ? t('fill_blank') : q.type === 'meaning_match' ? t('match_meaning') : t('translate_label')}
        </span>
        <p className="quiz-question__text">{q.question}</p>
      </div>

      {/* Options */}
      <div className="quiz-options">
        {q.options.map((opt, idx) => {
          let state = "";
          let icon = null;
          if (answerState !== "idle") {
            if (idx === correctOptionIndex) { state = " is-correct"; icon = <CheckCircle2 size={20} strokeWidth={2.4} className="ui-pop" />; }
            else if (idx === selected && answerState === "incorrect") { state = " is-wrong ui-shake"; icon = <XCircle size={20} strokeWidth={2.4} />; }
            else { state = " is-muted"; }
          }
          return (
            <button
              key={`${current}-${idx}`}
              onClick={() => handleSelect(idx)}
              className={`quiz-option ui-slide${state}`}
              style={{ ["--i" as string]: idx + 1 }}
              aria-disabled={answerState !== "idle" || undefined}
            >
              <span className="quiz-option__key">{String.fromCharCode(65 + idx)}</span>
              <span className="quiz-option__label">{opt}</span>
              {icon}
            </button>
          );
        })}
      </div>

      {/* Feedback */}
      {answerState !== "idle" && (
        <div className={`quiz-feedback ui-rise ${answerState === "correct" ? "is-correct" : "is-wrong"}`} role="status">
          <div className="flex items-center gap-3 min-w-0">
            <span className={`ui-icon-tile ${answerState === "correct" ? "ui-icon-tile--positive" : "ui-icon-tile--negative"}`}>
              {answerState === "correct" ? <CheckCircle2 size={20} /> : <XCircle size={20} />}
            </span>
            <div className="min-w-0">
              <div className="quiz-feedback__title">
                {answerState === "correct" ? t('correct') : t('incorrect')}
              </div>
              {answerState === "incorrect" && <div className="ui-meta">{t('correct_answer')} {q.correctAnswer}</div>}
            </div>
          </div>
          <button
            onClick={handleNext}
            className="btn-primary quiz-cta"
          >
            {current + 1 >= lesson.questions.length ? t('see_results') : t('next')} <ArrowRight size={16} strokeWidth={2.5} />
          </button>
        </div>
      )}
    </div>
  );
}
