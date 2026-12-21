import { subscribeIntentAcknowledgements } from '../utils/onlineIntents';
import { useState, useRef, useEffect, useLayoutEffect } from "react";
import { TutorWorkspace, type TutorMessage } from "../components/chat/TutorWorkspace";
import { useTheme } from "../context/ThemeContext";
import { playFeedback } from "../utils/soundService";
import { useAuth } from "../context/AuthContext";
import { useLanguage } from "../context/LanguageContext";
import { useTargetLanguage } from "../context/TargetLanguageContext";
import { useSessionGuard } from "../utils/useSessionGuard";
import { getUserProgressKey } from "../utils/userKey";
import { useNetwork } from "../context/NetworkContext";
import { prepareSendMessage, sendMessage, getChatHistory, clearChatHistory } from "../api/aiCoachApi";
import { usePracticeAvailability } from "../utils/usePracticeAvailability";
import { recoverOnlineIntents } from "../api/intentRecovery";
import { targetLanguageCode } from "../utils/targetLanguage";
import { practiceDrafts } from "../utils/practiceDrafts";

const drafts = practiceDrafts<string>();

type PhraseSuggestion = { practicePhrase?: unknown; targetLanguage?: unknown; owner?: unknown };

export function AiCoachPage({ suggestion }: { suggestion?: PhraseSuggestion | null } = {}) {
  const { user, isGuest, token } = useAuth();
  const { language, t } = useLanguage();
  const { isDark } = useTheme();
  const { targetLanguage } = useTargetLanguage();
  const { isOffline } = useNetwork();
  const ownerNamespace = getUserProgressKey(user, isGuest, token);
  const suggestedPhrase = suggestion?.targetLanguage === targetLanguage && suggestion?.owner === ownerNamespace &&
    typeof suggestion.practicePhrase === "string" ? suggestion.practicePhrase : "";
  const captureSession = useSessionGuard(ownerNamespace, targetLanguage);
  const [recoveryRevision, setRecoveryRevision] = useState(0);
  const [workspaceRevision, setWorkspaceRevision] = useState(0);
  useEffect(() => subscribeIntentAcknowledgements(ownerNamespace, () => setRecoveryRevision(value => value + 1)), [ownerNamespace]);

  const [messages, setMessages] = useState<TutorMessage[]>([]);
  const [input, setInput] = useState(() => drafts.read(targetLanguage) || suggestedPhrase);
  const [isTyping, setIsTyping] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [recoveryMessage, setRecoveryMessage] = useState<string | null>(null);
  const [providerRejected, setSendingDisabled] = useState(false);
  const { availability, refresh } = usePracticeAvailability("ai-coach");
  const sendingDisabled = providerRejected || availability?.available !== true;
  const activeMutation = useRef<symbol | null>(null);
  const visibleContext = useRef(captureSession);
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
      setWorkspaceRevision(value => value + 1);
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
        setMessages(prev => {
          if (!isCurrent()) return prev;
          const corrections = new Map(prev.filter(message => message._id && message.correction)
            .map(message => [message._id, message.correction]));
          return history.map(message => ({ ...message, correction: corrections.get(message._id) }));
        });
      } catch {
        if (isCurrent()) setRecoveryMessage('Could not confirm a previous action. Saved work is preserved. Refresh to recover, or update the client if required.');
      } finally {
        if (isCurrent()) setHistoryLoading(prev => isCurrent() ? false : prev);
      }
    };
    loadHistory();
    return () => { cancelled = true; };
  }, [captureSession, targetLanguage, isOffline, token, recoveryRevision, suggestedPhrase]);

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
    const submittedDraft = drafts.read(targetLanguage);
    const draftUnchanged = () => drafts.read(targetLanguage) === submittedDraft;
    
    setIsTyping(true);
    let pendingId: string | undefined;
    try {
      const request = { message: content, language, targetLanguage };
      const intent = await prepareSendMessage(request);
      if (!isCurrent()) return;
      const userMsg: TutorMessage = { _id: `pending:${intent.id}`, role: 'user', message: content, createdAt: new Date().toISOString() };
      pendingId = userMsg._id;
      setMessages(prev => isCurrent() ? [...prev.filter(message => message._id !== userMsg._id), userMsg] : prev);
      const response = await sendMessage(request, intent.id);

      if (!isCurrent()) return;
      const reply = response.assistantMessage?.message ?? response.reply;
      if (typeof reply !== "string" || !reply.trim()) {
        setRecoveryMessage(language === "tr" ? "Yan?t g?r?nt?lenemedi. Sohbet ge?mi?ini yenile." : "The reply could not be displayed. Refresh the conversation to check its history.");
        return;
      }
      if (draftUnchanged()) updateInput('');
      setRecoveryMessage(null);
      playFeedback("confirm");
      setMessages((prev) => {
        if (!isCurrent()) return prev;
        const filtered = prev.filter(message => message._id !== pendingId);
        const original = response.userMessage ?? { ...userMsg, _id: undefined };
        const correction = typeof response.correction === "string" ? response.correction.trim() : "";
        const actualUserMsg: TutorMessage = {
          ...original, correction: correction && correction.toLocaleLowerCase() !== original.message.trim().toLocaleLowerCase()
            ? correction : undefined,
        };
        const actualAssistantMsg: TutorMessage = response.assistantMessage || {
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
      if (draftUnchanged()) updateInput(content);
      if (failure?.status === 429) {
        setRecoveryMessage(t("practice_rate_limited"));
        return;
      }
      if (code === "FEATURE_DISABLED") {
        setSendingDisabled(true);
        setRecoveryMessage(null);
        return;
      }
      setRecoveryMessage('Could not confirm this message. Its original operation is saved. Refresh to recover before sending a different message.');
    } finally {
      if (activeMutation.current === mutation) activeMutation.current = null;
      if (isCurrent()) setIsTyping(prev => isCurrent() ? false : prev);
    }
  };

  const handleClearChat = async () => {
    const currentSession = captureSession();
    if (!currentSession() || !token || activeMutation.current || isTyping || historyLoading || isOffline) return;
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
  };

  return (
    <TutorWorkspace key={workspaceRevision}
      t={t} language={language} dark={isDark} target={targetLanguage} owner={ownerNamespace}
      messages={messages} input={input} typing={isTyping} historyLoading={historyLoading}
      offline={isOffline} disabled={sendingDisabled} availabilityLoading={availability === null}
      error={recoveryMessage} signedIn={!!token} captureSession={captureSession}
      onInput={updateInput} onSend={handleSend} onClear={handleClearChat}
      onAvailability={() => { setSendingDisabled(false); refresh(); }}
      onRetry={async () => {
        const current = captureSession();
        if (!current() || activeMutation.current) return;
        const recovery = Symbol();
        activeMutation.current = recovery;
        try {
          await recoverOnlineIntents('ai', targetLanguageCode(targetLanguage), true);
          if (current()) {
            setRecoveryMessage(null);
            setRecoveryRevision(value => value + 1);
          }
        } catch {
          if (current()) setRecoveryMessage(t("ai_retry_pending"));
        } finally {
          if (activeMutation.current === recovery) activeMutation.current = null;
        }
      }} />
  );
}
