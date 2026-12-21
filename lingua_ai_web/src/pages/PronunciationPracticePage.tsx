import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { motion } from "motion/react";
import { useNavigate } from "react-router-dom";
import { LuganiIcon } from "../components/common/LuganiIcon";
import { Button } from "../components/ui/button";
import { Card } from "../components/ui/card";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { useAuth } from "../context/AuthContext";
import { useLanguage } from "../context/LanguageContext";
import { useNetwork } from "../context/NetworkContext";
import { useTargetLanguage } from "../context/TargetLanguageContext";
import { luganiMotion, settled, useLuganiMotion } from "../design/motion";
import { assessPronunciation } from "../api/pronunciationApi";
import type { PronunciationAssessmentResult } from "../api/pronunciationApi";
import apiClient from "../api/apiClient";
import { dailyPhrase } from "../utils/dailyPhrase";
import { playFeedback, suspendFeedback } from "../utils/soundService";
import { targetLanguageCode, targetLanguageTtsLocale } from "../utils/targetLanguage";
import { usePracticeAvailability } from "../utils/usePracticeAvailability";
import { useSessionGuard } from "../utils/useSessionGuard";
import { getUserProgressKey } from "../utils/userKey";
import "../lugani-practice.css";

interface Flashcard {
  _id: string;
  targetWord: string;
  turkishTranslation: string;
}

type Capture = {
  recorder: MediaRecorder;
  stream: MediaStream;
  timer: ReturnType<typeof setTimeout>;
  startedAt: number;
};
type Take = { blob: Blob; url: string; seconds: number };
type Phase = "ready" | "permission" | "reference" | "recording" | "stopping" | "recorded" | "playing" | "processing";
const maxRecordingBytes = 10 * 1024 * 1024;

export function PronunciationPracticePage() {
  const { user, isGuest, token } = useAuth();
  const { t, language } = useLanguage();
  const { targetLanguage } = useTargetLanguage();
  const namespace = getUserProgressKey(user, isGuest, token);
  const captureSession = useSessionGuard(namespace, targetLanguage);
  const [view, setView] = useState({ captureSession, revision: 0 });
  if (view.captureSession !== captureSession) setView({ captureSession, revision: view.revision + 1 });
  return <SpeakingStudio key={view.revision} captureSession={captureSession}
    targetLanguage={targetLanguage} t={t} language={language} />;
}

function SpeakingStudio({ captureSession, targetLanguage, t, language }: {
  captureSession: ReturnType<typeof useSessionGuard>;
  targetLanguage: Parameters<typeof dailyPhrase>[0];
  t: (key: string) => string;
  language: string;
}) {
  const { isOffline } = useNetwork();
  const { token, isGuest } = useAuth();
  const { availability, refresh } = usePracticeAvailability("pronunciation");
  const reduced = useLuganiMotion();
  const navigate = useNavigate();
  const code = targetLanguageCode(targetLanguage);
  const direction = code === "ar" ? "rtl" : "ltr";
  const [daily, english, turkish] = dailyPhrase(targetLanguage, "microphone");
  const [phrase, setPhrase] = useState({ text: daily, translation: turkish, source: "manual" as "manual" | "flashcard" });
  const [draft, setDraft] = useState(phrase);
  const [flashcards, setFlashcards] = useState<Flashcard[]>([]);
  const [editing, setEditing] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [phase, setPhase] = useState<Phase>("ready");
  const [take, setTake] = useState<Take | null>(null);
  const [seconds, setSeconds] = useState(0);
  const [result, setResult] = useState<PronunciationAssessmentResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [disabled, setDisabled] = useState(false);
  const generation = useRef(0);
  const capture = useRef<Capture | null>(null);
  const requesting = useRef(false);
  const upload = useRef<AbortController | null>(null);
  const playbackUrl = useRef<string | null>(null);
  const player = useRef<HTMLAudioElement | null>(null);
  const utterance = useRef<SpeechSynthesisUtterance | null>(null);
  const referenceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const releaseFeedback = useRef<(() => void) | null>(null);
  const resultHeading = useRef<HTMLHeadingElement>(null);

  const stopPlayback = useCallback(() => {
    if (referenceTimer.current) clearTimeout(referenceTimer.current);
    referenceTimer.current = null;
    if (utterance.current) {
      utterance.current = null;
      window.speechSynthesis?.cancel();
    }
    if (player.current) {
      const audio = player.current;
      player.current = null;
      audio.onended = null;
      audio.onerror = null;
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
    }
    releaseFeedback.current?.();
    releaseFeedback.current = null;
  }, []);

  const release = useCallback(() => {
    generation.current++;
    requesting.current = false;
    upload.current?.abort();
    upload.current = null;
    stopPlayback();
    if (playbackUrl.current) URL.revokeObjectURL(playbackUrl.current);
    playbackUrl.current = null;
    const active = capture.current;
    capture.current = null;
    if (!active) return;
    clearTimeout(active.timer);
    const { recorder, stream } = active;
    recorder.onstop = null;
    recorder.ondataavailable = null;
    recorder.onerror = null;
    try {
      if (recorder.state !== "inactive") recorder.stop();
    } finally {
      for (const track of stream.getTracks()) track.stop();
    }
  }, [stopPlayback]);

  const discard = useCallback(() => {
    release();
    setPhase("ready");
    setTake(null);
    setResult(null);
    setError(null);
  }, [release]);

  useLayoutEffect(() => () => {
    release();
  }, [captureSession, release]);

  useEffect(() => {
    if (!token || isGuest || isOffline) return;
    const controller = new AbortController();
    const isCurrent = captureSession();
    void apiClient.get<Flashcard[]>(`/flashcards/all?targetLanguage=${code}`, { signal: controller.signal })
      .then(({ data }) => { if (!controller.signal.aborted && isCurrent()) setFlashcards(Array.isArray(data) ? data : []); })
      .catch(() => {});
    return () => controller.abort();
  }, [captureSession, code, isGuest, isOffline, token]);

  const collecting = phase === "recording" || phase === "stopping" || phase === "permission";
  const busy = collecting || phase === "processing";
  const unsaved = collecting || (!!take && !result);
  useEffect(() => {
    function background() {
      if (!document.hidden) return;
      if (collecting) {
        discard();
        setError("studio_interrupted");
      } else if (phase === "playing" || phase === "reference") {
        stopPlayback();
        setPhase(take ? "recorded" : "ready");
      }
    }
    function beforeUnload(event: BeforeUnloadEvent) {
      if (!unsaved) return;
      event.preventDefault();
      event.returnValue = "";
    }
    // Keep same-document Back and Forward safe on browsers that expose a
    // cancelable traversal. Full page exits use the browser's beforeunload UI.
    const navigation = (window as Window & { navigation?: EventTarget }).navigation;
    function beforeTraverse(event: Event) {
      if (!unsaved || !event.cancelable || !("navigationType" in event) || event.navigationType !== "traverse") return;
      event.preventDefault();
      setConfirmLeave(true);
    }
    navigation?.addEventListener("navigate", beforeTraverse);
    document.addEventListener("visibilitychange", background);
    window.addEventListener("beforeunload", beforeUnload);
    return () => {
      navigation?.removeEventListener("navigate", beforeTraverse);
      document.removeEventListener("visibilitychange", background);
      window.removeEventListener("beforeunload", beforeUnload);
    };
  }, [collecting, discard, phase, stopPlayback, take, unsaved]);

  useEffect(() => {
    if (!isOffline || (!collecting && phase !== "reference")) return;
    const cancel = window.setTimeout(() => {
      if (collecting) discard();
      else {
        stopPlayback();
        setPhase(take ? "recorded" : "ready");
      }
    }, 0);
    return () => window.clearTimeout(cancel);
  }, [collecting, discard, isOffline, phase, stopPlayback, take]);

  useEffect(() => {
    if (phase !== "recording") return;
    const timer = window.setInterval(() => {
      if (capture.current) setSeconds(Math.floor((performance.now() - capture.current.startedAt) / 1000));
    }, 250);
    return () => window.clearInterval(timer);
  }, [phase]);

  useEffect(() => {
    if (result) resultHeading.current?.focus();
  }, [result]);

  function playReference(rate: number) {
    if (busy || isOffline) return;
    const toggling = phase === "reference";
    stopPlayback();
    setPhase(take ? "recorded" : "ready");
    if (toggling) return;
    if (!window.speechSynthesis || typeof SpeechSynthesisUtterance === "undefined") {
      setError("studio_reference_error");
      return;
    }
    const speech = new SpeechSynthesisUtterance(phrase.text);
    speech.lang = targetLanguageTtsLocale(targetLanguage);
    speech.rate = rate;
    speech.voice = window.speechSynthesis.getVoices().find(voice => voice.lang === speech.lang) ?? null;
    function finish(failed = false) {
      if (utterance.current !== speech) return;
      stopPlayback();
      setPhase(take ? "recorded" : "ready");
      if (failed) setError("studio_reference_error");
    }
    speech.onend = () => finish();
    speech.onerror = () => finish(true);
    utterance.current = speech;
    releaseFeedback.current = suspendFeedback();
    setError(null);
    setPhase("reference");
    referenceTimer.current = setTimeout(() => finish(true), 45_000);
    window.speechSynthesis.speak(speech);
  }

  function playTake() {
    if (!take || busy) return;
    const toggling = !!player.current;
    stopPlayback();
    setPhase("recorded");
    if (toggling) return;
    const audio = new Audio(take.url);
    player.current = audio;
    releaseFeedback.current = suspendFeedback();
    function finish(failed = false) {
      if (player.current !== audio) return;
      stopPlayback();
      setPhase("recorded");
      if (failed) setError("play_recording_failed");
    }
    audio.onended = () => finish();
    audio.onerror = () => finish(true);
    setError(null);
    setPhase("playing");
    void audio.play().catch(() => finish(true));
  }

  function stopRecording() {
    const active = capture.current;
    if (active?.recorder.state !== "recording") return;
    setPhase("stopping");
    active.recorder.stop();
    for (const track of active.stream.getTracks()) track.stop();
  }

  async function startRecording() {
    if (isOffline || !availability?.available || disabled || requesting.current || capture.current || upload.current) return;
    discard();
    requesting.current = true;
    const attempt = generation.current;
    const currentSession = captureSession();
    const current = () => generation.current === attempt && currentSession();
    releaseFeedback.current = suspendFeedback();
    setPhase("permission");
    let stream: MediaStream | undefined;
    try {
      const mimeType = ["audio/webm;codecs=opus", "audio/mp4", "audio/ogg;codecs=opus"]
        .find(type => globalThis.MediaRecorder?.isTypeSupported(type));
      if (!mimeType || !navigator.mediaDevices?.getUserMedia) throw new Error("unsupported");
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!current()) return;
      if (document.hidden) {
        discard();
        setError("studio_interrupted");
        return;
      }
      const recordingStream = stream;
      const recorder = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 128000 });
      const chunks: Blob[] = [];
      let bytes = 0;
      const startedAt = performance.now();
      recorder.ondataavailable = ({ data }) => {
        if (!current() || data.size === 0) return;
        bytes += data.size;
        if (bytes <= maxRecordingBytes) chunks.push(data);
        else stopRecording();
      };
      recorder.onstop = () => {
        for (const track of recordingStream.getTracks()) track.stop();
        if (capture.current?.recorder === recorder) {
          clearTimeout(capture.current.timer);
          capture.current = null;
        }
        if (!current()) return;
        stopPlayback();
        if (!bytes || bytes > maxRecordingBytes) {
          setPhase("ready");
          setError(bytes ? "studio_failed" : "no_speech_recognized");
          return;
        }
        const blob = new Blob(chunks, { type: recorder.mimeType || mimeType });
        const url = URL.createObjectURL(blob);
        playbackUrl.current = url;
        setTake({ blob, url, seconds: Math.min(20, Math.floor((performance.now() - startedAt) / 1000)) });
        setPhase("recorded");
        playFeedback("tap");
      };
      const interrupt = () => {
        if (!current()) return;
        discard();
        setError("studio_interrupted");
      };
      recorder.onerror = interrupt;
      for (const track of recordingStream.getAudioTracks()) track.addEventListener("ended", interrupt, { once: true });
      recorder.start(250);
      capture.current = { recorder, stream, timer: setTimeout(stopRecording, 20_000), startedAt };
      stream = undefined;
      setSeconds(0);
      setPhase("recording");
    } catch (failure) {
      if (!current()) return;
      for (const track of stream?.getTracks() ?? []) track.stop();
      stream = undefined;
      stopPlayback();
      setPhase("ready");
      const name = (failure as { name?: string }).name;
      setError(name === "NotAllowedError" || name === "SecurityError" ? "mic_permission_denied" : "mic_not_supported");
      playFeedback("notification");
    } finally {
      for (const track of stream?.getTracks() ?? []) track.stop();
      if (current()) requesting.current = false;
    }
  }

  async function submit() {
    if (isOffline || !take || !availability?.available || disabled || upload.current) return;
    stopPlayback();
    const controller = new AbortController();
    upload.current = controller;
    const currentSession = captureSession();
    const current = () => upload.current === controller && currentSession();
    setPhase("processing");
    setError(null);
    setResult(null);
    try {
      const assessment = await assessPronunciation({
        audio: take.blob,
        targetText: phrase.text,
        targetLanguage: code,
        nativeTranslation: phrase.translation.trim() || undefined,
        nativeLanguage: "tr",
        sourceType: phrase.source,
      }, controller.signal);
      if (current()) {
        setResult(assessment);
        playFeedback(assessment.recognizedText.trim() ? "confirm" : "notification");
      }
    } catch (failure) {
      if (!current()) return;
      const { status, data } = (failure as { response?: { status?: number; data?: { code?: unknown } } }).response ?? {};
      if (data?.code === "FEATURE_DISABLED" || status === 503) setDisabled(true);
      else setError(status === 429 ? "practice_rate_limited" : "studio_failed");
      playFeedback("notification");
    } finally {
      if (current()) {
        upload.current = null;
        setPhase("recorded");
      }
    }
  }

  function requestLeave() {
    if (unsaved && !result) setConfirmLeave(true);
    else {
      discard();
      void navigate("/practice");
    }
  }

  const status = {
    ready: ["studio_ready", "studio_ready_hint"],
    permission: ["studio_permission", "studio_private_hint"],
    reference: ["studio_listening", "studio_ready_hint"],
    recording: ["studio_recording", "studio_recording_hint"],
    stopping: ["studio_recording", "studio_recording_hint"],
    recorded: ["studio_recorded", "studio_recorded_hint"],
    playing: ["studio_playing", "studio_recorded_hint"],
    processing: ["studio_processing", "studio_processing_hint"],
  }[phase];
  const canRecord = !isOffline && !!availability?.available && !disabled;
  const showDuration = phase === "recording" || phase === "stopping" || take !== null;
  const duration = `0:${String(take?.seconds ?? seconds).padStart(2, "0")}`;
  const transition = reduced ? settled : luganiMotion.component;
  const translation = language === "en" && phrase.text === daily ? (code === "en" ? "" : english) : phrase.translation;
  const heard = result?.recognizedText.trim();
  const simulated = result?.provider === "simulation";
  return (
    <section className="speaking-studio">
      <header className="studio-heading">
        <Button variant="outline" onClick={requestLeave}><LuganiIcon name="caret-left" className="practice-directional" /><span>{t("practice")}</span></Button>
        <h1>{t("practice_feature")}</h1>
        <span className="practice-language"><LuganiIcon name="globe" />{new Intl.DisplayNames([language], { type: "language" }).of(code)}</span>
      </header>
      <Card className="studio-surface">
        <div className="studio-prompt">
          <p className="practice-kicker">{t("studio_prompt")}</p>
          <h2 lang={code} dir={direction}>{phrase.text}</h2>
          {translation && translation !== phrase.text && <p dir="auto">{translation}</p>}
          <div className="studio-actions">
            <Button variant="outline" disabled={busy || isOffline} onClick={() => playReference(1)}>
              <LuganiIcon name={phase === "reference" ? "x" : "speaker-high"} />{t(phase === "reference" ? "stop" : "studio_reference")}
            </Button>
            <Button variant="outline" disabled={busy || isOffline || phase === "reference"} onClick={() => playReference(.72)}>{t("studio_slow")}</Button>
            <Button variant="outline" disabled={busy} onClick={() => {
              stopPlayback();
              setPhase(take ? "recorded" : "ready");
              setDraft(phrase);
              setEditing(true);
            }}><LuganiIcon name="pencil-line" />{t("studio_edit")}</Button>
          </div>
        </div>

        <div className="studio-deck" data-phase={phase}>
          <div className="studio-dial">
            <motion.span className="studio-dial-rings" aria-hidden="true"
              animate={{ scale: phase === "recording" && !reduced ? [1, 1.10, 1] : 1 }}
              transition={phase === "recording" && !reduced ? { duration: 1.8, repeat: Infinity, ease: "easeInOut" } : transition} />
            <Button className="studio-mic" variant="plain"
              disabled={phase !== "recording" && (!canRecord || busy || !!take)}
              aria-label={t(phase === "recording" ? "studio_stop" : "studio_record")}
              onClick={phase === "recording" ? stopRecording : startRecording}>
              {phase === "recording" || phase === "stopping" ? <span className="studio-stop-glyph" aria-hidden="true" /> :
                <LuganiIcon name={result ? "check" : take ? "speaker-high" : "microphone"} />}
            </Button>
          </div>
          <motion.div key={phase} className="studio-status"
            initial={reduced ? false : { opacity: .65, y: 3 }} animate={{ opacity: 1, y: 0 }} transition={transition}>
            <div role="status" aria-live="polite">
              <strong>{t(status[0])}</strong>
              <p>{t(status[1])}</p>
            </div>
            {showDuration && <span className="studio-time" dir="ltr">{duration} {collecting && <small>/ 0:20</small>}</span>}
          </motion.div>
          {collecting && <Button variant="outline" onClick={discard}>{t("studio_cancel")}</Button>}
          {take && !result && <div className="studio-actions">
            <Button variant="outline" disabled={busy} onClick={playTake}><LuganiIcon name={phase === "playing" ? "x" : "play"} />{t(phase === "playing" ? "stop" : "studio_replay")}</Button>
            <Button variant="outline" disabled={busy} onClick={() => { discard(); playFeedback("select"); }}>{t("studio_try")}</Button>
            <Button disabled={!canRecord || busy} onClick={submit}>{t("studio_analyze")}</Button>
          </div>}
        </div>
        {isOffline ? <div className="studio-notice" role="status"><LuganiIcon name="globe" /><div><strong>{t("offline_only_title")}</strong><p>{t("offline_only_desc")}</p></div></div> :
          (!availability?.available || disabled) && <div className="studio-notice" role="status"><LuganiIcon name="globe" />
            <p>{t(availability === null ? "loading" : "pronunciation_feedback_disabled")}</p>
            {availability !== null && <Button variant="outline" onClick={() => { setDisabled(false); refresh(); }}>{t("retry")}</Button>}
          </div>}
        {error && <div className="studio-notice" role="alert"><LuganiIcon name="microphone" /><p>{t(error)}</p></div>}
      </Card>

      {result && <motion.div initial={reduced ? false : { opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }}
        transition={reduced ? settled : luganiMotion.celebration}>
        <Card className="studio-results">
          <div className="studio-result-heading">
            {heard && <div className="studio-score" aria-label={`${t("transcript_match")} ${result.pronunciationScore}%`}>
              <svg viewBox="0 0 76 76" aria-hidden="true">
                <circle cx="38" cy="38" r="33" />
                <motion.circle cx="38" cy="38" r="33" pathLength={1} strokeDasharray="1"
                  initial={reduced ? false : { strokeDashoffset: 1 }}
                  animate={{ strokeDashoffset: 1 - Math.max(0, Math.min(100, result.pronunciationScore)) / 100 }}
                  transition={reduced ? settled : luganiMotion.celebration} />
              </svg>
              <span aria-hidden="true">{result.pronunciationScore}%</span>
            </div>}
            <div><h2 tabIndex={-1} ref={resultHeading}>{t(heard ? "studio_finished" : "no_speech_recognized")}</h2>
              <p>{heard && <>{t("transcript_match")} · </>}{t("studio_take_duration")} <bdi>{duration}</bdi></p>
              {simulated && <p role="note">Simulated feedback · Development fixture</p>}
            </div>
          </div>
          <div className="studio-comparison">
            <div><strong>{t("studio_expected")}</strong><p lang={code} dir={direction}>{result.targetText}</p></div>
            <div><strong>{t("studio_recognized")}</strong><p lang={code} dir={direction}>{heard || "—"}</p></div>
          </div>
          {result.aiFeedback && <p className="studio-result-note" dir="auto">{result.aiFeedback}</p>}
          <div className="studio-actions">
            <Button variant="outline" onClick={playTake}><LuganiIcon name={phase === "playing" ? "x" : "play"} />{t(phase === "playing" ? "stop" : "studio_replay")}</Button>
            <Button variant="outline" onClick={() => { discard(); playFeedback("select"); }}>{t("studio_try")}</Button>
            <Button onClick={requestLeave}>{t("studio_return")}</Button>
          </div>
        </Card>
      </motion.div>}
      <details className="studio-privacy"><summary>{t("studio_privacy")}</summary>
        <p>{t("studio_local")}. {t("pronunciation_privacy")} {availability?.externalFeedback && t("pronunciation_external_feedback")}</p>
      </details>

      <Dialog open={editing} onOpenChange={setEditing}>
        <DialogContent open={editing} className="studio-dialog">
          <DialogTitle>{t("studio_edit")}</DialogTitle>
          <DialogDescription>{t("studio_edit_hint")}</DialogDescription>
          <form onSubmit={event => {
            event.preventDefault();
            if (!draft.text.trim()) return;
            if (draft.text.trim() !== phrase.text || draft.translation !== phrase.translation || draft.source !== phrase.source) discard();
            setPhrase({ ...draft, text: draft.text.trim() });
            setEditing(false);
          }}>
            <label htmlFor="studio-target">{t("target_sentence")}</label>
            <textarea id="studio-target" dir={direction} lang={code} rows={3} maxLength={1000} value={draft.text}
              onChange={event => setDraft({ ...draft, text: event.target.value, source: "manual" })} required />
            <label htmlFor="studio-translation">{t("translation_optional")}</label>
            <Input id="studio-translation" dir="auto" maxLength={1000} value={draft.translation}
              onChange={event => setDraft({ ...draft, translation: event.target.value })} />
            <label htmlFor="studio-card">{t("from_flashcards")}</label>
            <select id="studio-card" disabled={!flashcards.length} value=""
              onChange={event => {
                const card = flashcards.find(item => item._id === event.target.value);
                if (card) setDraft({ text: card.targetWord, translation: card.turkishTranslation, source: "flashcard" });
              }}>
              <option value="">{t(flashcards.length ? "select_flashcard_word" : "no_flashcards_available")}</option>
              {flashcards.map(card => <option key={card._id} dir={direction} value={card._id}>{card.targetWord}</option>)}
            </select>
            <div className="studio-actions">
              <DialogClose asChild><Button variant="outline">{t("cancel")}</Button></DialogClose>
              <Button type="submit" disabled={!draft.text.trim()}>{t("studio_finish_edit")}</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={confirmLeave} onOpenChange={setConfirmLeave}>
        <DialogContent open={confirmLeave} role="alertdialog">
          <DialogTitle>{t("studio_confirm_leave")}</DialogTitle>
          <DialogDescription>{t("studio_leave_body")}</DialogDescription>
          <div className="studio-actions">
            <DialogClose asChild><Button variant="outline">{t("studio_stay")}</Button></DialogClose>
            <Button onClick={() => { discard(); void navigate("/practice"); }}>{t("studio_leave")}</Button>
          </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}
