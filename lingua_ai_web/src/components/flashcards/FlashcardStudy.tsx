import { motion } from "motion/react";
import { useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import { LuganiIcon } from "../common/LuganiIcon";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../ui/dialog";
import { Progress } from "../ui/progress";
import { luganiMotion, settled, useLuganiMotion } from "../../design/motion";
import { playFeedback } from "../../utils/soundService";
import type { CardData } from "../../pages/FlashcardsPage";
import type { VocabularyLabels } from "./VocabularyWorkspace";

const scoreKeys = ["forgot", "hard", "okay", "easy", "very_easy", "perfect"];

export type StudySession = {
  cards: CardData[];
  card?: CardData;
  index: number;
  rated: Set<string>;
  reviewing: boolean;
  results: number[];
  finished: boolean;
  flipped: boolean;
  hint: boolean;
  hintText: string;
  onFlip: () => void;
  onHint: () => void;
  onScore: (score: number) => Promise<void>;
  onExit: () => void;
  onPrevious: () => void;
  onNext: () => void;
  onShuffle: () => void;
  shuffled: boolean;
  onSlideshow: () => void;
  playing: boolean;
  onFullscreen: () => void;
  fullscreen: boolean;
  pending: boolean;
};

type StudyProps = {
  session: StudySession;
  copy: VocabularyLabels;
  t: (key: string) => string;
  target: string;
  starred: Record<string, boolean>;
  onStar: (id: string) => void;
  onSpeak: (text: string, translation?: boolean) => void;
  onExitFocus: () => void;
  notices: ReactNode;
};

export function FlashcardStudy({ session, copy, t, target, starred, onStar, onSpeak, onExitFocus, notices }: StudyProps) {
  const reduced = useLuganiMotion();
  const [settledAnswer, setSettledAnswer] = useState<string>();
  const [confirmExit, setConfirmExit] = useState(false);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const flipInFlight = useRef(false);
  const { card, reviewing, flipped, finished, rated, cards, results } = session;
  const canRate = !!card && flipped && (reduced || settledAnswer === card._id) && !rated.has(card._id);
  const requestExit = () => {
    if (reviewing) return;
    if (finished) session.onExit();
    else setConfirmExit(true);
  };
  const flip = () => {
    if (!card || reviewing || flipInFlight.current || (!reduced && flipped && settledAnswer !== card._id)) return;
    playFeedback("toggle");
    setSettledAnswer(undefined);
    flipInFlight.current = !reduced;
    session.onFlip();
  };
  const navigate = (action: () => void) => {
    flipInFlight.current = false;
    setSettledAnswer(undefined);
    action();
  };
  const shortcuts = (event: KeyboardEvent) => {
    const targetElement = event.target as HTMLElement;
    if (event.repeat || event.altKey || event.ctrlKey || event.metaKey || confirmExit || finished || reviewing
      || targetElement.closest("input, textarea, select, [contenteditable=true]")) return;
    if (event.code === "Space" && !targetElement.closest("button, a")) {
      event.preventDefault();
      flip();
    } else if (canRate && /^[0-5]$/.test(event.key)) {
      event.preventDefault();
      void session.onScore(Number(event.key));
    }
  };

  return <Dialog open onOpenChange={open => { if (!open) requestExit(); }}>
    <DialogContent open id="study-container" className="vocab-study-dialog"
      onOpenAutoFocus={event => { event.preventDefault(); titleRef.current?.focus(); }}
      onCloseAutoFocus={event => { event.preventDefault(); onExitFocus(); }}
      onEscapeKeyDown={event => { event.preventDefault(); if (confirmExit) setConfirmExit(false); else requestExit(); }}
      onInteractOutside={event => event.preventDefault()} onKeyDown={shortcuts}>
      <div className="vocab-study">
        <header className="vocab-study-head">
          <Button variant="ghost" aria-label={t("exit_study")} disabled={reviewing}
            onClick={requestExit}><LuganiIcon name="x" /></Button>
          <DialogTitle ref={titleRef} tabIndex={-1}>{t("flashcards")}</DialogTitle>
          <span dir="ltr">{finished ? rated.size : session.index + 1} / {cards.length}</span>
        </header>
        <DialogDescription className="sr-only">{t("spaced_rep")}</DialogDescription>
        <Progress aria-label={copy.reviewed} value={rated.size} max={cards.length || 1} />
        {notices}
        {confirmExit ? <section className="vocab-result vocab-exit">
          <h2>{copy.pause}</h2>
          <p>{copy.pauseBody}</p>
          <div className="vocab-dialog-actions">
            <Button variant="outline" onClick={() => setConfirmExit(false)}>{copy.stay}</Button>
            <Button onClick={session.onExit}>{copy.pauseAction}</Button>
          </div>
        </section> : finished ? <motion.section className="vocab-result"
          initial={reduced ? false : { opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }}
          transition={reduced ? settled : luganiMotion.celebration}>
          <img src="/assets/lugani/art/trophy.webp" alt="" />
          <h2>{t("review_session_finished")}</h2>
          <p><strong>{results.length}</strong> {results.length === 1 ? copy.reviewedOne : copy.reviewed}</p>
          {session.pending && <p className="vocab-notice" role="status">{copy.notice}</p>}
          <dl className="vocab-rating-summary" aria-label={copy.distribution}>
            {scoreKeys.map((key, score) => <div key={key}><dt>{t(key)}</dt>
              <dd>{results.filter(result => result === score).length}</dd></div>)}
          </dl>
          <Button onClick={session.onExit}>{copy.finish}<LuganiIcon name="arrow-right" className="vocab-directional" /></Button>
        </motion.section> : card && <>
          <motion.div className="vocab-perspective" key={card._id} initial={reduced ? false : { opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }} transition={reduced ? settled : luganiMotion.component}>
            <FlipCard card={card} target={target} copy={copy} t={t} flipped={flipped} reduced={reduced}
              reviewing={reviewing} hint={session.hint ? session.hintText : undefined} onHint={session.onHint}
              starred={!!starred[card._id]} onStar={() => onStar(card._id)} onSpeak={onSpeak}
              onFlip={flip} onSettled={answer => {
                flipInFlight.current = false;
                setSettledAnswer(answer ? card._id : undefined);
              }} />
          </motion.div>

          {canRate ? <section className="vocab-ratings" aria-label={copy.ratingPrompt}>
            <h3 dir="auto">{copy.ratingPrompt}</h3>
            <div>{scoreKeys.map((key, score) => <Button key={key} variant="outline" data-rating={score}
              disabled={reviewing} onClick={() => void session.onScore(score)}>
              <kbd>{score}</kbd><span>{t(key)}</span>
            </Button>)}</div>
          </section> : flipped && rated.has(card._id) && <p className="vocab-remaining">{copy.ratingUnavailable}</p>}
          <div className="vocab-study-nav">
            <Button variant="outline" disabled={reviewing || !session.index}
              aria-label={t("previous_card")} onClick={() => navigate(session.onPrevious)}>
              <LuganiIcon name="arrow-right" className="vocab-previous" /></Button>
            <p>{t("study_remaining")} <strong>{cards.length - rated.size}</strong></p>
            <Button variant="outline" disabled={reviewing || session.index + 1 >= cards.length}
              aria-label={t("next_card")} onClick={() => navigate(session.onNext)}>
              <LuganiIcon name="arrow-right" className="vocab-directional" /></Button>
          </div>
          <div className="vocab-study-options">
            <Button variant="plain" disabled={reviewing} aria-pressed={session.shuffled}
              onClick={() => navigate(session.onShuffle)}>{t("shuffle_deck")}</Button>
            <Button variant="plain" disabled={reviewing} aria-pressed={session.playing}
              onClick={session.onSlideshow}>{t(session.playing ? "pause_slideshow" : "play_slideshow")}</Button>
            {document.fullscreenEnabled && <Button variant="plain" aria-pressed={session.fullscreen}
              onClick={session.onFullscreen}>{t("fullscreen_mode")}</Button>}
          </div>
        </>}
      </div>
    </DialogContent>
  </Dialog>;
}

function FlipCard({ card, target, copy, t, flipped, reduced, reviewing, hint, onHint, starred, onStar, onSpeak, onFlip, onSettled }: {
  card: CardData;
  target: string;
  copy: VocabularyLabels;
  t: StudyProps["t"];
  flipped: boolean;
  reduced: boolean;
  reviewing: boolean;
  hint?: string;
  onHint: () => void;
  starred: boolean;
  onStar: () => void;
  onSpeak: StudyProps["onSpeak"];
  onFlip: () => void;
  onSettled: (answer: boolean) => void;
}) {
  const [angle, setAngle] = useState(0);
  const answer = reduced ? flipped : angle >= 90;
  const turning = !reduced && Math.abs((flipped ? 180 : 0) - angle) > 0.5;
  return <motion.div className="vocab-flip" initial={false} animate={{ rotateY: reduced || !flipped ? 0 : 180 }}
    transition={reduced ? settled : { ...luganiMotion.component, duration: 0.38 }}
    onUpdate={latest => setAngle(Number(latest.rotateY))}
    onAnimationComplete={() => onSettled(flipped)}>
    <div className="vocab-face" data-back={answer && !reduced} aria-busy={turning}
      onClick={event => {
        if (!turning && !event.defaultPrevented && !(event.target as HTMLElement).closest("button")
          && !window.getSelection()?.toString()) onFlip();
      }}>
      <div className="vocab-face-tools">
        <span><LuganiIcon name="cards" />{answer ? copy.answer : copy.prompt}</span>
        <Button variant="ghost" aria-label={answer ? t("listen_translation") : t("listen")} disabled={turning}
          onClick={() => onSpeak(answer ? card.turkishTranslation : card.targetWord, answer)}>
          <LuganiIcon name="speaker-high" />
        </Button>
        <Button variant="ghost" aria-label={t("star_card")} aria-pressed={starred} disabled={turning} onClick={onStar}>
          <LuganiIcon name="bookmark-simple" />
        </Button>
      </div>
      <div className="vocab-face-body" aria-live="polite" aria-atomic="true" aria-hidden={turning || (answer && !flipped)}>
        <h2 lang={answer ? "tr" : target} dir="auto">{answer ? card.turkishTranslation : card.targetWord}</h2>
        {answer && card.nativeTranslation && card.nativeTranslation !== card.turkishTranslation && <p dir="auto">{card.nativeTranslation}</p>}
        {answer && card.exampleSentence && <p lang={target} dir="auto">{card.exampleSentence}</p>}
        {answer && card.note && <p dir="auto">{card.note}</p>}
        {!answer && hint && <p dir="auto">{hint}</p>}
      </div>
      <div className="vocab-face-actions">
        <Button variant={answer ? "outline" : "default"} aria-expanded={flipped} aria-disabled={reviewing || turning}
          onClick={() => { if (!reviewing && !turning) onFlip(); }}>{answer ? copy.front : copy.reveal}</Button>
        {!answer && <Button variant="plain" disabled={turning} aria-expanded={!!hint} onClick={onHint}>{t("get_hint")}</Button>}
      </div>
    </div>
  </motion.div>;
}
