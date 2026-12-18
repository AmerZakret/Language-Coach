import { dataTimeline } from '../utils/dataTimeline';
import { readTimelineCache, writeTimelineCache } from '../utils/timelineCache';
import { targetLanguageCode, targetLanguageTtsLocale } from '../utils/targetLanguage';
import type { TargetLanguageCode } from '../types/language';
import { useState, useEffect, useRef, useCallback } from "react";
import { ArrowLeft, ArrowRight, Plus, Edit2, Trash2, BookOpen, GraduationCap, X, Calendar, MessageSquare, AlertCircle, Volume2, Star, Play, Pause, Shuffle, Maximize2, Lightbulb } from "lucide-react";
import { useAuth } from "../context/AuthContext";
import { useLanguage } from "../context/LanguageContext";
import { useTargetLanguage } from "../context/TargetLanguageContext";
import apiClient from "../api/apiClient";
import { useSync } from "../context/SyncContext";
import { useNetwork } from "../context/NetworkContext";
import { pushToOfflineQueue, isPendingBackendCard, processOfflineQueue, getFailedOfflineActions, subscribeOfflineQueue } from "../utils/offlineQueue";
import { getUserProgressKey } from "../utils/userKey";
import { useSessionGuard } from "../utils/useSessionGuard";
import { getSessionRequestConfig } from "../utils/queueSession";
import { createFlashcardOperationId, serializeFlashcardMutation } from "../utils/flashcardMutation";

import { mutateLocalGuestCards } from '../utils/localGuestCards';

interface CardData {
  _id: string;
  userId: string;
  targetWord: string;
  turkishTranslation: string;
  targetLanguage?: TargetLanguageCode;
  exampleSentence?: string;
  note?: string;
  interval: number;
  easinessFactor: number;
  nextReviewDate: string;
  reviewCount: number;
  aiContext?: {
    sentences: string[];
    mnemonic: string;
  };
}

function reviewedCard(card: CardData, score: number): CardData {
  let easinessFactor = card.easinessFactor || 2.5;
  let interval = card.interval || 0;
  let reviewCount = card.reviewCount || 0;

  if (score >= 3) {
    if (reviewCount === 0) {
      interval = 1;
    } else if (reviewCount === 1) {
      interval = 6;
    } else {
      interval = Math.round(interval * easinessFactor);
    }
    reviewCount += 1;
  } else {
    reviewCount = 0;
    interval = 1;
  }

  easinessFactor = easinessFactor + (0.1 - (5 - score) * (0.08 + (5 - score) * 0.02));
  if (easinessFactor < 1.3) easinessFactor = 1.3;

  const nextReviewDate = new Date(Date.now() + interval * 24 * 60 * 60 * 1000).toISOString();
  return { ...card, easinessFactor, interval, reviewCount, nextReviewDate };
}

const SCORE_KEYS = ["forgot", "hard", "okay", "easy", "very_easy", "perfect"];

export function FlashcardsPage() {
  const { user, isGuest, token } = useAuth();
  const queueOwner = getUserProgressKey(user, isGuest, token);
  const localOnly = queueOwner === 'local_guest';
  const { t } = useLanguage();
  const { targetLanguage } = useTargetLanguage();
  const captureContext = useSessionGuard(queueOwner, targetLanguage);
  const userId = user?.id || user?.email || (isGuest ? 'guest@lingua.ai' : 'unknown');
  const { isOffline } = useNetwork();
  const reviewInFlight = useRef<symbol | null>(null);
  const [failedReviewCount, setFailedReviewCount] = useState(0);
  useEffect(() => {
    const isCurrent = captureContext();
    const refresh = () => {
      if (!isCurrent()) return;
      try { setFailedReviewCount(getFailedOfflineActions().filter(action => action.type === 'review-flashcard').length); }
      catch { setFailedReviewCount(-1); } // Preserve corrupt storage; submissions still fail closed.
    };
    refresh();
    return subscribeOfflineQueue(refresh);
  }, [captureContext]);
  const pendingMutationIds = useRef(new Map<string, { id: string; dataTimelineId: string }>());
  const mutationRequest = (operation: string, payload: object) => {
    const key = `${queueOwner}|${targetLanguage}|${operation}|${JSON.stringify(payload)}`;
    let id = pendingMutationIds.current.get(key);
    if (!id) {
      id = { id: createFlashcardOperationId(), ...dataTimeline.capture() };
      pendingMutationIds.current.set(key, id);
    }
    return { key, config: { ...getSessionRequestConfig(), dataTimelineId: id.dataTimelineId, headers: { 'X-Idempotency-Key': id.id } } };
  };

  const { syncRevision, lastDrainSucceeded } = useSync();

  // View & Modal states
  const [view, setView] = useState<"list" | "study">("list");
  const [modal, setModal] = useState<null | "add" | "edit">(null);
  const [selectedCard, setSelectedCard] = useState<CardData | null>(null);
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
  const [flippedListCards, setFlippedListCards] = useState<Record<string, boolean>>({});

  const toggleListCardFlip = (cardId: string) => {
    setFlippedListCards((prev) => ({
      ...prev,
      [cardId]: !prev[cardId],
    }));
  };

  // Data states
  const [allCards, setAllCards] = useState<CardData[]>([]);
  const [dueCards, setDueCards] = useState<CardData[]>([]);
  const [originalDueCards, setOriginalDueCards] = useState<CardData[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Form states
  const [formData, setFormData] = useState({
    targetWord: "",
    turkishTranslation: "",
    exampleSentence: "",
    note: "",
  });

  // Study states
  const [currentStudyIndex, setCurrentStudyIndex] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [studyFinished, setStudyFinished] = useState(false);
  const [studyResults, setStudyResults] = useState<number[]>([]);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isShuffled, setIsShuffled] = useState(false);
  const [starredCards, setStarredCards] = useState<Record<string, boolean>>({});
  const [hintVisible, setHintVisible] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const fetchCards = useCallback(async () => {
    const isCurrent = captureContext();
    if (!isCurrent()) return;
    const requestConfig = getSessionRequestConfig();
    setLoading(true);
    setError(null);
    try {
      if (localOnly) {
        const cachedAll = readTimelineCache(`flashcards_all_${userId}_${targetLanguage}`, localOnly);
        const cachedDue = readTimelineCache(`flashcards_due_${userId}_${targetLanguage}`, localOnly);
        const all = cachedAll ? JSON.parse(cachedAll) as CardData[] : null;
        if (all) setAllCards(all);
        if (all || cachedDue) {
          const cards = all ? all.filter(card => Date.parse(card.nextReviewDate) <= Date.now()) : JSON.parse(cachedDue!);
          setDueCards(cards);
          setOriginalDueCards(cards);
        }
        return;
      }
      const allRes = await apiClient.get(`/flashcards/all?targetLanguage=${targetLanguageCode(targetLanguage)}`, requestConfig);
      if (!isCurrent()) return;
      setAllCards(allRes.data);

      const dueRes = await apiClient.get(`/flashcards/due?targetLanguage=${targetLanguageCode(targetLanguage)}`, requestConfig);
      if (!isCurrent()) return;
      setDueCards(dueRes.data);
      setOriginalDueCards(dueRes.data);

      writeTimelineCache(`flashcards_all_${userId}_${targetLanguage}`, JSON.stringify(allRes.data), localOnly);
      writeTimelineCache(`flashcards_due_${userId}_${targetLanguage}`, JSON.stringify(dueRes.data), localOnly);
    } catch (e) {
      if (!isCurrent()) return;
      console.error("Failed to fetch cards from server, loading cached.", e);
      const cachedAll = readTimelineCache(`flashcards_all_${userId}_${targetLanguage}`, localOnly);
      const cachedDue = readTimelineCache(`flashcards_due_${userId}_${targetLanguage}`, localOnly);
      if (cachedAll) setAllCards(JSON.parse(cachedAll));
      if (cachedDue) {
        setDueCards(JSON.parse(cachedDue));
        setOriginalDueCards(JSON.parse(cachedDue));
      }
      
      setError(t("offline_data"));
      setTimeout(() => { if (isCurrent()) setError(null); }, 5000);
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [captureContext, localOnly, targetLanguage, t, userId]);

  const handleStudyScore = useCallback(async (score: number) => {
    const isCurrent = captureContext();
    if (!isCurrent() || reviewInFlight.current) return;
    const card = dueCards[currentStudyIndex];
    if (!card) return;
    const submission = Symbol('review');
    reviewInFlight.current = submission;
    try {
      if (localOnly) {
        const { all } = await mutateLocalGuestCards<CardData>(targetLanguage,
          latest => latest.map(current => current._id === card._id ? reviewedCard(current, score) : current), isCurrent);
        if (!isCurrent()) return;
        setAllCards(all);
      } else {
        // Persist BEFORE the first HTTP attempt, even online. The queue owns the
        // one operation ID, retry policy, receipt replay and matching-ID ack.
        await pushToOfflineQueue('review-flashcard', { cardId: card._id, score }, queueOwner);
        if (!isCurrent()) return;
        const updatedAll = allCards.map(current => current._id === card._id ? reviewedCard(current, score) : current);
        setAllCards(updatedAll);
        try { writeTimelineCache(`flashcards_all_${userId}_${targetLanguage}`, JSON.stringify(updatedAll), localOnly); }
        catch { setError('Review is pending. The local card preview could not be cached.'); }
        if (!isOffline) {
          // A failed/ambiguous attempt remains durable. The application sync
          // coordinator also resumes this work after reconnect or page disposal.
          try { await processOfflineQueue(userId, true); }
          catch { if (isCurrent()) setError('Review is pending and will sync when available.'); }
        }
      }
      if (!isCurrent()) return;
      setStudyResults(previous => [...previous, score]);
      if (currentStudyIndex + 1 >= dueCards.length) {
        setStudyFinished(true);
        setIsPlaying(false);
      } else {
        setCurrentStudyIndex(previous => previous + 1);
        setFlipped(false);
        setHintVisible(false);
      }
    } catch {
      if (isCurrent()) {
        setIsPlaying(false);
        setError('Review could not be saved. Refresh your cards before continuing. Pending reviews are retained.');
      }
    } finally {
      if (reviewInFlight.current === submission) reviewInFlight.current = null;
    }
  }, [captureContext, dueCards, currentStudyIndex, localOnly, targetLanguage, queueOwner, allCards, userId, isOffline]);

  useEffect(() => {
    // Keep the active study snapshot stable when its own queued review drains.
    if (view !== 'list' || isOffline || syncRevision === 0 || !lastDrainSucceeded) return;
    // A sync notification schedules a refresh; it never resets study state in
    // the same render/effect commit. Cleanup cancels superseded notifications.
    let active = true;
    void Promise.resolve().then(() => { if (active) return fetchCards(); });
    return () => { active = false; };
  }, [view, isOffline, syncRevision, lastDrainSucceeded, fetchCards]);

  useEffect(() => {
    pendingMutationIds.current.clear();
    reviewInFlight.current = null;
    setAllCards([]);
    setDueCards([]);
    setOriginalDueCards([]);
    setModal(null);
    setSelectedCard(null);
    setDeleteConfirmId(null);
    setSuccessMsg(null);
    setIsPlaying(false);
    setView('list');
    setStudyResults([]);
    fetchCards();
  }, [user, targetLanguage, captureContext, fetchCards]);

  useEffect(() => {
    const handleFullscreenChange = () => {
      setIsFullscreen(!!document.fullscreenElement);
    };
    document.addEventListener("fullscreenchange", handleFullscreenChange);
    return () => document.removeEventListener("fullscreenchange", handleFullscreenChange);
  }, []);

  // Slideshow automatic player
  useEffect(() => {
    let timer: any;
    if (isPlaying && view === "study" && !studyFinished) {
      timer = setInterval(() => {
        if (!flipped) {
          setFlipped(true);
        } else {
          // Record automatic default pass (score 4)
          void handleStudyScore(4);
        }
      }, 4000);
    }
    return () => clearInterval(timer);
  }, [isPlaying, flipped, view, studyFinished, handleStudyScore]);


  const handleOpenAdd = () => {
    setFormData({ targetWord: "", turkishTranslation: "", exampleSentence: "", note: "" });
    setModal("add");
  };

  const handleOpenEdit = (card: CardData) => {
    setSelectedCard(card);
    setFormData({
      targetWord: card.targetWord,
      turkishTranslation: card.turkishTranslation,
      exampleSentence: card.exampleSentence || "",
      note: card.note || "",
    });
    setModal("edit");
  };

  const handleSaveCard = async (e: React.FormEvent) => {
    e.preventDefault();
    const isCurrent = captureContext();
    if (!isCurrent()) return;
    if (!formData.targetWord || !formData.turkishTranslation) {
      setError(t("field_required_error"));
      return;
    }

    if (localOnly) {
      try {
        const newCard: CardData = { _id: `local_${createFlashcardOperationId()}`, userId, ...formData,
          interval: 0, easinessFactor: 2.5, nextReviewDate: new Date().toISOString(), reviewCount: 0 };
        const { all, due } = await mutateLocalGuestCards<CardData>(targetLanguage, latest => modal === 'add'
          ? [newCard, ...latest] : latest.map(card => card._id === selectedCard?._id ? { ...card, ...formData } : card), isCurrent);
        if (!isCurrent()) return;
        setAllCards(all); setDueCards(due); setOriginalDueCards(due); setModal(null);
        showSuccess(t(modal === 'add' ? 'flashcard_created' : 'flashcard_updated'));
      } catch (error) { if (isCurrent()) setError((error as Error).message); }
      return;
    }

    if (isOffline || (modal === 'edit' && selectedCard && isPendingBackendCard(selectedCard._id, queueOwner))) {
      if (modal === "add") {
        const tempId = `local_${createFlashcardOperationId()}`;
        const newCard: CardData = {
          _id: tempId,
          userId,
          targetWord: formData.targetWord,
          turkishTranslation: formData.turkishTranslation,
          exampleSentence: formData.exampleSentence,
          note: formData.note,
          interval: 0,
          easinessFactor: 2.5,
          nextReviewDate: new Date().toISOString(),
          reviewCount: 0,
        };
        try { await pushToOfflineQueue('create-flashcard', {
          tempId, userId, targetLanguage, ...formData
        }, queueOwner); }
        catch (error) { if (isCurrent()) setError((error as Error).message); return; }
        if (!isCurrent()) return;
        const updatedAll = [newCard, ...allCards];
        setAllCards(updatedAll);
        
        // Compute due state (always due if review count is 0)
        const updatedDue = [newCard, ...dueCards];
        setDueCards(updatedDue);
        setOriginalDueCards([newCard, ...originalDueCards]);
        
        writeTimelineCache(`flashcards_all_${userId}_${targetLanguage}`, JSON.stringify(updatedAll), localOnly);
        writeTimelineCache(`flashcards_due_${userId}_${targetLanguage}`, JSON.stringify(updatedDue), localOnly);
        
        showSuccess(t("flashcard_created"));
      } else if (modal === "edit" && selectedCard) {
        try { await pushToOfflineQueue('update-flashcard', {
          cardId: selectedCard._id, targetLanguage, ...formData
        }, queueOwner); }
        catch (error) { if (isCurrent()) setError((error as Error).message); return; }
        if (!isCurrent()) return;
        const updatedAll = allCards.map(c => c._id === selectedCard._id ? { ...c, ...formData } : c);
        const updatedDue = dueCards.map(c => c._id === selectedCard._id ? { ...c, ...formData } : c);
        setAllCards(updatedAll);
        setDueCards(updatedDue);
        setOriginalDueCards(originalDueCards.map(c => c._id === selectedCard._id ? { ...c, ...formData } : c));
        
        writeTimelineCache(`flashcards_all_${userId}_${targetLanguage}`, JSON.stringify(updatedAll), localOnly);
        writeTimelineCache(`flashcards_due_${userId}_${targetLanguage}`, JSON.stringify(updatedDue), localOnly);
        
        showSuccess(t("flashcard_updated"));
      }
      setModal(null);
      return;
    }

    const payload = serializeFlashcardMutation({ targetLanguage, ...formData });
    const mutation = mutationRequest(modal === 'add' ? 'create' : `update:${selectedCard?._id}`, payload);
    try {
      if (modal === "add") {
        await apiClient.post("/flashcards", payload, mutation.config);
        if (!isCurrent()) return;
        pendingMutationIds.current.delete(mutation.key);
        showSuccess(t("flashcard_created"));
      } else if (modal === "edit" && selectedCard) {
        await apiClient.put(`/flashcards/${selectedCard._id}`, payload, mutation.config);
        if (!isCurrent()) return;
        pendingMutationIds.current.delete(mutation.key);
        showSuccess(t("flashcard_updated"));
      }
      setModal(null);
      fetchCards();
    } catch (err: any) {
      if (!isCurrent()) return;
      console.error("Failed to save card", err);
      setError(err.response?.data?.message || t("failed_save_card"));
    }
  };

  const handleDeleteCard = async (cardId: string) => {
    const isCurrent = captureContext();
    if (!isCurrent()) return;
    if (localOnly) {
      try {
        const { all, due } = await mutateLocalGuestCards<CardData>(targetLanguage, latest => latest.filter(card => card._id !== cardId), isCurrent);
        if (!isCurrent()) return;
        setAllCards(all); setDueCards(due); setOriginalDueCards(due);
        showSuccess(t('flashcard_deleted')); setDeleteConfirmId(null);
      } catch (error) { if (isCurrent()) setError((error as Error).message); }
      return;
    }
    if (isOffline || isPendingBackendCard(cardId, queueOwner)) {
      try { await pushToOfflineQueue('delete-flashcard', { cardId }, queueOwner); }
      catch (error) { if (isCurrent()) setError((error as Error).message); return; }
      if (!isCurrent()) return;
      const updatedAll = allCards.filter(c => c._id !== cardId);
      const updatedDue = dueCards.filter(c => c._id !== cardId);
      setAllCards(updatedAll);
      setDueCards(updatedDue);
      setOriginalDueCards(originalDueCards.filter(c => c._id !== cardId));
      
      writeTimelineCache(`flashcards_all_${userId}_${targetLanguage}`, JSON.stringify(updatedAll), localOnly);
      writeTimelineCache(`flashcards_due_${userId}_${targetLanguage}`, JSON.stringify(updatedDue), localOnly);
      
      showSuccess(t("flashcard_deleted"));
      setDeleteConfirmId(null);
      return;
    }

    const mutation = mutationRequest(`delete:${cardId}`, {});
    try {
      await apiClient.delete(`/flashcards/${cardId}`, mutation.config);
      if (!isCurrent()) return;
      pendingMutationIds.current.delete(mutation.key);
      showSuccess(t("flashcard_deleted"));
      setDeleteConfirmId(null);
      fetchCards();
    } catch (err: any) {
      if (!isCurrent()) return;
      console.error("Failed to delete card", err);
      setError(t("failed_delete_card"));
    }
  };

  const showSuccess = (msg: string) => {
    const isCurrent = captureContext();
    if (!isCurrent()) return;
    setSuccessMsg(msg);
    setTimeout(() => { if (isCurrent()) setSuccessMsg(null); }, 3000);
  };

  // Study functions
  const startStudy = () => {
    if (dueCards.length === 0) return;
    setCurrentStudyIndex(0);
    setFlipped(false);
    setStudyFinished(false);
    setStudyResults([]);
    setIsPlaying(false);
    setIsShuffled(false);
    setDueCards(originalDueCards);
    setView("study");
  };


  const speakWord = (text: string, langKey?: string, e?: React.MouseEvent) => {
    const isCurrent = captureContext();
    if (e) e.stopPropagation();
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(text);
      const voiceLocale = langKey === 'tr' ? 'tr-TR' : targetLanguageTtsLocale(targetLanguage);
      utterance.lang = voiceLocale;
      window.speechSynthesis.speak(utterance);
    } else {
      setError(t("tts_unsupported"));
      setTimeout(() => { if (isCurrent()) setError(null); }, 3000);
    }
  };

  const toggleStar = (cardId: string, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    setStarredCards((prev) => ({
      ...prev,
      [cardId]: !prev[cardId],
    }));
  };

  const toggleShuffle = () => {
    if (isShuffled) {
      setDueCards(originalDueCards);
      setIsShuffled(false);
    } else {
      const shuffled = [...dueCards].sort(() => Math.random() - 0.5);
      setDueCards(shuffled);
      setIsShuffled(true);
    }
    setCurrentStudyIndex(0);
    setFlipped(false);
    setHintVisible(false);
  };

  const toggleFullscreen = () => {
    const isCurrent = captureContext();
    const element = document.getElementById("study-container");
    if (!element) return;
    if (!document.fullscreenElement) {
      element.requestFullscreen().then(() => { if (isCurrent()) setIsFullscreen(true); }).catch(err => {
        console.error("Error entering fullscreen mode", err);
      });
    } else {
      document.exitFullscreen();
      setIsFullscreen(false);
    }
  };

  const handleNextCard = () => {
    if (currentStudyIndex + 1 < dueCards.length) {
      setCurrentStudyIndex((prev) => prev + 1);
      setFlipped(false);
      setHintVisible(false);
    }
  };

  const handlePrevCard = () => {
    if (currentStudyIndex > 0) {
      setCurrentStudyIndex((prev) => prev - 1);
      setFlipped(false);
      setHintVisible(false);
    }
  };

  const getHintText = (card: CardData) => {
    if (card.note) return `${t("note_label")}: ${card.note}`;
    if (card.turkishTranslation) {
      return `${t("starts_with")}: "${card.turkishTranslation.substring(0, 2)}..."`;
    }
    return t("no_hint_available");
  };

  const finishStudy = () => {
    setView("list");
    fetchCards();
  };

  if (loading && allCards.length === 0) {
    return (
      <div className="quiz-state" aria-busy="true">
        <div className="spinner" />
        <p className="ui-meta">{t("loading_vocab")}</p>
      </div>
    );
  }

  // Calculate study progress percent
  const progressPercent = dueCards.length > 0 ? ((currentStudyIndex) / dueCards.length) * 100 : 0;

  return (
    <div className="page fc">
      
      {/* Notifications */}
      {error && (
        <div className="ui-toast ui-toast--negative" role="alert">
          <AlertCircle size={18} />
          <span>{error}</span>
          <button onClick={() => setError(null)} className="ui-toast__close" aria-label="Dismiss"><X size={14} /></button>
        </div>
      )}
      {failedReviewCount < 0 && (
        <div role="alert" className="ui-alert">
          Saved review work cannot be read. It has been preserved. Recover local storage before submitting reviews.
        </div>
      )}
      {failedReviewCount > 0 && (
        <div role="alert" className="ui-alert ui-alert--warning">
          {failedReviewCount} review(s) could not be saved and were retained for inspection. They will not retry automatically.
          Refresh your cards to reconcile server state, then review the affected cards again.
          <button onClick={() => { void fetchCards(); }} className="ml-2 underline font-bold">Refresh cards</button>
        </div>
      )}
      {successMsg && (
        <div className="ui-toast ui-toast--positive" role="status">
          <span>{successMsg}</span>
          <button onClick={() => setSuccessMsg(null)} className="ui-toast__close" aria-label="Dismiss"><X size={14} /></button>
        </div>
      )}

      {view === "list" ? (
        <>
          {/* Header */}
          <header className="page-head page-head--row ui-rise">
            <div className="flex flex-col gap-1.5">
              <h1>{t("flashcards")}</h1>
              <p className="ui-lede">{t("flashcards_subtitle")}</p>
            </div>
            <div className="flex flex-wrap gap-2.5">
              {dueCards.length > 0 && (
                <button onClick={startStudy} className="btn-secondary fc-study-btn">
                  <GraduationCap size={17} /> {t("study_due")} <span className="ui-chip ui-chip--positive ui-number">{dueCards.length}</span>
                </button>
              )}
              <button onClick={handleOpenAdd} className="btn-primary">
                <Plus size={17} strokeWidth={2.5} /> {t("add_new_card")}
              </button>
            </div>
          </header>
          {/* Cards Grid */}
          {allCards.length === 0 ? (
            <div className="ui-empty ui-bubble">
              <span className="ui-icon-tile ui-icon-tile--action ui-empty__icon"><BookOpen size={26} /></span>
              <h3>{t("no_cards_title")}</h3>
              <p className="ui-meta max-w-sm">{t("no_cards_desc_language")}</p>
              <button onClick={handleOpenAdd} className="btn-primary mt-2">
                {t("add_first_card")}
              </button>
            </div>
          ) : (
            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {allCards.map((card) => {
                const isDue = dueCards.some((d) => d._id === card._id);
                const isFlipped = !!flippedListCards[card._id];
                return (
                  <div
                    key={card._id}
                    role="button"
                    tabIndex={0}
                    aria-pressed={isFlipped}
                    onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); toggleListCardFlip(card._id); } }}
                    onClick={() => toggleListCardFlip(card._id)}
                    className="fc-tile ui-rise"
                    style={{ ["--i" as string]: Math.min(allCards.indexOf(card), 8) }}
                  >
                    <div
                      className={`fc-flip${isFlipped ? " is-flipped" : ""}`}
                    >
                      {/* FRONT OF LIST CARD */}
                      <div className={`fc-face${isDue ? " is-due" : ""}`}>
                        <div className="flex justify-between items-start gap-2 mb-3">
                          <span className={`ui-chip${isDue ? " ui-chip--positive" : ""}`}>
                            {isDue ? t("due_now") : t("learning_badge")}
                          </span>
                          <div className="flex gap-1">
                            <button onClick={(e) => { e.stopPropagation(); handleOpenEdit(card); }} className="fc-mini-btn" aria-label={t("edit_flashcard_modal")}>
                              <Edit2 size={15} />
                            </button>
                            <button onClick={(e) => { e.stopPropagation(); setDeleteConfirmId(card._id); }} className="fc-mini-btn fc-mini-btn--danger" aria-label={t("delete")}>
                              <Trash2 size={15} />
                            </button>
                          </div>
                        </div>

                        <div className="flex-1 flex items-center justify-center">
                          <div className="fc-word">{card.targetWord}</div>
                        </div>

                        <div className="fc-hint">
                          {t("click_to_flip")}
                        </div>
                      </div>

                      {/* BACK OF LIST CARD */}
                      <div className={`fc-face fc-face--back${isDue ? " is-due" : ""}`}>
                        <div className="flex justify-between items-start gap-2 mb-2">
                          <span className="fc-label">
                            {t("translation_label")}
                          </span>
                          <button
                            onClick={(e) => { e.stopPropagation(); speakWord(card.turkishTranslation, 'tr', e); }}
                            className="fc-mini-btn"
                            aria-label="Listen"
                          >
                            <Volume2 size={15} />
                          </button>
                        </div>

                        <div className="flex-1 flex flex-col items-center justify-center overflow-y-auto max-h-[110px] py-1">
                          <div className="fc-word fc-word--sm">{card.turkishTranslation}</div>
                          {card.exampleSentence && (
                            <div className="fc-example">
                              "{card.exampleSentence}"
                            </div>
                          )}
                          {card.note && (
                            <div className="mt-1.5 text-xs flex gap-1 items-center justify-center text-[var(--l-muted)]">
                              <MessageSquare size={12} className="flex-shrink-0" />
                              <span className="truncate max-w-[150px]">{card.note}</span>
                            </div>
                          )}
                        </div>

                        <div className="fc-foot">
                          <span className="flex items-center gap-1"><Calendar size={12} /> {new Date(card.nextReviewDate).toLocaleDateString()}</span>
                          <span>{t("reviews")} {card.reviewCount || 0}</span>
                        </div>
                      </div>

                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      ) : (
        /* STUDY VIEW (QUIZLET STYLE REDESIGN) */
        <div id="study-container" className={`fc-study${isFullscreen ? ' is-fullscreen' : ''}`}>
          {studyFinished ? (
            <div className="quiz-result mx-auto">
              <div className="quiz-result__badge ui-pop" aria-hidden="true">
                <GraduationCap size={40} strokeWidth={2.2} />
              </div>
              <h2 className="quiz-result__title">{t("great_job")}</h2>
              <p className="ui-meta">
                {t("finished_reviewing")} {dueCards.length} {t("cards_today")}
              </p>
              <div className="quiz-result__stats" style={{ gridTemplateColumns: "1fr" }}>
                <div className="quiz-result__stat">
                  <div className="quiz-result__num ui-number" style={{ color: "var(--l-positive)" }}>
                    {studyResults.length > 0 ? (studyResults.reduce((a, b) => a + b, 0) / studyResults.length).toFixed(1) : "5.0"}/5
                  </div>
                  <div className="ui-meta">{t("average_score")}</div>
                </div>
              </div>
              <button onClick={finishStudy} className="btn-primary w-full quiz-cta">
                {t("back_to_list")}
              </button>
            </div>
          ) : (
            <>
              {/* Study Header Navigation */}
              <div className="flex items-center justify-between mb-4">
                <button onClick={finishStudy} className="btn-secondary fc-exit">
                  {t("exit_study")}
                </button>
                <div className="ui-chip ui-chip--action">
                  {t("spaced_rep")}
                </div>
              </div>

              {/* Study Card Body */}
              {dueCards[currentStudyIndex] && (
                <div className="flex flex-col items-stretch">
                  
                  {/* Large White Rounded Study Card */}
                  <div
                    role="button"
                    tabIndex={0}
                    aria-pressed={flipped}
                    onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); setFlipped(!flipped); } }}
                    onClick={() => setFlipped(!flipped)}
                    className="fc-tile fc-tile--study"
                  >
                    <div className={`fc-flip fc-flip--slow${flipped ? " is-flipped" : ""}`}>
                      {/* FRONT CARD */}
                      <div className="fc-face fc-face--study">
                        {/* Front Card Header */}
                        <div className="flex justify-between items-center w-full">
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              setHintVisible(!hintVisible);
                            }}
                            className="fc-hint-btn"
                          >
                            <Lightbulb size={16} /> {t("get_hint")}
                          </button>
                          
                          <div className="flex items-center gap-2">
                            <button
                              onClick={(e) => speakWord(dueCards[currentStudyIndex].targetWord, 'target', e)}
                              className="ui-icon-btn"
                              aria-label="Listen"
                            >
                              <Volume2 size={18} />
                            </button>
                            <button
                              onClick={(e) => toggleStar(dueCards[currentStudyIndex]._id, e)}
                              className="ui-icon-btn"
                              style={{ color: starredCards[dueCards[currentStudyIndex]._id] ? "var(--l-highlight-text)" : undefined }}
                              aria-label="Star"
                            >
                              <Star size={18} fill={starredCards[dueCards[currentStudyIndex]._id] ? "var(--l-highlight-text)" : "transparent"} />
                            </button>
                          </div>
                        </div>

                        {/* Front Card Middle Text */}
                        <div className="flex-1 flex flex-col items-center justify-center">
                          <div className="fc-word fc-word--xl">
                            {dueCards[currentStudyIndex].targetWord}
                          </div>
                          {hintVisible && (
                            <div className="fc-hint-box ui-pop">
                              {getHintText(dueCards[currentStudyIndex])}
                            </div>
                          )}
                        </div>

                        {/* Front Card Footer Tip */}
                        <div className="fc-hint">
                          {t("click_to_flip")}
                        </div>
                      </div>

                      {/* BACK CARD */}
                      <div className="fc-face fc-face--study fc-face--back">
                        {/* Back Card Header */}
                        <div className="flex justify-between items-center w-full">
                          <div className="fc-label">
                            {t("translation_label")}
                          </div>
                          <div className="flex items-center gap-2">
                            <button
                              onClick={(e) => speakWord(dueCards[currentStudyIndex].turkishTranslation, 'tr', e)}
                              className="ui-icon-btn"
                              aria-label="Listen"
                            >
                              <Volume2 size={18} />
                            </button>
                            <button
                              onClick={(e) => toggleStar(dueCards[currentStudyIndex]._id, e)}
                              className="ui-icon-btn"
                              style={{ color: starredCards[dueCards[currentStudyIndex]._id] ? "var(--l-highlight-text)" : undefined }}
                              aria-label="Star"
                            >
                              <Star size={18} fill={starredCards[dueCards[currentStudyIndex]._id] ? "var(--l-highlight-text)" : "transparent"} />
                            </button>
                          </div>
                        </div>

                        {/* Back Card Middle Text */}
                        <div className="flex-1 flex flex-col items-center justify-center overflow-y-auto max-h-[220px] py-4">
                          <div className="fc-word fc-word--lg mb-4">
                            {dueCards[currentStudyIndex].turkishTranslation}
                          </div>
                          
                          {dueCards[currentStudyIndex].exampleSentence && (
                            <div className="fc-note mb-2">
                              <div className="fc-note__label">{t("example_label")}</div>
                              <div className="italic">"{dueCards[currentStudyIndex].exampleSentence}"</div>
                            </div>
                          )}

                          {dueCards[currentStudyIndex].note && (
                            <div className="fc-note">
                              <div className="fc-note__label">{t("note_label")}</div>
                              <div>{dueCards[currentStudyIndex].note}</div>
                            </div>
                          )}
                        </div>

                        {/* Back Card Footer Tip */}
                        <div className="fc-hint">
                          {t("click_to_flip")}
                        </div>
                      </div>

                    </div>
                  </div>

                  {/* Rating Buttons - Fades in below the card ONLY when card is flipped */}
                  <div className={`fc-rate-wrap${flipped ? ' is-open' : ''}`}>
                    <div className="fc-rate-panel">
                      <div className="fc-rate-panel__title">{t("how_well_knew_sm2")}</div>
                      <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
                        {SCORE_KEYS.map((key, i) => (
                          <button
                            key={i}
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleStudyScore(i);
                            }}
                            className={`fc-rate fc-rate--${i}`}
                          >
                            <span className="fc-rate__num ui-number">{i}</span>
                            <span className="fc-rate__label">{t(key)}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  {/* Navigation Control Bar */}
                  <div className="fc-controls">
                    {/* Play/Pause Slideshow Button */}
                    <div className="flex items-center gap-1.5">
                      <button
                        onClick={toggleShuffle}
                        className={`ui-icon-btn${isShuffled ? ' is-on' : ''}`}
                        title={t("shuffle_deck")}
                      >
                        <Shuffle size={18} />
                      </button>
                      <button
                        onClick={() => setIsPlaying(!isPlaying)}
                        className={`ui-icon-btn${isPlaying ? ' is-on' : ''}`}
                        title={isPlaying ? t("pause_slideshow") : t("play_slideshow")}
                      >
                        {isPlaying ? <Pause size={18} /> : <Play size={18} />}
                      </button>
                    </div>

                    {/* Centered Controls */}
                    <div className="flex items-center gap-4">
                      <button
                        onClick={handlePrevCard}
                        disabled={currentStudyIndex === 0}
                        className="ui-icon-btn disabled:opacity-30 disabled:pointer-events-none"
                        aria-label="Previous"
                      >
                        <ArrowLeft size={20} />
                      </button>
                      
                      <span className="ui-number font-bold text-[var(--l-text2)]">
                        {currentStudyIndex + 1} / {dueCards.length}
                      </span>

                      <button
                        onClick={handleNextCard}
                        disabled={currentStudyIndex + 1 >= dueCards.length}
                        className="ui-icon-btn disabled:opacity-30 disabled:pointer-events-none"
                        aria-label="Next"
                      >
                        <ArrowRight size={20} />
                      </button>
                    </div>

                    {/* Fullscreen Button */}
                    <button
                      onClick={toggleFullscreen}
                      className="ui-icon-btn"
                      title={t("fullscreen_mode")}
                      aria-label={t("fullscreen_mode")}
                    >
                      <Maximize2 size={18} />
                    </button>
                  </div>

                  {/* Horizontal Linear Progress Bar */}
                  <div className="ui-progress" style={{ height: 8 }}>
                    <div
                      className="ui-progress__fill quiz-progress"
                      style={{ width: `${progressPercent}%` }}
                    />
                  </div>

                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* Add / Edit Modal */}
      {modal && (
        <div className="ui-modal-scrim animate-fade-in">
          <div className="ui-modal ui-rise" role="dialog" aria-modal="true">
            <div className="flex justify-between items-center mb-4">
              <h2 className="ui-modal__title">{modal === "add" ? t("add_flashcard_modal") : t("edit_flashcard_modal")}</h2>
              <button onClick={() => setModal(null)} className="ui-icon-btn" aria-label={t("cancel")}><X size={17} /></button>
            </div>

            <form onSubmit={handleSaveCard} className="space-y-4">
              <div>
                <label className="auth-label mb-1.5" htmlFor="fc-word">{t("english_word_label")}</label>
                <input
                  id="fc-word"
                  type="text"
                  required
                  placeholder={t("placeholder_target_word")}
                  value={formData.targetWord}
                  onChange={(e) => setFormData({ ...formData, targetWord: e.target.value })}
                  className="form-input"
                />
              </div>

              <div>
                <label className="auth-label mb-1.5" htmlFor="fc-translation">{t("turkish_translation_label")}</label>
                <input
                  id="fc-translation"
                  type="text"
                  required
                  placeholder={t("placeholder_translation")}
                  value={formData.turkishTranslation}
                  onChange={(e) => setFormData({ ...formData, turkishTranslation: e.target.value })}
                  className="form-input"
                />
              </div>

              <div>
                <label className="auth-label mb-1.5" htmlFor="fc-example">{t("example_sentence_optional")}</label>
                <textarea
                  id="fc-example"
                  placeholder={t("placeholder_example")}
                  value={formData.exampleSentence}
                  onChange={(e) => setFormData({ ...formData, exampleSentence: e.target.value })}
                  rows={2}
                  className="form-textarea resize-none"
                />
              </div>

              <div>
                <label className="auth-label mb-1.5" htmlFor="fc-note">{t("note_optional")}</label>
                <input
                  id="fc-note"
                  type="text"
                  placeholder={t("placeholder_note")}
                  value={formData.note}
                  onChange={(e) => setFormData({ ...formData, note: e.target.value })}
                  className="form-input"
                />
              </div>

              <div className="flex justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setModal(null)}
                  className="btn-secondary"
                >
                  {t("cancel")}
                </button>
                <button
                  type="submit"
                  className="btn-primary"
                >
                  {t("save_card")}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deleteConfirmId && (
        <div className="ui-modal-scrim animate-fade-in">
          <div className="ui-modal ui-modal--sm ui-rise" role="alertdialog" aria-modal="true">
            <h3 className="ui-modal__title mb-2">{t("delete_flashcard_title")}</h3>
            <p className="ui-meta mb-5">
              {t("delete_flashcard_warning")}
            </p>
            <div className="flex justify-end gap-3">
              <button
                onClick={() => setDeleteConfirmId(null)}
                className="btn-secondary"
              >
                {t("cancel")}
              </button>
              <button
                onClick={() => deleteConfirmId && handleDeleteCard(deleteConfirmId)}
                className="btn-danger"
              >
                {t("delete")}
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
