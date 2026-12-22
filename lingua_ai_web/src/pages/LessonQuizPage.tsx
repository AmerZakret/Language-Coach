import { useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { motion } from "motion/react";
import { Button } from "../components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "../components/ui/dialog";
import { Progress } from "../components/ui/progress";
import { LuganiIcon } from "../components/common/LuganiIcon";
import { luganiMotion, pressScale, settled, useLuganiMotion } from "../design/motion";
import { useAuth } from "../context/AuthContext";
import { useTargetLanguage } from "../context/TargetLanguageContext";
import { AccountInvitation } from "../components/welcome/AccountInvitation";
import { useProgress } from "../context/ProgressContext";
import { useLanguage } from "../context/LanguageContext";
import { useSound } from "../context/SoundContext";
import { LessonNotFoundError } from "../api/lessonsApi";
import { LessonLanguageMismatchError, loadLessonCatalog, loadLessonDetail } from "../utils/lessonCatalog";
import { fallbackLessons } from "../data/fallbackLessons";
import type { Lesson, Question } from "../types/lesson";
import { soundService } from "../utils/soundService";
import { isLessonLocked } from "../utils/lessonLock";
import { lessonLanguageCode } from "../utils/lessonLanguage";
import { restoreCheckpoint, saveCheckpoint } from "../utils/lessonCheckpoint";
import type { LessonCheckpoint } from "../utils/lessonCheckpoint";
import { answerIsCorrect, changeLessonAnswer, exerciseInstruction, freshLessonAttempt } from "../utils/lessonInteraction";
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
  const timeline = dataTimeline.context();
  const key = JSON.stringify([id, targetLanguage, owner, timeline]);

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

  if (!catalog || catalog.key !== key) return <section className="lugani-lesson-state">
    <Link className="btn-secondary" to="/lessons">{t("back_to_lessons")}</Link>
    <p role="status">{t("loading")}</p>
  </section>;
  const { lesson, all, wrongLanguage } = catalog;
  const locked = lesson && isLessonLocked(lesson, all, progress.completedLessonIds);
  if (lesson?.questions?.length && !locked) {
    return <Exercise key={JSON.stringify([key, getOwnerProgressEpoch(owner)])}
      lesson={lesson} questions={lesson.questions} owner={owner} />;
  }
  return (
    <section className="lugani-reading lugani-lesson-state">
      <h1>{t(locked ? "lesson_locked_title" : "lesson_unavailable")}</h1>
      <p>{t(wrongLanguage ? "lesson_wrong_language" : locked ? "lesson_locked_desc" : "no_questions_found")}</p>
      <Link className="btn-secondary" to="/lessons">{t("back_to_lessons")}</Link>
    </section>
  );
}

function Exercise({ lesson, questions, owner }: { lesson: Lesson; questions: Question[]; owner: string }) {
  const { completeLesson } = useProgress();
  const { soundEnabled, toggleSound } = useSound();
  const reduced = useLuganiMotion();
  const { t } = useLanguage();
  const [checkpoint, setCheckpoint] = useState(() => restoreCheckpoint(owner, lesson) ?? freshLessonAttempt());
  const current = useRef(checkpoint);
  const [done, setDone] = useState<"saved" | "pending">();
  const [stored, setStored] = useState(true);
  const [exitOpen, setExitOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const scope = useRef({ epoch: getOwnerProgressEpoch(owner), timeline: dataTimeline.context() });
  const live = useRef(true);
  const finishing = useRef(false);
  const lastPointerCheck = useRef(-Infinity);
  const prompt = useRef<HTMLHeadingElement>(null);
  const action = useRef<HTMLButtonElement>(null);
  const feedback = useRef<HTMLDivElement>(null);
  const result = useRef<HTMLHeadingElement>(null);
  const moveFocus = useRef(false);
  const { index, selected, submitted, score } = checkpoint;
  const q = questions[index]!;
  const last = index === questions.length - 1;
  const outcome = answerIsCorrect(q, selected) ? "correct" : "incorrect";

  useEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);

  useEffect(() => {
    if (!moveFocus.current) return;
    if (done) result.current?.focus();
    else if (submitted) {
      action.current?.focus({ preventScroll: true });
      feedback.current?.scrollIntoView({ block: "nearest" });
    }
    else prompt.current?.focus();
    moveFocus.current = false;
  }, [done, index, submitted]);

  function inScope() {
    return live.current && scope.current.epoch === getOwnerProgressEpoch(owner) &&
      dataTimeline.isContext(scope.current.timeline);
  }

  function update(next: LessonCheckpoint) {
    if (!inScope() || current.current !== checkpoint || next === checkpoint) return false;
    current.current = next;
    setCheckpoint(next);
    setStored(saveCheckpoint(owner, lesson, next) === true);
    return true;
  }

  async function primaryAction() {
    if (!inScope() || current.current !== checkpoint || selected === null || finishing.current) return;
    if (!submitted) {
      moveFocus.current = true;
      if (update(changeLessonAnswer(checkpoint, { type: "check" }, q))) {
        if (outcome === "correct") soundService.playCorrect();
        else soundService.playWrong();
      }
      return;
    }
    if (!last) {
      moveFocus.current = true;
      if (update(changeLessonAnswer(checkpoint, { type: "continue" }, q))) soundService.play?.("progress");
      return;
    }
    finishing.current = true;
    setSaving(true);
    setSaveFailed(false);
    let completed = false;
    try {
      const status = await completeLesson(lesson.id, lesson.xpReward, Math.round(score / questions.length * 100), lesson.targetLanguage);
      if (!inScope()) return;
      if (status === "cancelled") {
        setSaveFailed(true);
        return;
      }
      saveCheckpoint(owner, lesson, null);
      completed = true;
      moveFocus.current = true;
      setDone(status);
    } catch {
      if (inScope()) {
        setSaveFailed(true);
        soundService.play?.("notification");
      }
    } finally {
      if (!completed) finishing.current = false;
      if (inScope()) setSaving(false);
    }
  }

  if (done) {
    return (
      <motion.section className="lugani-lesson-result" data-motion="lesson-result"
        initial={reduced ? false : { opacity: 0.75, y: 8 }}
        animate={{ opacity: 1, y: 0 }} transition={reduced ? settled : luganiMotion.celebration}>
        <div className="lugani-lesson-trophy"><img src="/assets/lugani/art/trophy.webp" alt="" /></div>
        <h1 ref={result} tabIndex={-1}>{t(done === "pending" ? "lesson_attempt_finished" : "lesson_complete")}</h1>
        <p className="lugani-muted" dir="auto">{lesson.title}</p>
        <dl className="lugani-lesson-stats">
          <div><dt>{t("lesson_accuracy")}</dt><dd>{Math.round(100 * score / questions.length)}%</dd></div>
          <div><dt>{t("lesson_correct_count")}</dt><dd>{score}</dd></div>
          <div><dt>{t("lesson_incorrect_count")}</dt><dd>{questions.length - score}</dd></div>
        </dl>
        {done === "pending" && <p role="status">{t("completion_pending")}</p>}
        <div className="lugani-lesson-result-actions">
          <Button asChild><Link to="/">{t("lesson_keep_learning")}</Link></Button>
          <Button variant="outline" asChild><Link to="/lessons">{t("back_to_lessons")}</Link></Button>
          <Button variant="plain" onClick={() => {
            if (!inScope()) return;
            const next = freshLessonAttempt();
            current.current = next;
            setStored(true);
            finishing.current = false;
            moveFocus.current = true;
            setCheckpoint(next);
            setDone(undefined);
          }}>{t("retry_lesson")}</Button>
        </div>
        <AccountInvitation />
      </motion.section>
    );
  }

  const progressLabel = `${t("question")} ${index + 1} ${t("of")} ${questions.length}`;
  const dirty = index > 0 || selected !== null;
  return (
    <section className="lugani-lesson-workspace">
      <header className="lugani-lesson-header">
        {dirty ? <Dialog open={exitOpen} onOpenChange={setExitOpen}>
          <DialogTrigger asChild><Button variant="ghost" aria-label={t("lesson_exit_title")} disabled={saving}>
            <LuganiIcon name="x" />
          </Button></DialogTrigger>
          <DialogContent open={exitOpen} className="lugani-lesson-exit">
            <DialogTitle>{t("lesson_exit_title")}</DialogTitle>
            <DialogDescription>{t(stored ? "lesson_exit_saved" : "lesson_exit_unsaved")}</DialogDescription>
            <div className="lugani-lesson-exit-actions">
              <DialogClose asChild><Button>{t("lesson_keep_learning")}</Button></DialogClose>
              <Button variant="outline" asChild><Link to="/lessons" replace>{t("lesson_exit_title")}</Link></Button>
            </div>
          </DialogContent>
        </Dialog> : <Button variant="ghost" asChild><Link to="/lessons" replace aria-label={t("lesson_exit_title")}>
          <LuganiIcon name="x" />
        </Link></Button>}
        <div className="lugani-lesson-header-center">
          <p className="lugani-lesson-title" dir="auto">{lesson.title}</p>
          <div className="lugani-lesson-track">
            <Progress value={index + Number(submitted)} max={questions.length} aria-label={t("lesson_progress")} />
            <span title={progressLabel} aria-label={progressLabel} className="lugani-lesson-step">{index + 1}<span aria-hidden="true"> / </span>{questions.length}</span>
          </div>
        </div>
        <Button className="lugani-lesson-sound" variant="ghost" aria-label={t("sound_effects")} aria-pressed={soundEnabled} onClick={() => toggleSound()}>
          <LuganiIcon name="speaker-high" />
        </Button>
      </header>

      <motion.div className="lugani-lesson-question-body" key={index} data-motion="lesson-question"
        initial={reduced ? false : { opacity: 0.72, y: 6 }} animate={{ opacity: 1, y: 0 }}
        transition={reduced ? settled : luganiMotion.page}>
        <h1 className="lugani-lesson-instruction" id="exercise-instruction">{t(exerciseInstruction(q.type))}</h1>
        <h2 className="lugani-lesson-prompt" id="exercise-prompt" dir="auto" ref={prompt} tabIndex={-1}>
          {q.type === "fill_blank" ? q.question.split(/(_{2,})/u).map((part, i) => i % 2 === 0 ? part :
            <span key={i} className="lugani-lesson-blank" aria-label={t("lesson_blank")}>{part}</span>) : q.question}
        </h2>
        <fieldset className="lugani-lesson-answers" aria-labelledby="exercise-instruction exercise-prompt">
          {q.options.map((option, i) => {
            const isAnswer = option === q.correctAnswer;
            const answerResult = submitted && (isAnswer || selected === i) ? isAnswer ? "correct" : "incorrect" : undefined;
            return (
              <motion.label className="lugani-lesson-answer" data-result={answerResult} key={i}
                whileTap={submitted || reduced ? undefined : pressScale}
                whileHover={submitted || reduced ? undefined : { y: -1 }}
                transition={reduced ? settled : luganiMotion.press}>
                <input type="radio" name="answer" checked={selected === i} disabled={submitted}
                  onChange={() => {
                    if (update(changeLessonAnswer(checkpoint, { type: "select", option: i }, q))) soundService.play?.("select");
                  }} />
                <span dir="auto">{option}</span>
                {answerResult && <span className="sr-only">{t(answerResult)}</span>}
                {answerResult && <LuganiIcon name={isAnswer ? "check" : "x"} />}
              </motion.label>
            );
          })}
        </fieldset>
      </motion.div>

      <div className="lugani-lesson-feedback-area">
        <div aria-live="polite" aria-atomic="true">
          {submitted && <motion.div key={index} ref={feedback} className="lugani-lesson-feedback" data-result={outcome} data-motion="lesson-feedback"
            initial={reduced ? false : { opacity: 0, y: 5 }} animate={{ opacity: 1, y: 0 }}
            transition={reduced ? settled : luganiMotion.component}>
            <LuganiIcon name={outcome === "correct" ? "check" : "x"} />
            <div><strong>{t(outcome === "correct" ? "correct" : "lesson_incorrect_feedback")}</strong>
              {outcome === "incorrect" && <p>{t("correct_answer")} <bdi>{q.correctAnswer}</bdi></p>}
            </div>
          </motion.div>}
        </div>
        {saveFailed && <p className="lugani-lesson-save-error" role="alert">{t("completion_save_failed")}</p>}
      </div>
      <footer className="lugani-lesson-footer">
        <div className="lugani-lesson-footer-inner">
          <Button key={`${index}-${submitted}`} className="lugani-lesson-primary" ref={action}
            disabled={selected === null || saving} aria-busy={saving}
            onClick={event => {
              if (event.detail > 1) return;
              if (event.detail === 1 && event.isTrusted) {
                if (submitted && event.timeStamp - lastPointerCheck.current < luganiMotion.component.duration * 1000) return;
                if (!submitted) lastPointerCheck.current = event.timeStamp;
              }
              void primaryAction();
            }}>
            {saving ? t("loading") : saveFailed ? t("retry") : submitted ? t(last ? "see_results" : "continue") : t("check_answer")}
          </Button>
        </div>
      </footer>
    </section>
  );
}
