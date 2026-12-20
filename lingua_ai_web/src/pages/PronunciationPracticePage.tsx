import { stopFeedback, suspendFeedback } from "../utils/soundService";
import { targetLanguageCode, targetLanguageTtsLocale } from '../utils/targetLanguage';
import { useState, useEffect, useRef, useLayoutEffect, useCallback } from "react";
import { Mic, Square, Sparkles, AlertCircle, Volume2, Loader, CheckCircle2, WifiOff } from "lucide-react";
import { useAuth } from "../context/AuthContext";
import { useLanguage } from "../context/LanguageContext";
import { useTargetLanguage } from "../context/TargetLanguageContext";
import { useNetwork } from "../context/NetworkContext";
import { assessPronunciation } from "../api/pronunciationApi";
import type { PronunciationAssessmentResult } from "../api/pronunciationApi";
import { useSessionGuard } from '../utils/useSessionGuard';
import { getUserProgressKey } from '../utils/userKey';
import { usePracticeAvailability } from '../utils/usePracticeAvailability';
import apiClient from "../api/apiClient";

interface Flashcard {
  _id: string;
  targetWord: string;
  turkishTranslation: string;
}

function ScoreRing({ value, color, label }: { value: number; color: string; label: string }) {
  const r = 36;
  const circ = 2 * Math.PI * r;
  const offset = circ - (value / 100) * circ;
  return (
    <div className="flex flex-col items-center gap-2">
      <div className="relative w-24 h-24">
        <svg width="96" height="96" className="-rotate-90">
          <circle cx="48" cy="48" r={r} fill="none" stroke="var(--l-surface3)" strokeWidth="8" />
          <circle cx="48" cy="48" r={r} fill="none" stroke={color} strokeWidth="8" strokeDasharray={circ} strokeDashoffset={offset} strokeLinecap="round" style={{ transition: "stroke-dashoffset 1s ease" }} />
        </svg>
        <div className="absolute inset-0 flex items-center justify-center">
          <span style={{ fontSize: "20px", fontWeight: 900, color }}>{value}</span>
        </div>
      </div>
      <span style={{ fontSize: "12px", fontWeight: 700, color: "var(--l-muted)" }}>{label}</span>
    </div>
  );
}

export function PronunciationPracticePage() {
  const { user, isGuest, token } = useAuth();
  const { t } = useLanguage();
  const { targetLanguage } = useTargetLanguage();
  const { isOffline } = useNetwork();
  const namespace = getUserProgressKey(user, isGuest, token);
  const captureSession = useSessionGuard(namespace, targetLanguage);
  const { availability, refresh } = usePracticeAvailability('pronunciation');

  // Mode/Source State
  const [sourceType, setSourceType] = useState<"manual" | "flashcard">("manual");
  const [targetText, setTargetText] = useState("");
  const [nativeTranslation, setNativeTranslation] = useState("");

  // Dynamic Sources Data
  const [flashcards, setFlashcards] = useState<Flashcard[]>([]);

  // Audio Recording State
  const [isRecording, setIsRecording] = useState(false);
  const [isStarting, setIsStarting] = useState(false);
  const [playingRecording, setPlayingRecording] = useState(false);
  useLayoutEffect(() => {
    if (isRecording || isStarting || playingRecording) return suspendFeedback();
  }, [isRecording, isStarting, playingRecording]);
  const [audioBlob, setAudioBlob] = useState<Blob | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [recordDuration, setRecordDuration] = useState(0);
  const [micPermissionError, setMicPermissionError] = useState<string | null>(null);
  
  // API Assessment State
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<PronunciationAssessmentResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [assessmentDisabled, setAssessmentDisabled] = useState(false);

  const generation = useRef(0);
  const capture = useRef<{ recorder: MediaRecorder; stream: MediaStream; timer: ReturnType<typeof setTimeout> } | null>(null);
  const upload = useRef<AbortController | null>(null);
  const playbackUrl = useRef<string | null>(null);

  const release = useCallback(() => {
    generation.current++;
    upload.current?.abort();
    upload.current = null;
    if (playbackUrl.current) URL.revokeObjectURL(playbackUrl.current);
    playbackUrl.current = null;
    const active = capture.current;
    capture.current = null;
    if (!active) return;
    clearTimeout(active.timer);
    active.recorder.onstop = null;
    active.recorder.ondataavailable = null;
    active.recorder.onerror = null;
    try {
      if (active.recorder.state !== 'inactive') active.recorder.stop();
    } finally {
      for (const track of active.stream.getTracks()) track.stop();
    }
  }, []);

  const discard = useCallback(() => {
    release();
    setIsRecording(false);
    setIsStarting(false);
    setPlayingRecording(false);
    setAudioBlob(null);
    setAudioUrl(null);
    setResult(null);
    setError(null);
    setMicPermissionError(null);
    setLoading(false);
  }, [release]);

  const [visibleSession, setVisibleSession] = useState(() => captureSession);
  if (visibleSession !== captureSession) {
    setVisibleSession(() => captureSession);
    setTargetText('');
    setNativeTranslation('');
    setFlashcards([]);
    setAssessmentDisabled(false);
    setIsRecording(false);
    setIsStarting(false);
    setAudioBlob(null);
    setAudioUrl(null);
    setResult(null);
    setError(null);
    setMicPermissionError(null);
    setLoading(false);
  }

  useLayoutEffect(() => () => {
    release();
    window.speechSynthesis?.cancel();
  }, [captureSession, release]);

  useEffect(() => {
    if (!isOffline || (!isRecording && !isStarting)) return;
    const cancel = window.setTimeout(discard, 0);
    return () => window.clearTimeout(cancel);
  }, [discard, isOffline, isRecording, isStarting]);

  const updateTarget = (text: string) => {
    if (text !== targetText) discard();
    setTargetText(text);
  };

  // Fetch Flashcards on load
  useEffect(() => {
    if (isOffline) return;
    let active = true;
    const fetchSources = async () => {
      try {
        if (user?.id && user.id !== "guest") {
          const fcRes = await apiClient.get(`/flashcards/all?targetLanguage=${targetLanguageCode(targetLanguage)}`);
          if (active) setFlashcards(fcRes.data || []);
        }
      } catch {
        if (active) setFlashcards([]);
      }
    };
    void fetchSources();
    return () => { active = false; };
  }, [isOffline, targetLanguage, user]);

  useEffect(() => {
    if (!isRecording) return;
    const timer = setInterval(() => setRecordDuration(previous => previous + 1), 1000);
    return () => clearInterval(timer);
  }, [isRecording]);

  // Text-To-Speech playback
  const handleListen = () => {
    if (isOffline || !targetText.trim()) return;
    stopFeedback();
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(targetText);
    const voiceCode = targetLanguageTtsLocale(targetLanguage);
    utterance.lang = voiceCode;

    // Load available voices
    const voices = window.speechSynthesis.getVoices();
    const voice = voices.find(v => v.lang.startsWith(voiceCode));
    if (voice) {
      utterance.voice = voice;
    }
    window.speechSynthesis.speak(utterance);
  };

  const stopRecording = () => {
    const recorder = capture.current?.recorder;
    if (recorder?.state === 'recording') recorder.stop();
  };

  const startRecording = async () => {
    if (isOffline || !availability?.available || assessmentDisabled || isStarting || isRecording) return;
    discard();
    const attempt = generation.current;
    const currentSession = captureSession();
    const current = () => generation.current === attempt && currentSession();
    setIsStarting(true);
    let stream: MediaStream | undefined;
    try {
      const mimeType = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus']
        .find(type => globalThis.MediaRecorder?.isTypeSupported(type));
      if (!mimeType || !navigator.mediaDevices?.getUserMedia) throw new Error('unsupported');
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!current()) return;
      const recordingStream = stream;
      const recorder = new MediaRecorder(recordingStream, { mimeType, audioBitsPerSecond: 128000 });
      const chunks: Blob[] = [];
      let bytes = 0;
      recorder.ondataavailable = ({ data }) => {
        if (!current() || data.size === 0) return;
        bytes += data.size;
        if (bytes <= 10 * 1024 * 1024) chunks.push(data);
        else stopRecording();
      };
      recorder.onstop = () => {
        for (const track of recordingStream.getTracks()) track.stop();
        if (capture.current?.recorder === recorder) {
          clearTimeout(capture.current.timer);
          capture.current = null;
        }
        if (!current()) return;
        setIsRecording(false);
        if (bytes > 0 && bytes <= 10 * 1024 * 1024) {
          const recording = new Blob(chunks, { type: recorder.mimeType || mimeType });
          playbackUrl.current = URL.createObjectURL(recording);
          setAudioBlob(recording);
          setAudioUrl(playbackUrl.current);
        } else {
          setError(t('failed_pronunciation'));
        }
      };
      recorder.onerror = () => {
        if (!current()) return;
        discard();
        setError(t('failed_pronunciation'));
      };
      recorder.start(250);
      capture.current = { recorder, stream, timer: setTimeout(stopRecording, 20000) };
      stream = undefined;
      setRecordDuration(0);
      setIsRecording(true);
    } catch (failure) {
      if (!current()) return;
      setMicPermissionError(t((failure as { name?: string }).name === 'NotAllowedError'
        ? 'mic_permission_denied' : 'mic_not_supported'));
    } finally {
      for (const track of stream?.getTracks() ?? []) track.stop();
      if (current()) setIsStarting(false);
    }
  };

  const handleSubmitAssessment = async () => {
    if (isOffline || !audioBlob || !targetText.trim() || !availability?.available || assessmentDisabled || upload.current) return;
    const controller = new AbortController();
    upload.current = controller;
    const currentSession = captureSession();
    const current = () => upload.current === controller && currentSession();

    setLoading(true);
    setError(null);
    setResult(null);

    const langCode = targetLanguageCode(targetLanguage);

    try {
      const assessment = await assessPronunciation({
        audio: audioBlob,
        targetText: targetText.trim(),
        targetLanguage: langCode,
        nativeTranslation: nativeTranslation.trim() || undefined,
        nativeLanguage: "tr",
        sourceType: sourceType,
      }, controller.signal);

      if (current()) setResult(assessment);
    } catch (error) {
      if (!current()) return;
      const code = (error as { response?: { data?: { code?: unknown } } })?.response?.data?.code;
      const status = (error as { response?: { status?: number } })?.response?.status;
      if (code === "FEATURE_DISABLED" || status === 503) setAssessmentDisabled(true);
      else if (status === 429) setError(t("practice_rate_limited"));
      else setError(t("failed_pronunciation"));
    } finally {
      if (current()) {
        upload.current = null;
        setLoading(false);
      }
    }
  };

  const getResultColor = (score: number) => {
    if (score >= 90) return "var(--l-success)";
    if (score >= 70) return "var(--l-warning)";
    return "var(--l-error)";
  };

  if (isOffline) {
    return (
      <div className="flex flex-col items-center justify-center text-center p-8 border rounded-2xl h-[450px]" style={{ background: "var(--l-surface)", borderColor: "var(--l-border)", color: "var(--l-text)" }}>
        <WifiOff size={48} className="text-amber-500 mb-4 animate-bounce" />
        <h2 style={{ fontSize: "20px", fontWeight: 800 }}>{t("offline_only_title")}</h2>
        <p style={{ fontSize: "14px", color: "var(--l-muted)", marginTop: "8px", maxWidth: "340px" }}>{t("offline_only_desc")}</p>
      </div>
    );
  }


  return (
    <div className="p-6 max-w-5xl mx-auto space-y-6 animate-fade-in" style={{ background: "var(--l-bg)", minHeight: "100vh" }}>
      <div>
        <h1 style={{ color: "var(--l-text)", fontWeight: 600, fontSize: "clamp(1.9rem, 4vw, 2.65rem)" }}>{t('pronunciation_practice')}</h1>
        <p style={{ fontSize: "14px", color: "var(--l-muted)", marginTop: "4px" }}>{t('pronunciation_subtitle')}</p>
        <p className="mt-2 text-sm" style={{ color: "var(--l-muted)" }}>
          {t("pronunciation_privacy")} {availability?.externalFeedback && t("pronunciation_external_feedback")}
        </p>
        {(!availability?.available || assessmentDisabled) && <p role="status" className="lugani-offline mt-3">
          {availability === null ? t("loading") : t("pronunciation_feedback_disabled")}
          {availability !== null && <button className="underline" onClick={() => { setAssessmentDisabled(false); refresh(); }}>{t("retry")}</button>}
        </p>}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-12 gap-6 items-start">
        {/* Left Column: Source selector, Input card, and practice area (Spans 7 of 12) */}
        <div className="md:col-span-7 space-y-6">
          
          {/* Source Tabs */}
          <div className="flex gap-2 p-1.5 rounded-xl w-full" style={{ background: "var(--l-surface2)", border: "1px solid var(--l-border)" }}>
            {(["manual", "flashcard"] as const).map((type) => (
              <button
                key={type}
                onClick={() => { if (type !== sourceType) { discard(); setSourceType(type); setTargetText(''); setNativeTranslation(''); } }}
                className="flex-1 py-2 px-4 rounded-lg text-sm font-bold capitalize transition-all"
                style={{
                  background: sourceType === type ? "var(--l-surface)" : "transparent",
                  color: sourceType === type ? "var(--l-action)" : "var(--l-muted)",
                  boxShadow: sourceType === type ? "0 4px 12px rgba(99, 102, 241, 0.08)" : "none",
                  cursor: "pointer"
                }}
              >
                {type === "manual" ? t('manual_input') : t('from_flashcards')}
              </button>
            ))}
          </div>

          {/* Input Area Card */}
          <div className="p-6 rounded-2xl space-y-5" style={{ background: "var(--l-surface)", border: "1px solid var(--l-border)", boxShadow: "0 4px 20px rgba(0,0,0,0.02)" }}>
            {sourceType === "manual" ? (
              <div className="space-y-3.5 animate-fade-in">
                <label htmlFor="pronunciation-target" style={{ fontSize: "11px", fontWeight: 800, color: "var(--l-muted)", textTransform: "uppercase", letterSpacing: "0.05em" }}>{t('target_sentence')}</label>
                <textarea
                  id="pronunciation-target"
                  maxLength={1000}
                  value={targetText}
                  onChange={(e) => updateTarget(e.target.value)}
                  placeholder={`${t('target_sentence')}...`}
                  rows={3}
                  className="form-textarea resize-none"
                />
                
                <label style={{ fontSize: "11px", fontWeight: 800, color: "var(--l-muted)", textTransform: "uppercase", letterSpacing: "0.05em" }}>{t('translation_optional')}</label>
                <input
                  type="text"
                  value={nativeTranslation}
                  onChange={(e) => setNativeTranslation(e.target.value)}
                  placeholder={t('translation_optional_placeholder')}
                  className="form-input"
                />
              </div>
            ) : (
              <div className="space-y-3.5 animate-fade-in">
                <label style={{ fontSize: "11px", fontWeight: 800, color: "var(--l-muted)", textTransform: "uppercase", letterSpacing: "0.05em" }}>{t('select_flashcard_word')}</label>
                {flashcards.length === 0 ? (
                  <div className="p-8 text-center rounded-xl" style={{ background: "var(--l-surface2)", color: "var(--l-muted)", fontSize: "14px" }}>
                    {t('no_flashcards_available')}
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 max-h-48 overflow-y-auto pr-1">
                    {flashcards.map((card) => (
                      <button
                        key={card._id}
                        onClick={() => {
                          updateTarget(card.targetWord);
                          setNativeTranslation(card.turkishTranslation);
                        }}
                        className="p-3.5 rounded-xl text-left transition-all border flex flex-col hover:bg-[var(--l-card-hover)] cursor-pointer"
                        style={{
                          background: targetText === card.targetWord ? "rgba(53,104,89,0.06)" : "transparent",
                          borderColor: targetText === card.targetWord ? "var(--l-action)" : "var(--l-border)",
                          color: "var(--l-text)",
                        }}
                      >
                        <span className="font-bold text-sm">{card.targetWord}</span>
                        <span className="text-xs" style={{ color: "var(--l-muted)" }}>{card.turkishTranslation}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Active Speaking Practice Panel */}
          {targetText.trim() && (
            <div className="p-8 rounded-2xl space-y-6 text-center animate-fade-in" style={{ background: "var(--l-surface)", border: "1px solid var(--l-border)", boxShadow: "0 10px 30px rgba(0,0,0,0.02)" }}>
              <div className="space-y-2.5">
                <h2
                  dir={targetLanguage === 'Arabic' ? 'rtl' : 'ltr'}
                  style={{ fontSize: "32px", fontWeight: 900, color: "var(--l-text)", lineHeight: 1.2, letterSpacing: "-0.015em", textAlign: targetLanguage === 'Arabic' ? 'right' : 'center' }}
                >
                  "{targetText}"
                </h2>
                <p className="lugani-muted">{t("practice_phrase")}</p>
                {nativeTranslation && (
                  <p style={{ fontSize: "15px", color: "var(--l-muted)", fontWeight: 500 }}>({nativeTranslation})</p>
                )}
              </div>

              {/* Action Buttons: Listen & Record */}
              <div className="flex flex-wrap items-center justify-center gap-3">
                <button
                  onClick={handleListen}
                  className="btn-secondary py-3 px-6 text-xs font-bold"
                  style={{ border: "1px solid rgba(99, 102, 241, 0.4)", color: "var(--l-action)" }}
                >
                  <Volume2 size={16} />
                  {t('listen')}
                </button>

                {!isRecording ? (
                  <button
                    onClick={startRecording}
                    disabled={!availability?.available || assessmentDisabled || isStarting || loading}
                    className="btn-primary py-3 px-6 text-xs font-bold shadow-lg shadow-indigo-500/20"
                  >
                    <Mic size={16} />
                    {t('record')}
                  </button>
                ) : (
                  <button
                    onClick={stopRecording}
                    aria-label={t("stop")}
                    className="btn-danger py-3 px-6 text-xs font-bold animate-pulse shadow-lg shadow-red-500/25"
                  >
                    <Square size={16} fill="white" />
                    {t('stop')} ({recordDuration}s)
                  </button>
                )}
              </div>

              {/* Error messages */}
              {micPermissionError && (
                <div role="alert" className="lugani-form-error flex items-center gap-2 p-4 rounded-xl text-sm">
                  <AlertCircle size={16} className="shrink-0" />
                  <span className="text-left font-semibold">{micPermissionError}</span>
                </div>
              )}

              {audioUrl && !isRecording && (
                <div className="pt-5 border-t space-y-4 animate-fade-in" style={{ borderColor: "var(--l-border-subtle)" }}>
                  <div role="status" className="flex items-center justify-center gap-2 text-sm font-semibold"
                    style={{ color: "var(--l-success)" }}>
                    <CheckCircle2 size={16} aria-hidden="true" />
                    <span>{t("recording_ready")}</span>
                  </div>
                  <audio className="w-full" controls preload="metadata" src={audioUrl} aria-label={t("your_recording")}
                    onPlay={() => setPlayingRecording(true)} onPause={() => setPlayingRecording(false)}
                    onEnded={() => setPlayingRecording(false)} onEmptied={() => setPlayingRecording(false)} />
                  <button type="button" className="btn-secondary" onClick={discard}>{t("discard_recording")}</button>

                  <button
                    onClick={handleSubmitAssessment}
                    disabled={loading || !availability?.available || assessmentDisabled}
                    className="w-full btn-primary py-3.5 text-xs font-bold shadow-xl shadow-indigo-600/15"
                  >
                    {loading ? (
                      <>
                        <Loader size={16} className="animate-spin" />
                        {t('analyzing_speech')}
                      </>
                    ) : (
                      <>
                        <Sparkles size={16} />
                        {t('submit_for_assessment')}
                      </>
                    )}
                  </button>
                </div>
              )}

              {/* Helpful tip if not recorded yet */}
              {!audioUrl && !isRecording && (
                <p className="text-[11px] text-gray-400 font-medium">{t('click_record_tip')}</p>
              )}
            </div>
          )}
        </div>

        {/* Right Column: Waiting State OR Assessment Results (Spans 5 of 12) */}
        <div className="md:col-span-5">
          {loading && (
            <div className="p-8 rounded-2xl flex flex-col items-center justify-center space-y-4 animate-fade-in" style={{ background: "var(--l-surface)", border: "1px solid var(--l-border)", minHeight: "360px" }}>
              <div className="relative w-14 h-14">
                <div className="absolute inset-0 rounded-full border-4 border-indigo-100 dark:border-indigo-950" />
                <div className="absolute inset-0 rounded-full border-4 border-indigo-500 border-t-transparent animate-spin" />
              </div>
              <span className="font-bold text-sm" style={{ color: "var(--l-text)" }}>{t('analyzing_speech')}</span>
              <p className="text-xs text-center leading-relaxed" style={{ color: "var(--l-muted)", maxWidth: "240px" }}>{t('analyzing_speech_desc')}</p>
            </div>
          )}

          {error && !loading && (
            <div className="p-6 rounded-2xl space-y-4 text-center animate-fade-in border" style={{ background: "var(--l-surface)", borderColor: "#EF4444" }}>
              <AlertCircle size={36} className="mx-auto text-red-500" />
              <h3 className="font-bold text-sm text-red-600">{t('evaluation_failed')}</h3>
              <p className="text-xs leading-relaxed" style={{ color: "var(--l-text)" }}>{error}</p>
              <p className="text-[10px]" style={{ color: "var(--l-muted)" }}>Pronunciation feedback is temporarily unavailable. Check your connection and try again.</p>
            </div>
          )}

          {result && !loading && (
            <div className="p-6 rounded-2xl space-y-5 animate-fade-in border" style={{ background: "var(--l-surface)", borderColor: "var(--l-border)" }}>
              <h3 className="font-bold text-sm text-center border-b pb-3" style={{ color: "var(--l-text)", borderColor: "var(--l-border-subtle)" }}>{t('assessment_result')}</h3>
              
              <div className="flex justify-center">
                <ScoreRing
                  value={result.pronunciationScore}
                  color={getResultColor(result.pronunciationScore)}
                  label={t('transcript_match')}
                />
              </div>

              {/* Text Comparisons */}
              <div className="space-y-3 text-xs">
                <div className="p-3.5 rounded-xl space-y-1" style={{ background: "var(--l-surface2)" }}>
                  <span className="text-[10px] font-bold text-indigo-500 uppercase tracking-widest">{t('expected')}</span>
                  <div
                    dir={targetLanguage === 'Arabic' ? 'rtl' : 'ltr'}
                    className="font-bold text-sm"
                    style={{ color: "var(--l-text)", textAlign: targetLanguage === 'Arabic' ? 'right' : 'left' }}
                  >
                    {result.targetText}
                  </div>
                </div>

                <div className="p-3.5 rounded-xl space-y-1" style={{ background: "var(--l-surface2)" }}>
                  <span className="text-[10px] font-bold uppercase tracking-widest" style={{ color: getResultColor(result.pronunciationScore) }}>{t('transcribed')}</span>
                  <div
                    dir={targetLanguage === 'Arabic' ? 'rtl' : 'ltr'}
                    className="font-bold text-sm"
                    style={{ color: "var(--l-text)", textAlign: targetLanguage === 'Arabic' ? 'right' : 'left' }}
                  >
                    {result.recognizedText || t("no_speech_recognized")}
                  </div>
                </div>
              </div>

              {/* Gemini Feedback */}
              <div className="p-4 rounded-xl border space-y-2" style={{ background: "rgba(53,104,89,0.03)", borderColor: "rgba(53,104,89,0.15)" }}>
                <div className="flex items-center gap-1.5 text-indigo-600">
                  <Sparkles size={13} />
                  <span className="text-[10px] font-bold uppercase tracking-wider">{t('ai_coaching_feedback')}</span>
                </div>
                <p className="text-xs leading-relaxed font-semibold" style={{ color: "var(--l-text2)" }}>{result.aiFeedback}</p>
              </div>


            </div>
          )}

          {!result && !loading && !error && (
            <div className="p-8 rounded-2xl text-center border border-dashed flex flex-col items-center justify-center space-y-3 min-h-[360px]" style={{ borderColor: "var(--l-border)", color: "var(--l-muted)", background: "var(--l-surface)" }}>
              <Mic size={32} className="opacity-30" />
              <div className="font-bold text-sm" style={{ color: "var(--l-text)" }}>{t('waiting_for_speech')}</div>
              <p className="text-xs leading-relaxed max-w-[220px]" style={{ color: "var(--l-muted)" }}>{t('waiting_for_speech_desc')}</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
