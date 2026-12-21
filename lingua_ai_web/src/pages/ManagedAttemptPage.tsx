import { useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { motion } from "motion/react";
import { Button } from "../components/ui/button";
import { Progress } from "../components/ui/progress";
import { LuganiIcon } from "../components/common/LuganiIcon";
import { useLanguage } from "../context/LanguageContext";
import { useNetwork } from "../context/NetworkContext";
import { useSound } from "../context/SoundContext";
import { luganiMotion, pressScale, settled, useLuganiMotion } from "../design/motion";
import { exerciseInstruction } from "../utils/lessonInteraction";
import type { Question } from "../types/lesson";
import { playFeedback } from "../utils/soundService";
import {
  checkExercise, finishAttempt, formatScore, startAttempt,
  type ActivityKind, type Attempt,
} from "../api/learningApi";

export function ManagedAttemptPage() {
  const { courseId, unitId, kind, lessonId } = useParams();
  const { t } = useLanguage();
  if (!courseId || !unitId || (kind !== "lesson" && kind !== "checkpoint" && kind !== "skip")) {
    return <section className="lugani-lesson-state"><p>{t("lesson_unavailable")}</p>
      <Button asChild><Link to="/lessons">{t("back_to_lessons")}</Link></Button></section>;
  }
  return <AttemptWorkspace key={JSON.stringify([courseId, unitId, kind, lessonId])}
    course={courseId} unit={unitId} kind={kind} lesson={lessonId} />;
}

function AttemptWorkspace({ course, unit, kind, lesson }: { course: string; unit: string; kind: ActivityKind; lesson?: string }) {
  const { t } = useLanguage();
  const { isOffline } = useNetwork();
  const { soundEnabled, toggleSound } = useSound();
  const reduced = useLuganiMotion();
  const [attempt, setAttempt] = useState<Attempt>();
  const [choice, select] = useState<number>();
  const [reviewing, setReviewing] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const gate = useRef(false);
  const live = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const moveFocus = useRef(false);
  const title = t("learning_" + kind);
  const feedback = reviewing ? attempt?.feedback : null;
  const exercise = feedback?.exercise ?? attempt?.current;
  const result = attempt?.result;
  const incompatible = exercise && (exercise.kind !== "single_choice" || exercise.revision !== 1);

  useEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);

  useEffect(() => {
    if (moveFocus.current) heading.current?.focus();
    moveFocus.current = false;
  }, [exercise?.id, result, attempt?.answered]);

  async function run(work: () => Promise<Attempt>, action: "start" | "check" | "finish" = "start") {
    if (gate.current || isOffline) return;
    gate.current = true;
    setBusy(true);
    setError("");
    try {
      const next = await work();
      if (!live.current) return;
      setAttempt(next);
      setReviewing(action === "check" && next.feedback !== null);
      setReviewOpen(false);
      select(undefined);
      moveFocus.current = action !== "check" || next.feedback === null;
      if (action === "check") playFeedback(next.feedback ? next.feedback.correct ? "correct" : "incorrect" : "confirm");
      if (action === "finish") playFeedback(next.result?.passed ? "lessonComplete" : "confirm");
    } catch (problem) {
      if (!live.current) return;
      const code = (problem as { response?: { data?: { code?: string } } })?.response?.data?.code;
      setError(code === "LEARNING_LOCKED" ? "learning_locked" :
        code === "LEARNING_REVISION_CHANGED" || code === "LEARNING_CONTENT_UNAVAILABLE" ? "learning_version" : "learning_failed");
    } finally {
      gate.current = false;
      if (live.current) setBusy(false);
    }
  }

  if (result && attempt) return <motion.section className="lugani-lesson-result"
    initial={reduced ? false : { opacity: .75, y: 5 }} animate={{ opacity: 1, y: 0 }}
    transition={reduced ? settled : luganiMotion.celebration}>
    {result.passed && <div className="lugani-lesson-trophy"><img src="/assets/lugani/art/trophy.webp" alt="" /></div>}
    <h1 ref={heading} tabIndex={-1}>{t(result.passed ? "learning_passed" : "learning_try_again")}</h1>
    <p>{title}</p>
    <dl className="lugani-lesson-stats">
      <div><dt>{t("lesson_accuracy")}</dt><dd>{formatScore(result.basisPoints)}</dd></div>
      <div><dt>{t("learning_threshold")}</dt><dd>{result.threshold}%</dd></div>
      <div><dt>{t("lesson_correct_count")}</dt><dd>{result.correct}/{attempt.total}</dd></div>
    </dl>
    {result.xpEarned > 0 && <p>{t("learning_earned")} {result.xpEarned} XP</p>}
    {attempt.objectives.length > 0 && <p>{t("learning_objectives")} <bdi>{attempt.objectives.join(" · ")}</bdi></p>}
    <div className="lugani-lesson-result-actions">
      <Button asChild><Link to="/lessons">{t("back_to_lessons")}</Link></Button>
      <Button variant="outline" disabled={offlineOrBusy()} onClick={() => void run(() => startAttempt(course, unit, kind, lesson, attempt.id))}>{t("retry")}</Button>
      {!!attempt.review.length && <Button variant="outline" aria-expanded={reviewOpen} onClick={() => setReviewOpen(!reviewOpen)}>{t("learning_review")}</Button>}
    </div>
    {reviewOpen && <ul className="lugani-managed-review">{attempt.review.map(item =>
      <li key={item.exercise.id}><strong dir="auto">{item.exercise.prompt}</strong>
        <p dir="auto">{item.exercise.choices[item.correctChoice]}</p>
        {item.explanation && <p dir="auto">{item.explanation}</p>}</li>)}</ul>}
    {isOffline && <p role="status">{t("learning_online")}</p>}
    {error && <p role="alert">{t(error)}</p>}
  </motion.section>;

  function offlineOrBusy() { return busy || isOffline; }

  return <section className="lugani-lesson-workspace">
    <header className="lugani-lesson-header">
      <Button asChild variant="ghost"><Link to="/lessons" aria-label={t("lesson_exit_title")}><LuganiIcon name="x" /></Link></Button>
      <div className="lugani-lesson-header-center"><p className="lugani-lesson-title">{title}</p>
        {attempt && <Progress value={attempt.answered} max={attempt.total} aria-label={t("lesson_progress")} />}
      </div>
      <Button variant="ghost" className="lugani-lesson-sound" aria-label={t("sound_effects")} aria-pressed={soundEnabled} onClick={() => toggleSound()}>
        <LuganiIcon name="speaker-high" />
      </Button>
    </header>
    <motion.div className="lugani-lesson-question-body" key={exercise?.id ?? "intro"}
      initial={reduced ? false : { opacity: .74, y: 5 }} animate={{ opacity: 1, y: 0 }}
      transition={reduced ? settled : luganiMotion.page}>
      <h1 ref={heading} tabIndex={-1} className="lugani-lesson-instruction">
        {exercise && !incompatible ? t(exerciseInstruction(exercise.label as Question["type"])) : title}
      </h1>
      {isOffline && <p role="status">{t("learning_online")}</p>}
      {!attempt && <p>{t(kind === "skip" ? "learning_skip_consequences" : "learning_server_saved")}</p>}
      {attempt && !exercise && <p>{t("learning_ready_finish")}</p>}
      {incompatible && <p role="alert">{t("learning_version")}</p>}
      {exercise && !incompatible && <>
        <p className="lugani-muted">{t("question")} {attempt!.answered + (feedback ? 0 : 1)} / {attempt!.total}</p>
        <h2 id="managed-prompt" className="lugani-lesson-prompt" dir="auto">{exercise.prompt}</h2>
        <fieldset className="lugani-lesson-answers" aria-labelledby="managed-prompt">
          {exercise.choices.map((option, index) => {
            const outcome = feedback && (index === feedback.correctChoice ? "correct" : index === feedback.selected ? "incorrect" : undefined);
            return <motion.label key={index} className="lugani-lesson-answer" data-result={outcome ?? undefined}
              whileTap={!reduced && !feedback ? pressScale : undefined} transition={luganiMotion.press}>
              <input type="radio" name="answer" checked={index === (feedback?.selected ?? choice)} disabled={busy || !!feedback}
                onChange={() => { select(index); playFeedback("select"); }} />
              <span dir="auto">{option}</span>
              {outcome && <><span className="sr-only">{t(outcome)}</span><LuganiIcon name={outcome === "correct" ? "check" : "x"} /></>}
            </motion.label>;
          })}
        </fieldset>
      </>}
    </motion.div>
    <div className="lugani-lesson-feedback-area" aria-live="polite" aria-atomic="true">
      {feedback && <motion.div className="lugani-lesson-feedback" data-result={feedback.correct ? "correct" : "incorrect"}
        initial={reduced ? false : { opacity: .6, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={reduced ? settled : luganiMotion.component}>
        <LuganiIcon name={feedback.correct ? "check" : "x"} />
        <div><strong>{t(feedback.correct ? "correct" : "lesson_incorrect_feedback")}</strong>
          {feedback.explanation && <p dir="auto">{feedback.explanation}</p>}</div>
      </motion.div>}
      {error && <p role="alert" className="lugani-lesson-save-error">{t(error)}</p>}
    </div>
    <footer className="lugani-lesson-footer"><div className="lugani-lesson-footer-inner">
      <Button className="lugani-lesson-primary" disabled={offlineOrBusy() || incompatible || (!!exercise && !feedback && choice === undefined)}
        onClick={event => {
          if (event.detail > 1 || gate.current) return;
          if (!attempt) void run(() => startAttempt(course, unit, kind, lesson));
          else if (feedback) { moveFocus.current = true; setReviewing(false); }
          else if (!exercise) void run(() => finishAttempt(attempt.id), "finish");
          else if (choice !== undefined) void run(() => checkExercise(attempt.id, exercise, choice), "check");
        }}>{t(busy ? "loading" : !attempt ? "learning_start_or_resume" : feedback ? "continue" : exercise ? "check_answer" : "see_results")}</Button>
    </div></footer>
  </section>;
}
