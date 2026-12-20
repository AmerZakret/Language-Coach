import { subscribeIntentAcknowledgements } from '../utils/onlineIntents';
import { useState, useRef, useEffect, useLayoutEffect } from "react";
import { Send, Trash2, Sparkles, User, Utensils, BookOpen, MessageSquare, ShoppingCart, WifiOff } from "lucide-react";
import aiCoachImg from "../assets/images/ai-coach-icon.png";
import { useAuth } from "../context/AuthContext";
import { useLanguage } from "../context/LanguageContext";
import { useTargetLanguage } from "../context/TargetLanguageContext";
import { useSessionGuard } from "../utils/useSessionGuard";
import { getUserProgressKey } from "../utils/userKey";
import { useNetwork } from "../context/NetworkContext";
import { prepareSendMessage, sendMessage, getChatHistory, clearChatHistory, type ChatMessage } from "../api/aiCoachApi";
import { usePracticeAvailability } from "../utils/usePracticeAvailability";
import { recoverOnlineIntents } from "../api/intentRecovery";
import { targetLanguageCode } from "../utils/targetLanguage";
import { practiceDrafts } from "../utils/practiceDrafts";

import { ReportAction } from '../components/ReportAction';

const drafts = practiceDrafts<string>();

const STARTER_PROMPTS = [
  { Icon: Utensils, key: "prompt_restaurant" },
  { Icon: BookOpen, key: "prompt_grammar" },
  { Icon: MessageSquare, key: "prompt_introduce" },
  { Icon: ShoppingCart, key: "prompt_shopping" },
];

type PhraseSuggestion = { practicePhrase?: unknown; targetLanguage?: unknown; owner?: unknown };

export function AiCoachPage({ suggestion }: { suggestion?: PhraseSuggestion | null } = {}) {
  const { user, isGuest, token } = useAuth();
  const { language, t } = useLanguage();
  const { targetLanguage } = useTargetLanguage();
  const { isOffline } = useNetwork();
  const ownerNamespace = getUserProgressKey(user, isGuest, token);
  const suggestedPhrase = suggestion?.targetLanguage === targetLanguage && suggestion?.owner === ownerNamespace &&
    typeof suggestion.practicePhrase === "string" ? suggestion.practicePhrase : "";
  const captureSession = useSessionGuard(ownerNamespace, targetLanguage);
  const [recoveryRevision, setRecoveryRevision] = useState(0);
  useEffect(() => subscribeIntentAcknowledgements(ownerNamespace, () => setRecoveryRevision(value => value + 1)), [ownerNamespace]);

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState(() => drafts.read(targetLanguage) || suggestedPhrase);
  const [isTyping, setIsTyping] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [recoveryMessage, setRecoveryMessage] = useState<string | null>(null);
  const [providerRejected, setSendingDisabled] = useState(false);
  const { availability, refresh } = usePracticeAvailability("ai-coach");
  const sendingDisabled = providerRejected || availability?.available !== true;
  const activeMutation = useRef<symbol | null>(null);
  const visibleContext = useRef(captureSession);
  const endRef = useRef<HTMLDivElement>(null);
  const historyRevision = useRef(0);
  useEffect(() => {
    // Connectivity changes must retain uncertain operations for receipt replay.
    activeMutation.current = null;
  }, [captureSession, targetLanguage, token]);
  useLayoutEffect(() => {
    const isSessionCurrent = captureSession();
    const revision = ++historyRevision.current;
    let cancelled = false;
    const isCurrent = () => !cancelled && isSessionCurrent() && revision === historyRevision.current;
    if (visibleContext.current !== captureSession || !token) {
      visibleContext.current = captureSession;
      setMessages(prev => isCurrent() ? [] : prev);
      setRecoveryMessage(prev => isCurrent() ? null : prev);
      setInput(prev => isCurrent() ? (drafts.read(targetLanguage) || suggestedPhrase) : prev);
      setSendingDisabled(false);
    }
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
  }, [captureSession, targetLanguage, isOffline, token, recoveryRevision, suggestedPhrase]);

  useEffect(() => { endRef.current?.scrollIntoView({ block: "nearest" }); }, [messages, isTyping, historyLoading]);

  function updateInput(value: string) {
    drafts.write(targetLanguage, value);
    setInput(value);
  }

  const handleSend = async (content: string) => {
    const currentSession = captureSession();
    const revision = historyRevision.current;
    const isCurrent = () => currentSession() && revision === historyRevision.current;
    if (content.length > 500 || !content.trim() || activeMutation.current || isTyping || historyLoading || !token || !isCurrent()
      || isOffline || sendingDisabled) return;
    const mutation = Symbol();
    activeMutation.current = mutation;
    
    setIsTyping(true);
    let pendingId: string | undefined;
    try {
      const request = { message: content, language, targetLanguage };
      const intent = await prepareSendMessage(request);
      if (!isCurrent()) return;
      const userMsg: ChatMessage = { _id: `pending:${intent.id}`, role: 'user', message: content, createdAt: new Date().toISOString() };
      pendingId = userMsg._id;
      setMessages(prev => isCurrent() ? [...prev.filter(message => message._id !== userMsg._id), userMsg] : prev);
      const response = await sendMessage(request, intent.id);

      if (!isCurrent()) return;
      updateInput('');
      setRecoveryMessage(null);
      setMessages((prev) => {
        if (!isCurrent()) return prev;
        const filtered = prev.filter(message => message._id !== pendingId);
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
    } catch (error) {
      if (!isCurrent()) return;
      const failure = (error as { response?: { status?: number; data?: { code?: unknown } } }).response;
      const code = failure?.data?.code;
      if (pendingId && (failure?.status === 429 || code === "FEATURE_DISABLED")) {
        setMessages(prev => isCurrent() ? prev.filter(message => message._id !== pendingId) : prev);
      }
      updateInput(content);
      if (failure?.status === 429) {
        setRecoveryMessage(t("practice_rate_limited"));
        return;
      }
      if (code === "FEATURE_DISABLED") {
        setSendingDisabled(true);
        updateInput(content);
        setRecoveryMessage(null);
        return;
      }
      setRecoveryMessage('Could not confirm this message. Its original operation is saved. Refresh to recover before sending a different message.');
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
    if (!currentSession() || !token || activeMutation.current || isTyping || historyLoading || isOffline) return;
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

  return (
    <div className="flex flex-col h-full animate-fade-in" style={{ background: "var(--l-bg)" }}>
      {isOffline && <p role="status" className="lugani-offline"><WifiOff size={16} aria-hidden="true" />{t("chat_offline")}</p>}
      {sendingDisabled && !isOffline && <p role="status" className="lugani-offline">
        {availability === null ? t("loading") : t("chat_sending_disabled")}
        {availability !== null && <button className="underline ml-2" onClick={() => { setSendingDisabled(false); refresh(); }}>{t("retry")}</button>}
      </p>}
      {recoveryMessage && <div role="alert" className="p-4" style={{ color: "var(--l-warning)" }}>{recoveryMessage}
        <button type="button" onClick={async () => {
          const current = captureSession();
          try {
            await recoverOnlineIntents('ai', targetLanguageCode(targetLanguage), true);
            if (current()) setRecoveryRevision(value => value + 1);
          } catch {
            if (current()) setRecoveryMessage(t("ai_retry_pending"));
          }
        }} className="ml-3 underline">{t("ai_retry_action")}</button>
      </div>}
      {/* Header */}
      <div className="flex items-center justify-between px-6 py-4 shrink-0" style={{ borderBottom: "1px solid var(--l-border-subtle)" }}>
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl flex items-center justify-center" style={{ background: "#356859", boxShadow: "0 0 20px rgba(53,104,89,0.3)" }}>
            <img src={aiCoachImg} alt="AI Coach" style={{ width: "22px", height: "22px", objectFit: "contain", filter: "brightness(0) invert(1)" }} />
          </div>
          <div>
            <h1 className="text-2xl">{t('ai_chat')}</h1>
            <div className="flex items-center gap-1.5">
              <div className="w-1.5 h-1.5 rounded-full" style={{ background: "#10B981" }} />
              <span style={{ fontSize: "11px", color: "var(--l-muted)" }}>{t("practicing_lang").replace("{lang}", t('lang_' + targetLanguage.toLowerCase()))}</span>
            </div>
          </div>
        </div>
        {messages.length > 0 && !historyLoading && (
          <button
            onClick={handleClearChat}
            disabled={historyLoading || isOffline}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl transition-all"
            style={{ background: "var(--l-card-hover)", border: "1px solid var(--l-border)", color: "var(--l-muted)", fontSize: "12px" }}
            onMouseEnter={(e) => { (e.currentTarget as HTMLButtonElement).style.color = "#EF4444"; (e.currentTarget as HTMLButtonElement).style.borderColor = "rgba(239,68,68,0.3)"; }}
            onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.color = "var(--l-muted)"; (e.currentTarget as HTMLButtonElement).style.borderColor = "var(--l-border)"; }}
          >
            <Trash2 size={13} />{t("clear_chat")}
          </button>
        )}
      </div>

      {/* Messages */}
      <div className="flex-1 overflow-y-auto px-6 py-4 space-y-4">
        {historyLoading ? (
          <div className="flex items-center justify-center h-full">
            <span style={{ color: "var(--l-text)" }}>{t("loading")}</span>
          </div>
        ) : messages.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full text-center py-12">
            <div className="w-20 h-20 rounded-full flex items-center justify-center mb-4" style={{ background: "rgba(53,104,89,0.1)", border: "1px solid rgba(53,104,89,0.2)" }}>
              <img src={aiCoachImg} alt="AI Coach" style={{ width: "48px", height: "48px", objectFit: "contain" }} />
            </div>
            <h3 style={{ fontSize: "18px", fontWeight: 700, color: "var(--l-text)", marginBottom: "8px" }}>{t("ai_coach_welcome")}</h3>
            <p style={{ fontSize: "14px", color: "var(--l-muted)", marginBottom: "32px", maxWidth: "320px" }}>
              {t("ai_coach_welcome_desc").replace("{lang}", t('lang_' + targetLanguage.toLowerCase()))}
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 w-full max-w-md">
              {STARTER_PROMPTS.map((p) => {
                const promptText = p.key === "prompt_grammar"
                  ? t("prompt_grammar").replace("{lang}", t('lang_' + targetLanguage.toLowerCase()))
                  : t(p.key);
                return (
                  <button
                    key={p.key}
                    onClick={() => handleSend(promptText)}
                    disabled={sendingDisabled || !token || isOffline || isTyping}
                    className="flex items-start gap-3 p-4 rounded-2xl text-left transition-all duration-200"
                    style={{ background: "rgba(53,104,89,0.06)", border: "1px solid rgba(53,104,89,0.15)" }}
                    onMouseEnter={(e) => { (e.currentTarget as HTMLButtonElement).style.background = "rgba(53,104,89,0.12)"; (e.currentTarget as HTMLButtonElement).style.borderColor = "rgba(53,104,89,0.3)"; (e.currentTarget as HTMLButtonElement).style.transform = "translateY(-2px)"; }}
                    onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.background = "rgba(53,104,89,0.06)"; (e.currentTarget as HTMLButtonElement).style.borderColor = "rgba(53,104,89,0.15)"; (e.currentTarget as HTMLButtonElement).style.transform = "translateY(0)"; }}
                  >
                    <div style={{ width: "28px", height: "28px", display: "flex", alignItems: "center", justifyContent: "center", borderRadius: "8px", background: "rgba(53,104,89,0.12)", flexShrink: 0 }}>
                      <p.Icon size={14} color="#6366F1" />
                    </div>
                    <span style={{ fontSize: "13px", color: "var(--l-text2)", lineHeight: 1.4 }}>{promptText}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ) : (
          <>
            {messages.map((msg, i) => (
              <div key={i} className={`flex gap-3 animate-slide-in ${msg.role === "user" ? "flex-row-reverse" : "flex-row"}`}>
                <div className="w-8 h-8 rounded-xl flex items-center justify-center shrink-0" style={{ background: msg.role === "assistant" ? "#356859" : "var(--l-surface)" }}>
                  {msg.role === "assistant" ? <img src={aiCoachImg} alt="AI" style={{ width: "18px", height: "18px", objectFit: "contain", filter: "brightness(0) invert(1)" }} /> : <User size={14} color="var(--l-text)" />}
                </div>
                <div className="max-w-[75%]">
                  <div className="px-4 py-3 rounded-2xl" style={{ background: msg.role === "user" ? "#356859" : "var(--l-surface)", border: msg.role === "assistant" ? "1px solid var(--l-border)" : "none", color: msg.role === "user" ? "white" : "var(--l-text)", fontSize: "14px", lineHeight: 1.6, whiteSpace: "pre-wrap" }}>
                    {msg.message}
                  </div>
                  {msg.role === 'assistant' && msg._id && <ReportAction kind="chat" target={msg._id} />}
                  <div style={{ fontSize: "10px", color: "var(--l-subtle)", marginTop: "4px", textAlign: msg.role === "user" ? "right" : "left" }}>{msg._id?.startsWith("pending:") ? t("ai_pending_message") : formatTime(msg.createdAt)}</div>
                </div>
              </div>
            ))}
            {isTyping && (
              <div className="flex gap-3 animate-slide-in">
                <div className="w-8 h-8 rounded-xl flex items-center justify-center shrink-0" style={{ background: "#356859" }}>
                  <img src={aiCoachImg} alt="AI" style={{ width: "18px", height: "18px", objectFit: "contain", filter: "brightness(0) invert(1)" }} />
                </div>
                <div className="px-4 py-3 rounded-2xl flex items-center gap-1.5" style={{ background: "var(--l-surface)", border: "1px solid var(--l-border)" }}>
                  {[0, 1, 2].map((i) => (
                    <div key={i} className="w-1.5 h-1.5 rounded-full" style={{ background: "#6366F1", animation: `coach-typing 1.2s ${i * 0.2}s infinite` }} />
                  ))}
                </div>
              </div>
            )}
            <div ref={endRef} />
          </>
        )}
      </div>

      {/* Input */}
      <form onSubmit={(e) => { e.preventDefault(); handleSend(input); }} className="px-6 py-4 shrink-0" style={{ borderTop: "1px solid var(--l-border-subtle)" }}>
        <div className="flex items-end gap-3">
          <input
            type="text"
            value={input}
            onChange={(e) => updateInput(e.target.value)}
            maxLength={500}
            disabled={isTyping || historyLoading || !token}
            aria-label={t("type_message")}
            placeholder={`${t('type_message')}...`}
            className="form-input"
          />
          <button
            type="submit"
            disabled={input.length > 500 || !input.trim() || isTyping || historyLoading || isOffline || sendingDisabled || !token}
            aria-label={t("send")}
            className="w-11 h-11 rounded-xl flex items-center justify-center transition-all duration-200 shrink-0 cursor-pointer"
            style={{ 
              background: input.trim() && !isTyping ? "#356859" : "var(--l-surface3)",
              color: input.trim() && !isTyping ? "white" : "var(--l-subtle)", 
              border: input.trim() && !isTyping ? "none" : "1px solid var(--l-border)" 
            }}
          >
            <Send size={16} />
          </button>
        </div>
        <div className="flex items-center gap-2 mt-2">
          <Sparkles size={12} color="var(--l-subtle)" />
          <span style={{ fontSize: "11px", color: "var(--l-subtle)" }}>{t("ai_practice_privacy") + " " + t("ai_history_privacy")}</span>
        </div>
      </form>

    </div>
  );
}
