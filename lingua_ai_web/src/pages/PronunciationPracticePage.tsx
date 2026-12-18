import { targetLanguageCode, targetLanguageTtsLocale } from '../utils/targetLanguage';
import { useState, useEffect, useRef } from "react";
import { Mic, Square, Sparkles, AlertCircle, Volume2, Loader, CheckCircle2, WifiOff } from "lucide-react";
import { useAuth } from "../context/AuthContext";
import { useLanguage } from "../context/LanguageContext";
import { useTargetLanguage } from "../context/TargetLanguageContext";
import { useNetwork } from "../context/NetworkContext";
import { assessPronunciation } from "../api/pronunciationApi";
import type { PronunciationAssessmentResult } from "../api/pronunciationApi";
import apiClient from "../api/apiClient";

interface Flashcard {
  _id: string;
  targetWord: string;
  turkishTranslation: string;
}

function ScoreRing({ value, color, label }: { value: number; color: string; label: string }) {
  const r = 46;
  const circ = 2 * Math.PI * r;
  const offset = circ - (value / 100) * circ;
  return (
    <div className="score-ring">
      <div className="score-ring__dial score-ring__dial--lg">
        <svg width="112" height="112" viewBox="0 0 112 112" className="-rotate-90" aria-hidden="true">
          <circle cx="56" cy="56" r={r} fill="none" stroke="var(--l-surface3)" strokeWidth="10" />
          <circle className="score-ring__arc" cx="56" cy="56" r={r} fill="none" stroke={color} strokeWidth="10" strokeDasharray={circ} strokeDashoffset={offset} strokeLinecap="round" style={{ ["--circ" as string]: circ }} />
        </svg>
        <span className="score-ring__value ui-number" style={{ fontSize: "1.8rem", color }}>{value}</span>
      </div>
      <span className="ui-title" style={{ color }}>{label}</span>
    </div>
  );
}

export function PronunciationPracticePage() {
  const { user } = useAuth();
  const { t } = useLanguage();
  const { targetLanguage } = useTargetLanguage();
  const { isOffline } = useNetwork();

  // Mode/Source State
  const [sourceType, setSourceType] = useState<"manual" | "flashcard">("manual");
  const [targetText, setTargetText] = useState("");
  const [nativeTranslation, setNativeTranslation] = useState("");

  // Dynamic Sources Data
  const [flashcards, setFlashcards] = useState<Flashcard[]>([]);

  // Audio Recording State
  const [isRecording, setIsRecording] = useState(false);
  const [audioBlob, setAudioBlob] = useState<Blob | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [recordDuration, setRecordDuration] = useState(0);
  const [micPermissionError, setMicPermissionError] = useState<string | null>(null);
  
  // API Assessment State
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<PronunciationAssessmentResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);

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
      } catch (e) {
        console.error("Failed to load pronunciation sources", e);
      }
    };
    void fetchSources();
    return () => { active = false; };
  }, [isOffline, targetLanguage, user]);

  // Reset audio & results when targetText changes
  useEffect(() => {
    setAudioBlob(null);
    setAudioUrl(null);
    setResult(null);
    setError(null);
  }, [targetText]);

  // Reset targetText & translation on sourceType switch
  useEffect(() => {
    setTargetText("");
    setNativeTranslation("");
  }, [sourceType]);

  // Timer for recording duration
  useEffect(() => {
    if (isRecording) {
      setRecordDuration(0);
      timerRef.current = setInterval(() => {
        setRecordDuration((prev) => prev + 1);
      }, 1000);
    } else {
      if (timerRef.current) clearInterval(timerRef.current);
    }
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [isRecording]);

  // Text-To-Speech playback
  const handleListen = () => {
    if (isOffline || !targetText.trim()) return;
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

  const startRecording = async () => {
    if (isOffline) return;
    setMicPermissionError(null);
    setAudioBlob(null);
    setAudioUrl(null);
    setResult(null);
    setError(null);

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const options = MediaRecorder.isTypeSupported("audio/webm")
        ? { mimeType: "audio/webm" }
        : undefined;

      const mediaRecorder = new MediaRecorder(stream, options);
      mediaRecorderRef.current = mediaRecorder;
      audioChunksRef.current = [];

      mediaRecorder.ondataavailable = (event) => {
        if (event.data.size > 0) {
          audioChunksRef.current.push(event.data);
        }
      };

      mediaRecorder.onstop = () => {
        const audioBlob = new Blob(audioChunksRef.current, { type: mediaRecorder.mimeType || "audio/webm" });
        const audioUrl = URL.createObjectURL(audioBlob);
        setAudioBlob(audioBlob);
        setAudioUrl(audioUrl);

        // Turn off microphone tracks
        stream.getTracks().forEach((track) => track.stop());
      };

      mediaRecorder.start();
      setIsRecording(true);
    } catch (e: any) {
      console.error(e);
      if (e.name === "NotAllowedError" || e.name === "PermissionDeniedError") {
        setMicPermissionError(t('mic_permission_denied'));
      } else {
        setMicPermissionError(t('mic_not_supported'));
      }
    }
  };

  const stopRecording = () => {
    if (mediaRecorderRef.current && isRecording) {
      mediaRecorderRef.current.stop();
      setIsRecording(false);
    }
  };

  const handleSubmitAssessment = async () => {
    if (isOffline || !audioBlob || !targetText.trim()) return;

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
      });

      setResult(assessment);
    } catch (e: any) {
      console.error(e);
      setError(e.response?.data?.message || t('failed_pronunciation'));
    } finally {
      setLoading(false);
    }
  };

  const getResultColor = (score: number) => {
    if (score >= 90) return "var(--l-positive)"; // Green
    if (score >= 70) return "var(--l-highlight-text)"; // Orange
    return "var(--l-negative)"; // Red
  };

  if (isOffline) {
    return (
      <div className="ui-empty ui-bubble">
        <span className="ui-icon-tile ui-icon-tile--highlight ui-empty__icon"><WifiOff size={26} /></span>
        <h2>{t("offline_only_title")}</h2>
        <p className="ui-meta max-w-sm">{t("offline_only_desc")}</p>
      </div>
    );
  }

  return (
    <div className="page">
      <header className="page-head ui-rise">
        <h1>{t('pronunciation_practice')}</h1>
        <p className="ui-lede">{t('pronunciation_subtitle')}</p>
      </header>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left column: source, input and practice */}
        <div className="lg:col-span-7 space-y-5">

          {/* Source tabs */}
          <div className="auth-tabs" style={{ marginBottom: 0 }} role="tablist">
            {(["manual", "flashcard"] as const).map((type) => (
              <button
                key={type}
                role="tab"
                aria-selected={sourceType === type}
                onClick={() => setSourceType(type)}
                className={`auth-tab${sourceType === type ? " is-active" : ""}`}
              >
                {type === "manual" ? t('manual_input') : t('from_flashcards')}
              </button>
            ))}
          </div>

          {/* Input */}
          <div className="ui-card">
            {sourceType === "manual" ? (
              <div className="space-y-4 animate-fade-in">
                <div>
                  <label className="composer__label" htmlFor="pron-target">{t('target_sentence')}</label>
                  <textarea
                    id="pron-target"
                    value={targetText}
                    onChange={(e) => setTargetText(e.target.value)}
                    placeholder={`${t('target_sentence')}...`}
                    rows={3}
                    className="form-textarea resize-none"
                  />
                </div>
                <div>
                  <label className="composer__label" htmlFor="pron-translation">{t('translation_optional')}</label>
                  <input
                    id="pron-translation"
                    type="text"
                    value={nativeTranslation}
                    onChange={(e) => setNativeTranslation(e.target.value)}
                    placeholder={t('translation_optional_placeholder')}
                    className="form-input"
                  />
                </div>
              </div>
            ) : (
              <div className="space-y-3 animate-fade-in">
                <span className="composer__label">{t('select_flashcard_word')}</span>
                {flashcards.length === 0 ? (
                  <div className="pron-empty">
                    {t('no_flashcards_available')}
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 max-h-56 overflow-y-auto pr-1">
                    {flashcards.map((card) => (
                      <button
                        key={card._id}
                        onClick={() => {
                          setTargetText(card.targetWord);
                          setNativeTranslation(card.turkishTranslation);
                        }}
                        className={`pron-word ui-press${targetText === card.targetWord ? " is-selected" : ""}`}
                      >
                        <span className="pron-word__target">{card.targetWord}</span>
                        <span className="ui-meta">{card.turkishTranslation}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Speaking practice */}
          {targetText.trim() && (
            <div className="pron-stage ui-bubble ui-rise">
              <div className="space-y-2">
                <span className="ui-chip ui-chip--action">{t('practice_phrase')}</span>
                <h2
                  dir={targetLanguage === 'Arabic' ? 'rtl' : 'ltr'}
                  className="pron-stage__phrase"
                  style={{ textAlign: targetLanguage === 'Arabic' ? 'right' : 'center' }}
                >
                  "{targetText}"
                </h2>
                {nativeTranslation && (
                  <p className="ui-meta" style={{ fontSize: "1rem" }}>({nativeTranslation})</p>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-center gap-3">
                <button
                  onClick={handleListen}
                  className="btn-secondary pron-btn"
                >
                  <Volume2 size={18} />
                  {t('listen')}
                </button>

                {!isRecording ? (
                  <button
                    onClick={startRecording}
                    disabled={loading}
                    className="btn-primary pron-btn"
                  >
                    <Mic size={18} />
                    {t('record')}
                  </button>
                ) : (
                  <button
                    onClick={stopRecording}
                    className="btn-danger pron-btn pron-btn--recording"
                  >
                    <Square size={16} fill="currentColor" />
                    {t('stop')} ({recordDuration}s)
                  </button>
                )}
              </div>

              {micPermissionError && (
                <div className="ui-alert flex items-center gap-2 max-w-md mx-auto text-left">
                  <AlertCircle size={17} className="shrink-0" />
                  <span>{micPermissionError}</span>
                </div>
              )}

              {audioUrl && !isRecording && (
                <div className="pron-ready animate-fade-in">
                  <div className="ui-chip ui-chip--positive mx-auto">
                    <CheckCircle2 size={14} />
                    <span>Recording ready for assessment</span>
                  </div>

                  <button
                    onClick={handleSubmitAssessment}
                    disabled={loading}
                    className="w-full btn-primary quiz-cta"
                  >
                    {loading ? (
                      <>
                        <Loader size={17} className="animate-spin" />
                        {t('analyzing_speech')}
                      </>
                    ) : (
                      <>
                        <Sparkles size={17} />
                        {t('submit_for_assessment')}
                      </>
                    )}
                  </button>
                </div>
              )}

              {!audioUrl && !isRecording && (
                <p className="ui-meta">{t('click_record_tip')}</p>
              )}
            </div>
          )}
        </div>

        {/* Right column: waiting state or results */}
        <div className="lg:col-span-5">
          {loading && (
            <div className="pron-side ui-card animate-fade-in">
              <div className="spinner" style={{ width: 52, height: 52, borderWidth: 4 }} />
              <span className="ui-title">{t('analyzing_speech')}</span>
              <p className="ui-meta max-w-[260px]">{t('analyzing_speech_desc')}</p>
            </div>
          )}

          {error && !loading && (
            <div className="pron-side ui-card pron-side--error ui-shake">
              <span className="ui-icon-tile ui-icon-tile--negative ui-empty__icon"><AlertCircle size={26} /></span>
              <h3 className="text-[var(--l-negative)]">{t('evaluation_failed')}</h3>
              <p className="text-sm">{error}</p>
              <p className="ui-meta">Pronunciation feedback is temporarily unavailable. Check your connection and try again.</p>
            </div>
          )}

          {result && !loading && (
            <div className="ui-card space-y-5 ui-rise">
              <h3 className="ui-title text-center pb-3 border-b-[1.5px] border-[var(--l-border-subtle)]">{t('assessment_result')}</h3>

              <div className="flex justify-center ui-pop">
                <ScoreRing
                  value={result.pronunciationScore}
                  color={getResultColor(result.pronunciationScore)}
                  label={result.result === "correct" ? t('excellent') : result.result === "almost" ? t('good_job') : t('retry')}
                />
              </div>

              <div className="space-y-2.5">
                <div className="pron-compare">
                  <span className="pron-compare__label">{t('expected')}</span>
                  <div
                    dir={targetLanguage === 'Arabic' ? 'rtl' : 'ltr'}
                    className="pron-compare__text"
                    style={{ textAlign: targetLanguage === 'Arabic' ? 'right' : 'left' }}
                  >
                    {result.targetText}
                  </div>
                </div>

                <div className="pron-compare">
                  <span className="pron-compare__label" style={{ color: getResultColor(result.pronunciationScore) }}>{t('transcribed')}</span>
                  <div
                    dir={targetLanguage === 'Arabic' ? 'rtl' : 'ltr'}
                    className="pron-compare__text"
                    style={{ textAlign: targetLanguage === 'Arabic' ? 'right' : 'left' }}
                  >
                    {result.recognizedText || "(No speech detected)"}
                  </div>
                </div>
              </div>

              <div className="pron-ai ui-bubble">
                <div className="flex items-center gap-1.5 text-[var(--l-action-text)]">
                  <Sparkles size={14} />
                  <span className="text-xs font-bold">{t('ai_coaching_feedback')}</span>
                </div>
                <p className="text-sm leading-relaxed text-[var(--l-text2)]">{result.aiFeedback}</p>
              </div>
            </div>
          )}

          {!result && !loading && !error && (
            <div className="pron-side pron-side--waiting">
              <span className="ui-icon-tile ui-empty__icon"><Mic size={26} /></span>
              <div className="ui-title">{t('waiting_for_speech')}</div>
              <p className="ui-meta max-w-[240px]">{t('waiting_for_speech_desc')}</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
