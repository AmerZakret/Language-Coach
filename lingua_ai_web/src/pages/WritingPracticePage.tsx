import { getOfflineQueueSession, isSessionCurrent } from '../utils/queueSession';
import { targetLanguageCode } from '../utils/targetLanguage';
import { useState, useEffect } from "react";
import { AlertCircle, CheckCircle2, Sparkles, WifiOff } from "lucide-react";
import { useLanguage } from "../context/LanguageContext";
import { useTargetLanguage } from "../context/TargetLanguageContext";
import { useNetwork } from "../context/NetworkContext";
import { useAuth } from "../context/AuthContext";
import { checkWriting } from "../api/aiCoachApi";
import { writingTopics } from "../data/writingTopics";

interface Feedback {
  score: number;
  grammar: number;
  vocabulary: number;
  clarity: number;
  assessment: string;
  corrected: string;
  mistakes: { original: string; correction: string; explanation: string }[];
}

function ScoreRing({ value, color, label }: { value: number; color: string; label: string }) {
  const r = 30;
  const circ = 2 * Math.PI * r;
  const offset = circ - (value / 100) * circ;
  return (
    <div className="score-ring">
      <div className="score-ring__dial">
        <svg width="72" height="72" viewBox="0 0 72 72" className="-rotate-90" aria-hidden="true">
          <circle cx="36" cy="36" r={r} fill="none" stroke="var(--l-surface3)" strokeWidth="7" />
          <circle className="score-ring__arc" cx="36" cy="36" r={r} fill="none" stroke={color} strokeWidth="7" strokeDasharray={circ} strokeDashoffset={offset} strokeLinecap="round" style={{ ["--circ" as string]: circ }} />
        </svg>
        <span className="score-ring__value ui-number">{value}</span>
      </div>
      <span className="ui-meta">{label}</span>
    </div>
  );
}

export function WritingPracticePage() {
  const { language, t } = useLanguage();
  const { targetLanguage } = useTargetLanguage();
  const { isOffline } = useNetwork();
  useAuth(); // Session changes must also clear pending writing UI state.
  const sessionRevision = getOfflineQueueSession().revision;

  const [topic, setTopic] = useState("");
  const [text, setText] = useState("");
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const targetCode = targetLanguageCode(targetLanguage);
  const topicsMap = writingTopics[language] || writingTopics['en'];
  const topics = topicsMap[targetCode] || topicsMap['en'];

  useEffect(() => {
    setTopic("");
    setError("");
    setFeedback(null);
    setText("");
    setLoading(false);
  }, [targetLanguage, topics, sessionRevision]);

  if (isOffline) {
    return (
      <div className="ui-empty ui-bubble">
        <span className="ui-icon-tile ui-icon-tile--highlight ui-empty__icon"><WifiOff size={26} /></span>
        <h2>{t("offline_only_title")}</h2>
        <p className="ui-meta max-w-sm">{t("offline_only_desc")}</p>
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
    if (!topic.trim() || !text.trim() || text.length < 20 || loading) return;

    const session = getOfflineQueueSession();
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

      if (!isSessionCurrent(session)) return;
      const finalResult: Feedback = {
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
      if (!isSessionCurrent(session)) return;
      const failure = e as { response?: { status?: number; data?: { message?: unknown } }; message?: string };
      const status = failure.response?.status;
      const message = failure.response?.data?.message;
      setError(status === 401 ? 'Your session has expired. Please sign in again.'
        : typeof message === 'string' && message.length <= 500 && (status && status < 500 || ['Writing evaluation is not configured yet.', 'Writing evaluation is temporarily unavailable. Please try again.', 'Writing provider returned an invalid evaluation.'].includes(message)) ? message
        : failure.message === 'The server returned an invalid writing evaluation.' ? failure.message
        : status ? 'The server could not evaluate your writing. Please try again.'
        : 'Cannot complete the writing request. Check your connection and try again.');
    } finally {
      if (isSessionCurrent(session)) setLoading(false);
    }
  };

  return (
    <div className="page page--narrow">
      <header className="page-head ui-rise">
        <h1>{t('writing_practice')}</h1>
        <p className="ui-lede">{t('writing_subtitle').replace('{lang}', t('lang_' + targetLanguage.toLowerCase()))}</p>
      </header>

      {error && <p role="alert" className="ui-alert ui-shake">{error}</p>}

      {/* Composer */}
      <section className="composer ui-bubble ui-rise" style={{ ["--i" as string]: 1 }}>
        <div className="composer__topic">
          <label className="composer__label" htmlFor="writing-topic">{t('topic')}</label>
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              id="writing-topic"
              type="text"
              value={topic}
              onChange={(e) => setTopic(e.target.value)}
              placeholder={t('topic_placeholder')}
              className="form-input flex-1"
            />
            <button
              onClick={handleSuggestTopic}
              className="btn-secondary shrink-0"
            >
              <Sparkles size={15} className="text-[var(--l-highlight-text)]" />
              {t('suggest_topic')}
            </button>
          </div>
        </div>

        <div className="composer__body">
          <div className="flex items-center justify-between mb-2">
            <label className="composer__label" htmlFor="writing-text">{t('your_writing')}</label>
            <div className="flex items-center gap-3 ui-number">
              <span className={`ui-meta${wordCount >= 50 ? " composer__count--ok" : ""}`}>{wordCount} {t('words')}</span>
              <span className="ui-meta">{charCount} {t('chars')}</span>
            </div>
          </div>
          <textarea
            id="writing-text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={topic.trim()
              ? t('write_about_topic').replace('{topic}', topic).replace('{lang}', t('lang_' + targetLanguage.toLowerCase()))
              : t('write_about_your_topic').replace('{lang}', t('lang_' + targetLanguage.toLowerCase()))}
            rows={9}
            className="form-textarea composer__textarea resize-none"
            disabled={loading}
          />
        </div>

        <div className="composer__foot">
          <button
            onClick={handleSubmit}
            disabled={!topic.trim() || !text.trim() || text.length < 20 || loading}
            className="btn-primary composer__submit"
          >
            {loading ? (<><span className="ui-btn-spinner" />{t('analyzing')}</>) : (<><Sparkles size={16} />{t('check_writing')}</>)}
          </button>
        </div>
      </section>

      {/* Feedback */}
      {feedback && (
        <section className="space-y-4">
          <div className="feedback-score ui-bubble ui-rise">
            <div className="feedback-score__head">
              <div>
                <h2 className="ui-title">{t('ai_feedback_label')}</h2>
                <div className="ui-meta">{t('overall_assessment')}</div>
              </div>
              <div className="feedback-score__total ui-pop">
                <span className="ui-number" style={{ fontSize: "38px" }}>{feedback.score}</span>
                <span className="ui-meta">/ 100</span>
              </div>
            </div>
            <p className="feedback-score__text">{feedback.assessment}</p>
            <div className="feedback-score__rings">
              <ScoreRing value={feedback.grammar} color="var(--l-action)" label={t('grammar')} />
              <ScoreRing value={feedback.vocabulary} color="var(--l-positive)" label={t('vocabulary')} />
              <ScoreRing value={feedback.clarity} color="var(--l-highlight)" label={t('clarity')} />
            </div>
          </div>

          <div className="feedback-corrected ui-bubble ui-bubble--right ui-rise" style={{ ["--i" as string]: 1 }}>
            <div className="flex items-center gap-2 mb-3">
              <CheckCircle2 size={17} className="text-[var(--l-positive)]" />
              <span className="ui-title text-[var(--l-positive)]">{t('corrected_version')}</span>
            </div>
            <p className="feedback-corrected__text">"{feedback.corrected}"</p>
          </div>

          {feedback.mistakes && feedback.mistakes.length > 0 && (
            <div className="ui-card ui-rise" style={{ ["--i" as string]: 2 }}>
              <div className="flex items-center gap-2 mb-4">
                <AlertCircle size={17} className="text-[var(--l-highlight-text)]" />
                <span className="ui-title">{t('mistakes')}</span>
              </div>
              <ul className="mistakes">
                {feedback.mistakes.map((m, i) => (
                  <li key={i} className="mistake">
                    <div className="mistake__diff">
                      <span className="mistake__from">{m.original}</span>
                      <span className="mistake__arrow" aria-hidden="true">→</span>
                      <span className="mistake__to">{m.correction}</span>
                    </div>
                    <p className="ui-meta">{m.explanation}</p>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
