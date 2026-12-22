import { useSessionGuard } from "../utils/useSessionGuard";
import { getUserProgressKey } from "../utils/userKey";
import { usePracticeAvailability } from "../utils/usePracticeAvailability";
import { getOfflineQueueSession } from '../utils/queueSession';
import { targetLanguageCode } from '../utils/targetLanguage';
import { useState } from "react";
import { AlertCircle, CheckCircle2, Sparkles, WifiOff } from "lucide-react";
import { useLanguage } from "../context/LanguageContext";
import { useTargetLanguage } from "../context/TargetLanguageContext";
import { useNetwork } from "../context/NetworkContext";
import { useAuth } from "../context/AuthContext";
import { checkWriting } from "../api/aiCoachApi";
import { writingTopics } from "../data/writingTopics";
import { practiceDrafts } from "../utils/practiceDrafts";

import { ReportAction } from '../components/ReportAction';

const drafts = practiceDrafts<{ topic: string; text: string }>();

interface Feedback {
  reportProof?: string;
  score: number;
  grammar: number;
  vocabulary: number;
  clarity: number;
  assessment: string;
  corrected: string;
  mistakes: { original: string; correction: string; explanation: string }[];
}

function ScoreRing({ value, color, label }: { value: number; color: string; label: string }) {
  const r = 28;
  const circ = 2 * Math.PI * r;
  const offset = circ - (value / 100) * circ;
  return (
    <div className="flex flex-col items-center gap-2">
      <div className="relative w-16 h-16">
        <svg width="64" height="64" className="-rotate-90">
          <circle cx="32" cy="32" r={r} fill="none" stroke="var(--l-surface3)" strokeWidth="6" />
          <circle cx="32" cy="32" r={r} fill="none" stroke={color} strokeWidth="6" strokeDasharray={circ} strokeDashoffset={offset} strokeLinecap="round" className="transition-[stroke-dashoffset] duration-1000 motion-reduce:transition-none" />
        </svg>
        <div className="absolute inset-0 flex items-center justify-center">
          <span style={{ fontSize: "13px", fontWeight: 800, color }}>{value}</span>
        </div>
      </div>
      <span style={{ fontSize: "11px", color: "var(--l-muted)" }}>{label}</span>
    </div>
  );
}

export function WritingPracticePage() {
  const { language, t } = useLanguage();
  const { targetLanguage } = useTargetLanguage();
  const { isOffline } = useNetwork();
  const { user, token, isGuest } = useAuth();
  const captureSession = useSessionGuard(getUserProgressKey(user, isGuest, token), `${targetLanguage}:${language}`);
  const { availability, refresh } = usePracticeAvailability("ai-coach");
  const sessionRevision = getOfflineQueueSession().revision;

  const [, setDraftRevision] = useState(0);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [feedbackDisabled, setFeedbackDisabled] = useState(false);

  const targetCode = targetLanguageCode(targetLanguage);
  const topicsMap = writingTopics[language] || writingTopics['en'];
  const topics = topicsMap[targetCode] || topicsMap['en'];

  const scope = JSON.stringify([sessionRevision, targetLanguage, language]);
  const [feedbackScope, setFeedbackScope] = useState(scope);
  if (feedbackScope !== scope) {
    setFeedbackScope(scope);
    setError("");
    setFeedback(null);
    setLoading(false);
    setFeedbackDisabled(false);
  }
  const draft = drafts.read(targetLanguage);
  const text = draft?.text ?? "";
  const topic = draft?.topic ?? "";

  function setTopic(value: string) {
    drafts.write(targetLanguage, { topic: value, text: drafts.read(targetLanguage)?.text ?? "" });
    setDraftRevision(revision => revision + 1);
  }

  function setText(value: string) {
    drafts.write(targetLanguage, { topic: drafts.read(targetLanguage)?.topic ?? "", text: value });
    setDraftRevision(revision => revision + 1);
  }

  if (isOffline) {
    return (
      <div className="flex flex-col items-center justify-center text-center p-8 border rounded-2xl h-[450px]" style={{ background: "var(--l-surface)", borderColor: "var(--l-border)", color: "var(--l-text)" }}>
        <WifiOff size={48} className="text-amber-500 mb-4 animate-bounce" />
        <h2 style={{ fontSize: "20px", fontWeight: 800 }}>{t("offline_only_title")}</h2>
        <p style={{ fontSize: "14px", color: "var(--l-muted)", marginTop: "8px", maxWidth: "340px" }}>{t("offline_only_desc")}</p>
      </div>
    );
  }

  const handleSuggestTopic = () => {
    if (topics.length === 0) return;
    const randomIndex = Math.floor(Math.random() * topics.length);
    setTopic(topics[randomIndex]);
    setFeedback(null);
  };

  const wordCount = text.trim() ? text.trim().split(/\s+/).length : 0;
  const charCount = text.length;

  const handleSubmit = async () => {
    if (!topic.trim() || !text.trim() || text.trim().length < 20 || text.length > 1000 || topic.length > 200 || loading || feedbackDisabled || availability?.available !== true) return;

    const current = captureSession();
    setLoading(true);
    setError('');
    setFeedback(null);

    try {
      const response = await checkWriting({
        topic: topic,
        text: text,
        language: language,
        targetLanguage: targetLanguage
      });

      if (!current()) return;
      const finalResult: Feedback = {
        reportProof: response.reportProof,
        score: response.overallScore,
        grammar: response.grammarScore,
        vocabulary: response.vocabularyScore,
        clarity: response.clarityScore,
        assessment: response.feedback,
        corrected: response.improvedVersion,
        mistakes: response.corrections
      };

      setFeedback(finalResult);
    } catch (e) {
      if (!current()) return;
      const failure = e as { response?: { status?: number; data?: { message?: unknown; code?: unknown } }; message?: string };
      if (failure.response?.data?.code === "FEATURE_DISABLED") {
        setFeedbackDisabled(true);
        setError(t("writing_feedback_disabled"));
        return;
      }
      const status = failure.response?.status;
      const message = failure.response?.data?.message;
      setError(status === 429 ? t("practice_rate_limited") : status === 401 ? 'Your session has expired. Please sign in again.'
        : typeof message === 'string' && message.length <= 500 && (status && status < 500 || ['Writing evaluation is not configured yet.', 'Writing evaluation is temporarily unavailable. Please try again.', 'Writing provider returned an invalid evaluation.'].includes(message)) ? message
        : failure.message === 'The server returned an invalid writing evaluation.' ? failure.message
        : status ? 'The server could not evaluate your writing. Please try again.'
        : 'Cannot complete the writing request. Check your connection and try again.');
    } finally {
      if (current()) setLoading(false);
    }
  };

  return (
    <div className="p-6 max-w-3xl mx-auto space-y-6 animate-fade-in" style={{ background: "var(--l-bg)", minHeight: "100vh" }}>
      <div>
        <h1 style={{ color: "var(--l-text)", fontWeight: 600, fontSize: "clamp(1.9rem, 4vw, 2.65rem)" }}>{t('writing_practice')}</h1>
        <p style={{ fontSize: "14px", color: "var(--l-muted)", marginTop: "4px" }}>{t('writing_subtitle').replace('{lang}', t('lang_' + targetLanguage.toLowerCase()))}</p>
      </div>

      <p className="text-sm" style={{ color: "var(--l-muted)" }}>{t("ai_practice_privacy")} {t("writing_guidance")}</p>
      {(feedbackDisabled || availability?.available !== true) && <p role="status" className="lugani-offline">
        {availability === null ? t("loading") : t("writing_feedback_disabled")}
        {availability !== null && <button className="underline ml-2" onClick={() => { setFeedbackDisabled(false); refresh(); }}>{t("retry")}</button>}
      </p>}
      {error && <p role="alert" className="lugani-form-error rounded-lg p-3">{error}</p>}
      {/* Topic selector */}
      <div>
        <label htmlFor="writing-topic" className="block mb-2 font-semibold">{t('topic')}</label>
        <div className="flex flex-wrap gap-2">
          <div className="relative flex-1 min-w-36">
            <input
              id="writing-topic"
              maxLength={200}
              type="text"
              value={topic}
              onChange={(e) => setTopic(e.target.value)}
              placeholder={t('topic_placeholder')}
              className="form-input"
            />
          </div>
          <button
            onClick={handleSuggestTopic}
            className="btn-secondary flex items-center gap-2 font-bold shrink-0"
          >
            <Sparkles size={14} aria-hidden="true" />
            {t('suggest_topic')}
          </button>
        </div>
      </div>

      {/* Writing area */}
      <div>
        <div className="flex items-center justify-between mb-2">
          <label htmlFor="writing-draft" className="font-semibold">{t('your_writing')}</label>
          <div className="flex items-center gap-3">
            <span style={{ fontSize: "11px", color: wordCount >= 50 ? "var(--l-success)" : "var(--l-muted)" }}>{wordCount} {t('words')}</span>
            <span style={{ fontSize: "11px", color: "var(--l-subtle)" }}>{charCount} {t('chars')}</span>
          </div>
        </div>
        <textarea
          id="writing-draft"
          maxLength={1000}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={topic.trim() 
            ? t('write_about_topic').replace('{topic}', topic).replace('{lang}', t('lang_' + targetLanguage.toLowerCase())) 
            : t('write_about_your_topic').replace('{lang}', t('lang_' + targetLanguage.toLowerCase()))}
          rows={8}
          className="form-textarea resize-none"
          disabled={loading}
        />
        <button
          onClick={handleSubmit}
          disabled={!topic.trim() || !text.trim() || text.trim().length < 20 || text.length > 1000 || topic.length > 200 || loading || feedbackDisabled || availability?.available !== true}
          className="btn-primary mt-3"
        >
          {loading ? (<><div className="w-4 h-4 rounded-full border-2 border-white/30 border-t-white animate-spin" />{t('analyzing')}</>) : (<><Sparkles size={15} />{t('check_writing')}</>)}
        </button>
      </div>

      {feedback?.reportProof && <ReportAction key={feedback.reportProof} kind="writing" target={feedback.reportProof} />}
      {/* Feedback */}
      {feedback && (
        <div className="space-y-4 animate-fade-in">
          <div className="p-5 rounded-2xl" style={{ background: "linear-gradient(135deg, rgba(53,104,89,0.1), rgba(53,104,89,0.08))", border: "1px solid rgba(53,104,89,0.2)" }}>
            <div className="flex items-center justify-between mb-4">
              <div>
                <div style={{ fontSize: "14px", fontWeight: 700, color: "var(--l-text)" }}>{t('ai_feedback_label')}</div>
                <div style={{ fontSize: "12px", color: "var(--l-muted)" }}>{t('overall_assessment')}</div>
              </div>
              <div className="text-right">
                <div style={{ fontSize: "38px", fontWeight: 900, color: "var(--l-action)", lineHeight: 1 }}>{feedback.score}</div>
                <div style={{ fontSize: "11px", color: "var(--l-muted)" }}>/ 100</div>
              </div>
            </div>
            <p style={{ color: "var(--l-text2)", marginBottom: 16 }}>{feedback.assessment}</p>
            <div className="flex items-center justify-center gap-8">
              <ScoreRing value={feedback.grammar} color="var(--l-action)" label={t('grammar')} />
              <ScoreRing value={feedback.vocabulary} color="var(--l-success)" label={t('vocabulary')} />
              <ScoreRing value={feedback.clarity} color="var(--l-warning)" label={t('clarity')} />
            </div>
          </div>

          <div className="p-5 rounded-2xl" style={{ background: "var(--l-surface)", border: "1px solid color-mix(in srgb, var(--l-success) 30%, transparent)" }}>
            <div className="flex items-center gap-2 mb-3"><CheckCircle2 size={15} color="var(--l-success)" aria-hidden="true" /><span style={{ fontSize: "13px", fontWeight: 700, color: "var(--l-success)" }}>{t('corrected_version')}</span></div>
            <p style={{ fontSize: "14px", color: "var(--l-text2)", lineHeight: 1.8, fontStyle: "italic" }}>"{feedback.corrected}"</p>
          </div>

          {feedback.mistakes && feedback.mistakes.length > 0 && (
            <div className="p-5 rounded-2xl" style={{ background: "var(--l-surface)", border: "1px solid var(--l-border)" }}>
              <div className="flex items-center gap-2 mb-4"><AlertCircle size={15} color="var(--l-warning)" aria-hidden="true" /><span style={{ fontSize: "13px", fontWeight: 700, color: "var(--l-text)" }}>{t('mistakes')}</span></div>
              <div className="space-y-3">
                {feedback.mistakes.map((m, i) => (
                  <div key={i} className="p-4 rounded-xl" style={{ background: "var(--l-card-hover)", border: "1px solid var(--l-border-subtle)" }}>
                    <div className="flex items-start gap-2 mb-2 flex-wrap">
                      <span className="px-2 py-0.5 rounded-md" style={{ background: "var(--l-error-bg)", fontSize: "11px", color: "var(--l-error)", fontWeight: 600, textDecoration: "line-through" }}>{m.original}</span>
                      <span style={{ color: "var(--l-subtle)", fontSize: "12px" }}>→</span>
                      <span className="px-2 py-0.5 rounded-md" style={{ background: "var(--l-success-bg)", fontSize: "11px", color: "var(--l-success)", fontWeight: 600 }}>{m.correction}</span>
                    </div>
                    <p style={{ fontSize: "12px", color: "var(--l-muted)" }}>{m.explanation}</p>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
