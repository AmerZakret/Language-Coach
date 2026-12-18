import { subscribeIntentAcknowledgements } from '../utils/onlineIntents';
import { useState, useRef, useEffect } from "react";
import { Send, Trash2, Sparkles, Utensils, BookOpen, MessageSquare, ShoppingCart, WifiOff } from "lucide-react";
import aiCoachImg from "../assets/images/ai-coach-icon.png";
import { useAuth } from "../context/AuthContext";
import { useLanguage } from "../context/LanguageContext";
import { useTargetLanguage } from "../context/TargetLanguageContext";
import { useSessionGuard } from "../utils/useSessionGuard";
import { getUserProgressKey } from "../utils/userKey";
import { useNetwork } from "../context/NetworkContext";
import { prepareSendMessage, sendMessage, getChatHistory, clearChatHistory, type ChatMessage } from "../api/aiCoachApi";

const STARTER_PROMPTS = [
  { Icon: Utensils, key: "prompt_restaurant" },
  { Icon: BookOpen, key: "prompt_grammar" },
  { Icon: MessageSquare, key: "prompt_introduce" },
  { Icon: ShoppingCart, key: "prompt_shopping" },
];

export function AiCoachPage() {
  const { user, isGuest, token } = useAuth();
  const { language, t } = useLanguage();
  const { targetLanguage } = useTargetLanguage();
  const { isOffline } = useNetwork();
  const ownerNamespace = getUserProgressKey(user, isGuest, token);
  const captureSession = useSessionGuard(ownerNamespace, targetLanguage);
  const [recoveryRevision, setRecoveryRevision] = useState(0);
  useEffect(() => subscribeIntentAcknowledgements(ownerNamespace, () => setRecoveryRevision(value => value + 1)), [ownerNamespace]);

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [isTyping, setIsTyping] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [recoveryMessage, setRecoveryMessage] = useState<string | null>(null);
  const activeMutation = useRef<symbol | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const historyRevision = useRef(0);
  useEffect(() => {
    // Connectivity changes must retain uncertain operations for receipt replay.
    activeMutation.current = null;
  }, [captureSession, targetLanguage, token]);
  useEffect(() => {
    const isSessionCurrent = captureSession();
    const revision = ++historyRevision.current;
    let cancelled = false;
    const isCurrent = () => !cancelled && isSessionCurrent() && revision === historyRevision.current;
    setMessages(prev => isCurrent() ? [] : prev);
    setRecoveryMessage(prev => isCurrent() ? null : prev);
    setInput(prev => isCurrent() ? '' : prev);
    setIsTyping(prev => isCurrent() ? false : prev);
    if (isOffline || !token) {
      setHistoryLoading(false);
      return () => { cancelled = true; };
    }
    const loadHistory = async () => {
      setHistoryLoading(true);
      try {
        const history = await getChatHistory(targetLanguage);
        if (!isCurrent()) return;
        setMessages(prev => isCurrent() ? history : prev);
      } catch {
        if (isCurrent()) setRecoveryMessage('Could not confirm a previous action. Saved work is preserved. Refresh to recover, or update the client if required.');
      } finally {
        if (isCurrent()) setHistoryLoading(prev => isCurrent() ? false : prev);
      }
    };
    loadHistory();
    return () => { cancelled = true; };
  }, [captureSession, targetLanguage, isOffline, token, recoveryRevision]);

  useEffect(() => { endRef.current?.scrollIntoView({ behavior: "smooth" }); }, [messages, isTyping, historyLoading]);

  const handleSend = async (content: string) => {
    const currentSession = captureSession();
    const revision = historyRevision.current;
    const isCurrent = () => currentSession() && revision === historyRevision.current;
    if (!content.trim() || activeMutation.current || isTyping || historyLoading || !token || !isCurrent()) return;
    const mutation = Symbol();
    activeMutation.current = mutation;
    
    setIsTyping(true);
    try {
      const request = { message: content, language, targetLanguage };
      const intent = await prepareSendMessage(request);
      if (!isCurrent()) return;
      const userMsg: ChatMessage = { _id: `pending:${intent.id}`, role: 'user', message: content, createdAt: new Date().toISOString() };
      setMessages(prev => isCurrent() ? [...prev.filter(message => message._id !== userMsg._id), userMsg] : prev);
      setInput('');
      const response = await sendMessage(request, intent.id);

      if (!isCurrent()) return;
      setRecoveryMessage(null);
      setMessages((prev) => {
        if (!isCurrent()) return prev;
        const filtered = prev.slice(0, -1);
        const actualUserMsg: ChatMessage = response.userMessage || { ...userMsg, _id: undefined };
        const actualAssistantMsg: ChatMessage = response.assistantMessage || {
          role: "assistant",
          message: response.reply,
          createdAt: new Date().toISOString()
        };
        for (const message of [actualUserMsg, actualAssistantMsg]) {
          const index = message._id ? filtered.findIndex(existing => existing._id === message._id) : -1;
          if (index === -1) filtered.push(message);
          else filtered[index] = message;
        }
        return filtered;
      });
    } catch {
      if (!isCurrent()) return;
      console.error('client_intent_recovery_needed');
      setInput(content);
      setRecoveryMessage('Could not confirm this message. Its original operation is saved. Refresh to recover before sending a different message.');
      alert("Could not confirm this message. Saved work is preserved; refresh to recover.");
    } finally {
      if (activeMutation.current === mutation) activeMutation.current = null;
      if (isCurrent()) setIsTyping(prev => isCurrent() ? false : prev);
    }
  };

  const formatTime = (dateString?: string) => {
    if (!dateString) return '';
    try {
      const date = new Date(dateString);
      return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    } catch {
      return '';
    }
  };

  const handleClearChat = async () => {
    const currentSession = captureSession();
    if (!currentSession() || !token || activeMutation.current || isTyping || historyLoading) return;
    if (window.confirm(t("clear_chat_confirm")) && currentSession()) {
      const mutation = Symbol();
      activeMutation.current = mutation;
      const revision = ++historyRevision.current;
      const isCurrent = () => currentSession() && revision === historyRevision.current;
      setHistoryLoading(true);
      try {
        await clearChatHistory(targetLanguage);
        if (isCurrent()) setRecoveryMessage(null);
        if (!isCurrent()) return;
        const history = await getChatHistory(targetLanguage);
        if (isCurrent()) setMessages(prev => isCurrent() ? history : prev);
      } catch {
        if (isCurrent()) setRecoveryMessage('Could not confirm the clear. Its original operation is saved. Refresh to recover; do not issue a new clear.');
      } finally {
        if (activeMutation.current === mutation) activeMutation.current = null;
        if (isCurrent()) setHistoryLoading(prev => isCurrent() ? false : prev);
      }
    }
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
    <div className="coach">
      {recoveryMessage && <div role="alert" className="ui-alert coach__recovery">{recoveryMessage}
        <button onClick={() => window.location.reload()} className="ml-3 underline font-bold">Reload and recover</button>
      </div>}

      {/* Header */}
      <div className="coach__head">
        <div className="flex items-center gap-3 min-w-0">
          <span className="coach-avatar coach-avatar--lg">
            <img src={aiCoachImg} alt="AI Coach" />
          </span>
          <div className="min-w-0">
            <h2 className="ui-title">{t('ai_coach')}</h2>
            <div className="flex items-center gap-1.5">
              <span className="coach__status-dot" aria-hidden="true" />
              <span className="ui-meta">{t("practicing_lang").replace("{lang}", t('lang_' + targetLanguage.toLowerCase()))}</span>
            </div>
          </div>
        </div>
        {messages.length > 0 && !historyLoading && (
          <button
            onClick={handleClearChat}
            disabled={historyLoading}
            className="btn-secondary coach__clear"
          >
            <Trash2 size={14} />{t("clear_chat")}
          </button>
        )}
      </div>

      {/* Messages */}
      <div className="coach__thread">
        {historyLoading ? (
          <div className="flex flex-col items-center justify-center gap-3 h-full">
            <div className="spinner" />
            <span className="ui-meta">{t("loading")}</span>
          </div>
        ) : messages.length === 0 ? (
          <div className="coach__welcome">
            <span className="coach-avatar coach-avatar--xl ui-pop">
              <img src={aiCoachImg} alt="AI Coach" />
            </span>
            <h3 className="coach__welcome-title">{t("ai_coach_welcome")}</h3>
            <p className="ui-meta max-w-sm">
              {t("ai_coach_welcome_desc").replace("{lang}", t('lang_' + targetLanguage.toLowerCase()))}
            </p>
            <div className="coach__starters">
              {STARTER_PROMPTS.map((p, index) => {
                const promptText = p.key === "prompt_grammar"
                  ? t("prompt_grammar").replace("{lang}", t('lang_' + targetLanguage.toLowerCase()))
                  : t(p.key);
                return (
                  <button
                    key={p.key}
                    onClick={() => handleSend(promptText)}
                    className="coach-starter ui-press ui-rise"
                    style={{ ["--i" as string]: index + 1 }}
                  >
                    <span className="ui-icon-tile ui-icon-tile--action"><p.Icon size={15} /></span>
                    <span>{promptText}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ) : (
          <>
            {messages.map((msg, i) => (
              <div key={i} className={`coach-msg ${msg.role === "user" ? "coach-msg--user" : "coach-msg--ai"}`}>
                {msg.role === "assistant" && (
                  <span className="coach-avatar">
                    <img src={aiCoachImg} alt="AI" />
                  </span>
                )}
                <div className="coach-msg__col">
                  <div className="coach-msg__bubble">
                    {msg.message}
                  </div>
                  <div className="coach-msg__time">{formatTime(msg.createdAt)}</div>
                </div>
              </div>
            ))}
            {isTyping && (
              <div className="coach-msg coach-msg--ai">
                <span className="coach-avatar">
                  <img src={aiCoachImg} alt="AI" />
                </span>
                <div className="coach-msg__bubble coach-msg__bubble--typing" aria-label="typing">
                  <span className="ui-typing-dot" />
                  <span className="ui-typing-dot" />
                  <span className="ui-typing-dot" />
                </div>
              </div>
            )}
            <div ref={endRef} />
          </>
        )}
      </div>

      {/* Input */}
      <form onSubmit={(e) => { e.preventDefault(); handleSend(input); }} className="coach__composer">
        <div className="coach__inputrow">
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            disabled={isTyping || historyLoading}
            placeholder={`${t('type_message')}...`}
            className="coach__input"
            aria-label={t('type_message')}
          />
          <button
            type="submit"
            disabled={!input.trim() || isTyping || historyLoading}
            className="coach__send"
            aria-label="Send"
          >
            <Send size={17} />
          </button>
        </div>
        <div className="flex items-center gap-2 mt-2 px-1">
          <Sparkles size={12} className="text-[var(--l-subtle)]" />
          <span className="ui-meta" style={{ fontSize: "0.75rem" }}>{t("ai_powered_coach")}</span>
        </div>
      </form>
    </div>
  );
}
