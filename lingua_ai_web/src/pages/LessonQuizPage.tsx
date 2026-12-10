import { useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ArrowLeft, CheckCircle2, XCircle } from "lucide-react";
import { useAuth } from "../context/AuthContext";
import { useTargetLanguage } from "../context/TargetLanguageContext";
import { useProgress } from "../context/ProgressContext";
import { useLanguage } from "../context/LanguageContext";
import { LessonNotFoundError } from "../api/lessonsApi";
import { LessonLanguageMismatchError, loadLessonCatalog, loadLessonDetail } from "../utils/lessonCatalog";
import { fallbackLessons } from "../data/fallbackLessons";
import type { Lesson, Question } from "../types/lesson";
import { soundService } from "../utils/soundService";
import { isLessonLocked } from "../utils/lessonLock";
import { lessonLanguageCode } from "../utils/lessonLanguage";
import { restoreCheckpoint, saveCheckpoint } from "../utils/lessonCheckpoint";
import type { LessonCheckpoint } from "../utils/lessonCheckpoint";
import { getUserProgressKey } from "../utils/userKey";
import { getOwnerProgressEpoch } from "../utils/progressStorage";
import { dataTimeline } from "../utils/dataTimeline";

export function LessonQuizPage() {
  const { id } = useParams();
  const { user, isGuest, token } = useAuth();
  const owner = getUserProgressKey(user, isGuest, token);
  const { targetLanguage } = useTargetLanguage();
  const { progress } = useProgress();
  const { t } = useLanguage();
  const [catalog, setCatalog] = useState<{ key: string; lesson: Lesson | null; all: Lesson[]; wrongLanguage: boolean }>();
  const key = JSON.stringify([id, targetLanguage]);

  useEffect(() => {
    let active = true;
    const allFallback = fallbackLessons.filter(l => l.targetLanguage === lessonLanguageCode(targetLanguage));
    void (async () => {
      let lesson: Lesson | null = null;
      let all: Lesson[] = [];
      let wrongLanguage = false;
      try {
        if (id) {
          lesson = await loadLessonDetail(id, targetLanguage);
          all = (await loadLessonCatalog(targetLanguage)).lessons;
        }
      } catch (error) {
        wrongLanguage = error instanceof LessonLanguageMismatchError;
        if (!wrongLanguage && !(error instanceof LessonNotFoundError)) {
          const bundled = fallbackLessons.find(l => l.id === id);
          wrongLanguage = !!bundled && bundled.targetLanguage !== lessonLanguageCode(targetLanguage);
          lesson = wrongLanguage ? null : (bundled ?? null);
        }
        all = allFallback;
      }
      if (active) setCatalog({ key, lesson, all, wrongLanguage });
    })();
    return () => { active = false; };
  }, [id, targetLanguage, key]);

  if (!catalog || catalog.key !== key) return <p role="status">{t("loading")}</p>;
  const { lesson, all, wrongLanguage } = catalog;
  const locked = lesson && isLessonLocked(lesson, all, progress.completedLessonIds);
  if (lesson?.questions?.length && !locked) {
    return <Exercise key={JSON.stringify([key, owner, dataTimeline.context(), getOwnerProgressEpoch(owner)])}
      lesson={lesson} questions={lesson.questions} />;
  }
  return (
    <section className="lugani-reading">
      <h1>{t(locked ? "lesson_locked_title" : "lesson_unavailable")}</h1>
      <p className="my-4">{t(wrongLanguage ? "lesson_wrong_language" : locked ? "lesson_locked_desc" : "no_questions_found")}</p>
      <Link className="btn-secondary" to="/lessons">{t("back_to_lessons")}</Link>
    </section>
  );
}

function Exercise({ lesson, questions }: { lesson: Lesson; questions: Question[] }) {
  const { user, isGuest, token } = useAuth();
  const { completeLesson } = useProgress();
  const { t } = useLanguage();
  const owner = getUserProgressKey(user, isGuest, token);
  const [checkpoint, setCheckpoint] = useState<LessonCheckpoint>(() =>
    restoreCheckpoint(owner, lesson) ?? { index: 0, selected: null, submitted: false, score: 0 });
  const [done, setDone] = useState<"saved" | "pending">();
  const epoch = useRef(getOwnerProgressEpoch(owner));
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const submittingCompletion = useRef(false);
  const submittedQuestion = useRef<number | null>(null);
  const prompt = useRef<HTMLHeadingElement>(null);
  const action = useRef<HTMLButtonElement>(null);
  const result = useRef<HTMLHeadingElement>(null);
  const moveFocus = useRef(false);
  const { index, selected, submitted, score } = checkpoint;
  const q = questions[index]!;
  const last = index === questions.length - 1;
  const correct = selected !== null && q.options[selected] === q.correctAnswer;
  const outcome = correct ? "correct" : "incorrect";

  useEffect(() => {
    if (!moveFocus.current) return;
    if (done) result.current?.focus();
    else if (submitted) action.current?.focus();
    else prompt.current?.focus();
    moveFocus.current = false;
  }, [done, index, submitted]);

  function update(next: LessonCheckpoint) {
    if (epoch.current !== getOwnerProgressEpoch(owner)) return;
    setCheckpoint(next);
    saveCheckpoint(owner, lesson, next);
  }

  async function advance() {
    if (!submitted || submittingCompletion.current) return;
    if (epoch.current !== getOwnerProgressEpoch(owner)) {
      setSaveFailed(true);
      return;
    }
    if (!last) {
      moveFocus.current = true;
      update({ index: index + 1, score, selected: null, submitted: false });
      return;
    }
    submittingCompletion.current = true;
    setSaving(true);
    setSaveFailed(false);
    try {
      const status = await completeLesson(lesson.id, lesson.xpReward, Math.round(score / questions.length * 100), lesson.targetLanguage);
      if (status === "cancelled") {
        setSaveFailed(true);
        return;
      }
      if (epoch.current === getOwnerProgressEpoch(owner)) saveCheckpoint(owner, lesson, null);
      moveFocus.current = true;
      setDone(status);
    } catch {
      setSaveFailed(true);
    } finally {
      submittingCompletion.current = false;
      setSaving(false);
    }
  }

  if (done) {
    return (
      <section className="lugani-exercise">
        <CheckCircle2 size={32} aria-hidden="true" />
        <h1 ref={result} tabIndex={-1}>{t("lesson_complete")}</h1>
        <p dir="auto">{lesson.title}</p>
        <p>{t("practice_score")} {score}/{questions.length}</p>
        {done === "pending" && <p role="status">{t("completion_pending")}</p>}
        <Link className="btn-primary" to="/">{t("continue")}</Link>
      </section>
    );
  }

  return (
    <section className="lugani-exercise">
      <Link to="/lessons" className="btn-secondary"><ArrowLeft size={16} aria-hidden="true" />{t("lessons")}</Link>
      <h1 dir="auto">{lesson.title}</h1>
      <div>
        <p id="exercise-progress" className="lugani-muted mb-2">{t("question")} {index + 1} {t("of")} {questions.length}</p>
        <progress value={index + Number(submitted)} max={questions.length} aria-labelledby="exercise-progress" />
      </div>
      <div className="lugani-question">
        <h2 id="exercise-prompt" dir="auto" ref={prompt} tabIndex={-1}>{q.question}</h2>
      </div>
      <fieldset className="lugani-answer-list" aria-labelledby="exercise-prompt">
        {q.options.map((option, i) => {
          const isAnswer = option === q.correctAnswer;
          const result = submitted && (isAnswer || selected === i) ? isAnswer ? "correct" : "incorrect" : undefined;
          return (
            <label className="lugani-answer" data-result={result} key={i}>
              <input type="radio" name="answer" checked={selected === i} disabled={submitted}
                onChange={() => update({ ...checkpoint, selected: i })} />
              <span dir="auto">{option}</span>
              {result && <span className="sr-only">{t(result)}</span>}
              {result === "correct" && <CheckCircle2 size={18} aria-hidden="true" />}
              {result === "incorrect" && <XCircle size={18} aria-hidden="true" />}
            </label>
          );
        })}
      </fieldset>
      <div aria-live="polite" aria-atomic="true">
        {submitted && <div className="lugani-feedback" data-result={outcome}>
          <p><strong>{t(outcome)}</strong></p>
          {!correct && <p>{t("correct_answer")} <bdi>{q.correctAnswer}</bdi></p>}
        </div>}
      </div>
      {saveFailed && <p role="alert">{t("completion_save_failed")}</p>}
      <button className="btn-primary lugani-exercise-action" ref={action} disabled={selected === null || saving}
        onClick={() => {
          if (submitted) { void advance(); return; }
          if (selected === null || submittedQuestion.current === index) return;
          submittedQuestion.current = index;
          moveFocus.current = true;
          update({ ...checkpoint, submitted: true, score: score + Number(correct) });
          if (correct) soundService.playCorrect(); else soundService.playWrong();
        }}>
        {saving ? t("loading") : saveFailed ? t("retry") : submitted ? t(last ? "see_results" : "continue") : t("check_answer")}
      </button>
    </section>
  );
}
