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
import { pushToOfflineQueue, isPendingBackendCard, processOfflineQueue, getFailedOfflineActions, getOfflineQueue, subscribeOfflineQueue } from "../utils/offlineQueue";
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
  reviewRevision?: number;
  aiContext?: {
    sentences: string[];
    mnemonic: string;
  };
}

function reviewedCard(card: CardData, score: number): CardData {
  const previous = card.interval || 0;
  const difference = 5 - score;
  const easinessFactor = Math.max(1.3,
    (card.easinessFactor || 2.5) + (0.1 - difference * (0.08 + difference * 0.02)));
  const interval = score < 3 || previous === 0 ? 1
    : previous === 1 ? 6 : Math.ceil(previous * easinessFactor);
  const reviewCount = (card.reviewCount || 0) + 1;

  const nextReviewDate = new Date(Date.now() + interval * 24 * 60 * 60 * 1000).toISOString();
  return { ...card, easinessFactor, interval, reviewCount, nextReviewDate };
}

const SCORE_KEYS = ["forgot", "hard", "okay", "easy", "very_easy", "perfect"];

type FlashcardSuggestion = { flashcardPhrase?: unknown; translation?: unknown; targetLanguage?: unknown; owner?: unknown };

export function FlashcardsPage({ suggestion }: { suggestion?: FlashcardSuggestion | null } = {}) {
  const { user, isGuest, token } = useAuth();
  const queueOwner = getUserProgressKey(user, isGuest, token);
  const localOnly = queueOwner === 'local_guest';
  const { t } = useLanguage();
  const { targetLanguage } = useTargetLanguage();
  const suggestedWord = suggestion?.targetLanguage === targetLanguage && suggestion?.owner === queueOwner
    && typeof suggestion.flashcardPhrase === "string" ? suggestion.flashcardPhrase : "";
  const suggestedTranslation = typeof suggestion?.translation === "string" ? suggestion.translation : "";
  const usedSuggestion = useRef(false);
  const captureContext = useSessionGuard(queueOwner, targetLanguage);
  const userId = user?.id || user?.email || (isGuest ? 'guest@lingua.ai' : 'unknown');
  const { isOffline } = useNetwork();
  const reviewInFlight = useRef<symbol | null>(null);
  const [rated, setRated] = useState<Set<string>>(new Set());
  const [reviewing, setReviewing] = useState(false);
  const [pendingRating, setPendingRating] = useState(false);
  const [pendingCards, setPendingCards] = useState<Set<string>>(new Set());
  const [failedReviewCount, setFailedReviewCount] = useState(0);
  useEffect(() => {
    const isCurrent = captureContext();
    const refresh = () => {
      if (!isCurrent()) return;
      try {
        setFailedReviewCount(getFailedOfflineActions().filter(action => action.type === 'review-flashcard').length);
        setPendingCards(new Set(getOfflineQueue().filter(action => action.type === 'review-flashcard'
          && dataTimeline.provenance(action) === 'CURRENT').map(action => String(action.payload.cardId ?? action.payload.id))));
      }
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
  const scope = JSON.stringify([queueOwner, targetLanguage, dataTimeline.context()]);
  const [visibleScope, setVisibleScope] = useState<string>();

  const fetchCards = useCallback(async () => {
    const isCurrent = captureContext();
    if (!isCurrent()) return;
    const requestConfig = getSessionRequestConfig();
    const loadCachedCards = () => {
      const readCards = (kind: "all" | "due"): CardData[] | null => {
        try {
          const value: unknown = JSON.parse(readTimelineCache(`flashcards_${kind}_${userId}_${targetLanguage}`, localOnly) ?? "null");
          return Array.isArray(value) ? value as CardData[] : null;
        } catch {
          return null;
        }
      };
      const all = readCards("all");
      if (all) setAllCards(all);
      const now = Date.now();
      const due = (all ?? readCards("due") ?? []).filter(card => Date.parse(card?.nextReviewDate) <= now);
      setDueCards(due);
      setOriginalDueCards(due);
    };
    setLoading(true);
    setError(null);
    try {
      if (localOnly) {
        loadCachedCards();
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
    } catch {
      if (!isCurrent()) return;
      console.error("Failed to fetch cards from server, loading cached.");
      loadCachedCards();
      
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
    if (!card || rated.has(card._id)) return;
    const submission = Symbol('review');
    reviewInFlight.current = submission;
    setReviewing(true);
    try {
      if (localOnly) {
        const { all } = await mutateLocalGuestCards<CardData>(targetLanguage,
          latest => latest.map(current => current._id === card._id ? reviewedCard(current, score) : current), isCurrent);
        if (!isCurrent()) return;
        setAllCards(all);
      } else {
        // Persist BEFORE the first HTTP attempt, even online. The queue owns the
        // one operation ID, retry policy, receipt replay and matching-ID ack.
        const actionId = await pushToOfflineQueue('review-flashcard', {
          cardId: card._id, score, expectedRevision: card.reviewRevision ?? 0,
        }, queueOwner);
        if (!isCurrent()) return;
        if (!isOffline) await processOfflineQueue(userId, true);
        if (!isCurrent()) return;
        if (getFailedOfflineActions().some(action => action.id === actionId)) {
          throw new Error('Flashcard review was rejected');
        }
        if (getOfflineQueue().some(action => action.id === actionId)) setPendingRating(true);
        const updatedAll = allCards.map(current => current._id === card._id ? reviewedCard(current, score) : current);
        setAllCards(updatedAll);
        try { writeTimelineCache(`flashcards_all_${userId}_${targetLanguage}`, JSON.stringify(updatedAll), localOnly); }
        catch { setError('Review is pending. The local card preview could not be cached.'); }
      }
      if (!isCurrent()) return;
      const reviewed = new Set(rated).add(card._id);
      setRated(reviewed);
      setStudyResults(previous => [...previous, score]);
      const next = dueCards.findIndex((candidate, index) => index > currentStudyIndex && !reviewed.has(candidate._id));
      const remaining = next === -1 ? dueCards.findIndex(candidate => !reviewed.has(candidate._id)) : next;
      if (remaining === -1) {
        setStudyFinished(true);
        setIsPlaying(false);
      } else {
        setCurrentStudyIndex(remaining);
        setFlipped(false);
        setHintVisible(false);
      }
    } catch {
      if (isCurrent()) {
        setIsPlaying(false);
        setError('Review could not be saved. Refresh your cards before continuing. Pending reviews are retained.');
      }
    } finally {
      if (reviewInFlight.current === submission) {
        reviewInFlight.current = null;
        if (isCurrent()) setReviewing(false);
      }
    }
  }, [captureContext, dueCards, currentStudyIndex, localOnly, targetLanguage, queueOwner, allCards, userId, isOffline, rated]);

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
    let active = true;
    void Promise.resolve().then(() => {
      if (!active) return;
      pendingMutationIds.current.clear();
      reviewInFlight.current = null;
      setRated(new Set());
      setReviewing(false);
      setPendingRating(false);
      setAllCards([]);
      setDueCards([]);
      setOriginalDueCards([]);
      if (suggestedWord && suggestedTranslation && !usedSuggestion.current) {
        usedSuggestion.current = true;
        setFormData({ targetWord: suggestedWord, turkishTranslation: suggestedTranslation, exampleSentence: "", note: "" });
        setModal("add");
      } else {
        setModal(null);
      }
      setSelectedCard(null);
      setDeleteConfirmId(null);
      setSuccessMsg(null);
      setIsPlaying(false);
      setView('list');
      setStudyResults([]);
      setVisibleScope(scope);
      return fetchCards();
    });
    return () => { active = false; };
  }, [user, targetLanguage, captureContext, fetchCards, scope, suggestedWord, suggestedTranslation]);

  useEffect(() => {
    const handleFullscreenChange = () => {
      setIsFullscreen(!!document.fullscreenElement);
    };
    document.addEventListener("fullscreenchange", handleFullscreenChange);
    return () => document.removeEventListener("fullscreenchange", handleFullscreenChange);
  }, []);

  // Slideshow previews answers without submitting a rating.
  useEffect(() => {
    let timer: any;
    if (isPlaying && view === "study" && !studyFinished) {
      timer = setInterval(() => {
        if (!flipped) {
          setFlipped(true);
        } else setIsPlaying(false);
      }, 4000);
    }
    return () => clearInterval(timer);
  }, [isPlaying, flipped, view, studyFinished]);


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
        
        showSuccess(t("flashcard_changes_pending"));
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
        
        showSuccess(t("flashcard_changes_pending"));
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
      console.error("Failed to save card");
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
      let actionId: string | undefined;
      try { actionId = await pushToOfflineQueue('delete-flashcard', { cardId }, queueOwner); }
      catch (error) { if (isCurrent()) setError((error as Error).message); return; }
      if (!isCurrent()) return;
      const updatedAll = allCards.filter(c => c._id !== cardId);
      const updatedDue = dueCards.filter(c => c._id !== cardId);
      setAllCards(updatedAll);
      setDueCards(updatedDue);
      setOriginalDueCards(originalDueCards.filter(c => c._id !== cardId));
      
      writeTimelineCache(`flashcards_all_${userId}_${targetLanguage}`, JSON.stringify(updatedAll), localOnly);
      writeTimelineCache(`flashcards_due_${userId}_${targetLanguage}`, JSON.stringify(updatedDue), localOnly);
      
      showSuccess(t(actionId ? "flashcard_changes_pending" : "flashcard_deleted"));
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
    } catch {
      if (!isCurrent()) return;
      console.error("Failed to delete card");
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
    const eligible = originalDueCards.filter(card => !pendingCards.has(card._id) && !rated.has(card._id));
    if (!eligible.length) return;
    setRated(new Set());
    setCurrentStudyIndex(0);
    setFlipped(false);
    setStudyFinished(false);
    setStudyResults([]);
    setPendingRating(false);
    setIsPlaying(false);
    setIsShuffled(false);
    setDueCards(eligible);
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
    if (reviewing) return;
    const ordered = isShuffled
      ? originalDueCards.filter(card => dueCards.some(candidate => candidate._id === card._id))
      : [...dueCards].sort(() => Math.random() - 0.5);
    setDueCards(ordered);
    setIsShuffled(!isShuffled);
    setCurrentStudyIndex(Math.max(0, ordered.findIndex(card => !rated.has(card._id))));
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
    if (reviewing) return;
    if (currentStudyIndex + 1 < dueCards.length) {
      setCurrentStudyIndex((prev) => prev + 1);
      setFlipped(false);
      setHintVisible(false);
    }
  };

  const handlePrevCard = () => {
    if (reviewing) return;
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
    if (reviewing) return;
    setView("list");
    fetchCards();
  };

  if (visibleScope !== scope || (loading && allCards.length === 0)) {
    return (
      <div className="min-h-screen flex items-center justify-center flex-col" style={{ background: "var(--l-bg)", color: "var(--l-text)" }}>
        <div className="w-10 h-10 border-4 border-indigo-500 border-t-transparent rounded-full animate-spin mb-4"></div>
        <p className="font-semibold">{t("loading_vocab")}</p>
      </div>
    );
  }

  // Calculate study progress percent
  const dueCount = dueCards.filter(card => !rated.has(card._id) && !pendingCards.has(card._id)).length;
  const progressPercent = dueCards.length > 0 ? (rated.size / dueCards.length) * 100 : 0;

  return (
    <div className="min-h-screen p-6 max-w-6xl mx-auto animate-fade-in" style={{ color: "var(--l-text)" }}>
      
      {/* Notifications */}
      {error && (
        <div className="fixed bottom-6 right-6 p-4 rounded-xl flex items-center gap-2 shadow-lg animate-fade-in z-50" style={{ background: "#FEE2E2", border: "1px solid #FCA5A5", color: "#B91C1C" }}>
          <AlertCircle size={18} />
          <span style={{ fontSize: "13px", fontWeight: 600 }}>{error}</span>
          <button onClick={() => setError(null)} className="ml-2 hover:opacity-70"><X size={14} /></button>
        </div>
      )}
      {failedReviewCount < 0 && (
        <div role="alert" className="p-4 mb-4 rounded-xl">
          Saved review work cannot be read. It has been preserved. Recover local storage before submitting reviews.
        </div>
      )}
      {failedReviewCount > 0 && (
        <div role="alert" className="p-4 mb-4 rounded-xl" style={{ background: "var(--l-surface)", border: "1px solid #F59E0B" }}>
          {failedReviewCount} review(s) could not be saved and were retained for inspection. They will not retry automatically.
          Refresh your cards to reconcile server state, then review the affected cards again.
          <button onClick={() => { void fetchCards(); }} className="ml-2 underline">Refresh cards</button>
        </div>
      )}
      {successMsg && (
        <div className="fixed bottom-6 right-6 p-4 rounded-xl flex items-center gap-2 shadow-lg animate-fade-in z-50" style={{ background: "#D1FAE5", border: "1px solid #6EE7B7", color: "#065F46" }}>
          <span style={{ fontSize: "13px", fontWeight: 600 }}>{successMsg}</span>
          <button onClick={() => setSuccessMsg(null)} className="ml-2 hover:opacity-70"><X size={14} /></button>
        </div>
      )}

      {view === "list" ? (
        <>
          {/* Header */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-8">
            <div>
              <h1 style={{ fontSize: "clamp(1.9rem, 4vw, 2.65rem)", fontWeight: 600 }}>{t("flashcards")}</h1>
              <p style={{ fontSize: "14px", color: "var(--l-muted)", marginTop: "2px" }}>
                {t("flashcards_subtitle")}
              </p>
            </div>
            <div className="flex gap-3">
              <button
                onClick={handleOpenAdd}
                className="flex items-center gap-2 px-5 py-2.5 rounded-xl transition-all duration-200"
                style={{ background: "#356859", color: "white", fontSize: "13px", fontWeight: 700, boxShadow: "0 4px 14px rgba(53,104,89,0.3)" }}
              >
                <Plus size={16} /> {t("add_new_card")}
              </button>
              {dueCount > 0 && (
                <button
                  onClick={startStudy}
                  className="flex items-center gap-2 px-5 py-2.5 rounded-xl transition-all duration-200"
                  style={{ background: "rgba(16,185,129,0.12)", border: "1px solid rgba(16,185,129,0.25)", color: "var(--l-success)", fontSize: "13px", fontWeight: 700 }}
                >
                  <GraduationCap size={16} /> {t("study_due")} ({dueCount})
                </button>
              )}
            </div>
          </div>
          {/* Cards Grid */}
          {allCards.length === 0 ? (
            <div className="p-12 rounded-2xl flex flex-col items-center justify-center text-center" style={{ background: "var(--l-surface)", border: "1px solid var(--l-border)" }}>
              <div className="w-12 h-12 rounded-full flex items-center justify-center mb-4" style={{ background: "rgba(53,104,89,0.12)" }}>
                <BookOpen size={22} color="#6366F1" />
              </div>
              <h3 style={{ fontSize: "18px", fontWeight: 700, marginBottom: "6px" }}>{t("no_cards_title")}</h3>
              <p style={{ fontSize: "13px", color: "var(--l-muted)", maxWidth: "320px", marginBottom: "20px" }}>
                {t("no_cards_desc_language")}
              </p>
              <button
                onClick={handleOpenAdd}
                className="px-6 py-2.5 rounded-xl text-white font-bold"
                style={{ background: "#6366F1", fontSize: "13px" }}
              >
                {t("add_first_card")}
              </button>
            </div>
          ) : (
            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {allCards.map((card) => {
                const isDue = !pendingCards.has(card._id) && !rated.has(card._id)
                  && dueCards.some((d) => d._id === card._id);
                const isFlipped = !!flippedListCards[card._id];
                return (
                  <div
                    key={card._id}
                    onClick={() => toggleListCardFlip(card._id)}
                    className="relative cursor-pointer select-none"
                    style={{ perspective: "1000px", height: "220px" }}
                  >
                    <div
                      className="absolute inset-0 transition-transform duration-500"
                      style={{
                        transformStyle: "preserve-3d",
                        transform: isFlipped ? "rotateY(180deg)" : "rotateY(0deg)",
                      }}
                    >
                      {/* FRONT OF LIST CARD */}
                      <div
                        className="absolute inset-0 p-5 rounded-2xl flex flex-col justify-between"
                        style={{
                          backfaceVisibility: "hidden",
                          background: "var(--l-surface)",
                          border: isDue ? "1.5px solid #10B981" : "1px solid var(--l-border)",
                          boxShadow: "0 4px 12px rgba(0,0,0,0.03)",
                        }}
                      >
                        <div className="flex justify-between items-start gap-2 mb-3">
                          <span className="px-2.5 py-0.5 rounded-md font-bold" style={{ fontSize: "10px", background: isDue ? "rgba(16,185,129,0.15)" : "var(--l-surface3)", color: isDue ? "#10B981" : "var(--l-muted)" }}>
                            {isDue ? t("due_now") : t("learning_badge")}
                          </span>
                          <div className="flex gap-2">
                            <button aria-label={t("edit")} onClick={(e) => { e.stopPropagation(); handleOpenEdit(card); }} className="p-1.5 rounded-lg hover:bg-[var(--l-card-hover)] transition-colors" style={{ color: "var(--l-muted)" }}>
                              <Edit2 size={14} />
                            </button>
                            <button aria-label={t("delete")} onClick={(e) => { e.stopPropagation(); setDeleteConfirmId(card._id); }} className="p-1.5 rounded-lg hover:bg-red-50 transition-colors" style={{ color: "#F87171" }}>
                              <Trash2 size={14} />
                            </button>
                          </div>
                        </div>

                        <div className="flex-1 flex items-center justify-center">
                          <div style={{ fontSize: "24px", fontWeight: 800, color: "var(--l-text)", textAlign: "center" }}>{card.targetWord}</div>
                        </div>

                        <div className="text-center text-[10px] font-semibold text-[var(--l-muted)] mt-2">
                          {t("click_to_flip")}
                        </div>
                      </div>

                      {/* BACK OF LIST CARD */}
                      <div
                        className="absolute inset-0 p-5 rounded-2xl flex flex-col justify-between"
                        style={{
                          backfaceVisibility: "hidden",
                          transform: "rotateY(180deg)",
                          background: "var(--l-surface)",
                          border: isDue ? "1.5px solid #10B981" : "1px solid var(--l-border)",
                          boxShadow: "0 4px 12px rgba(0,0,0,0.03)",
                        }}
                      >
                        <div className="flex justify-between items-start gap-2 mb-2">
                          <span className="text-[10px] font-bold text-indigo-500 uppercase tracking-widest">
                            {t("translation_label")}
                          </span>
                          <button
                            onClick={(e) => { e.stopPropagation(); speakWord(card.turkishTranslation, 'tr', e); }}
                            className="p-1.5 rounded-lg hover:bg-[var(--l-card-hover)] transition-colors"
                            style={{ color: "var(--l-muted)" }}
                          >
                            <Volume2 size={14} />
                          </button>
                        </div>

                        <div className="flex-1 flex flex-col items-center justify-center overflow-y-auto max-h-[110px] py-1">
                          <div style={{ fontSize: "20px", fontWeight: 800, color: "var(--l-text)", textAlign: "center" }}>{card.turkishTranslation}</div>
                          {card.exampleSentence && (
                            <div className="mt-2 p-1.5 rounded-lg text-[10px] w-full text-center italic" style={{ background: "var(--l-surface3)", color: "var(--l-text2)" }}>
                              "{card.exampleSentence}"
                            </div>
                          )}
                          {card.note && (
                            <div className="mt-1 text-[10px] flex gap-1 items-center justify-center text-[var(--l-muted)]">
                              <MessageSquare size={10} className="flex-shrink-0" />
                              <span className="truncate max-w-[150px]">{card.note}</span>
                            </div>
                          )}
                        </div>

                        <div className="mt-2 pt-2 flex items-center justify-between border-t" style={{ borderColor: "var(--l-border-subtle)", fontSize: "10px", color: "var(--l-subtle)" }}>
                          <span className="flex items-center gap-1"><Calendar size={10} /> {new Date(card.nextReviewDate).toLocaleDateString()}</span>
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
        <div id="study-container" className={`max-w-3xl mx-auto py-6 px-4 flex flex-col justify-center ${isFullscreen ? 'h-screen w-full flex justify-center flex-col p-12 bg-slate-900 text-white' : ''}`}>
          {studyFinished ? (
            <div className="flex flex-col items-center justify-center p-8 rounded-2xl text-center" style={{ background: "var(--l-surface)", border: "1px solid var(--l-border)", color: "var(--l-text)" }}>
              <div className="w-16 h-16 rounded-full flex items-center justify-center mb-6" style={{ background: "linear-gradient(135deg, #10B981, #06B6D4)", boxShadow: "0 0 40px rgba(16,185,129,0.3)" }}>
                <GraduationCap size={28} color="white" />
              </div>
              <h2 style={{ fontSize: "24px", fontWeight: 800, marginBottom: "8px" }}>{t("review_session_finished")}</h2>
              <p style={{ fontSize: "14px", color: "var(--l-muted)", marginBottom: "24px" }}>
                {t("study_remaining")} {dueCards.length - studyResults.length}
              </p>
              {pendingRating && [...rated].some(id => pendingCards.has(id)) &&
                <p role="status">{t("review_pending")}</p>}
              
              <div className="px-6 py-4 rounded-xl mb-8" style={{ background: "rgba(16,185,129,0.1)", border: "1px solid rgba(16,185,129,0.2)" }}>
                <div style={{ fontSize: "30px", fontWeight: 800, color: "var(--l-success)" }}>
                  {(studyResults.reduce((a, b) => a + b, 0) / studyResults.length).toFixed(1)}/5
                </div>
                <div style={{ fontSize: "12px", color: "var(--l-muted)" }}>{t("average_score")}</div>
              </div>

              <button
                onClick={finishStudy}
                className="w-full py-3 rounded-xl text-white font-bold transition-transform hover:scale-102"
                style={{ background: "#356859" }}
              >
                {t("back_to_list")}
              </button>
            </div>
          ) : (
            <>
              {/* Study Header Navigation */}
              <div className="flex items-center justify-between mb-4">
                <button onClick={finishStudy} className="flex items-center gap-1.5 text-xs font-bold text-indigo-500 hover:underline">
                  {t("exit_study")}
                </button>
                <div className="text-xs font-bold" style={{ color: "var(--l-muted)" }}>
                  {t("spaced_rep")}
                </div>
              </div>

              {/* Study Card Body */}
              {dueCards[currentStudyIndex] && (
                <div className="flex flex-col items-stretch">
                  
                  <section className="lugani-study-card">
                    <div className="lugani-study-tools">
                      <button type="button" className="btn-secondary" onClick={() => setHintVisible(!hintVisible)}
                        aria-expanded={hintVisible}>
                        <Lightbulb size={17} aria-hidden="true" />{t("get_hint")}
                      </button>
                      <button type="button" className="lugani-icon-button" aria-label={t("listen")}
                        onClick={e => speakWord(dueCards[currentStudyIndex].targetWord, 'target', e)}>
                        <Volume2 size={20} aria-hidden="true" />
                      </button>
                      <button type="button" className="lugani-icon-button" aria-label={t("star_card")}
                        aria-pressed={!!starredCards[dueCards[currentStudyIndex]._id]}
                        onClick={e => toggleStar(dueCards[currentStudyIndex]._id, e)}>
                        <Star size={20} aria-hidden="true" fill={starredCards[dueCards[currentStudyIndex]._id] ? "currentColor" : "none"} />
                      </button>
                    </div>

                    <h2 dir="auto">{dueCards[currentStudyIndex].targetWord}</h2>
                    {hintVisible && <p className="lugani-muted" dir="auto">{getHintText(dueCards[currentStudyIndex])}</p>}
                    <div id="flashcard-translation" aria-live="polite">
                      {flipped && <div className="lugani-study-translation">
                        <div className="flex items-center justify-center gap-3">
                          <strong dir="auto">{dueCards[currentStudyIndex].turkishTranslation}</strong>
                          <button type="button" className="lugani-icon-button" aria-label={t("listen_translation")}
                            onClick={e => speakWord(dueCards[currentStudyIndex].turkishTranslation, 'tr', e)}>
                            <Volume2 size={19} aria-hidden="true" />
                          </button>
                        </div>
                        {dueCards[currentStudyIndex].exampleSentence && <p dir="auto">{dueCards[currentStudyIndex].exampleSentence}</p>}
                        {dueCards[currentStudyIndex].note && <p className="lugani-muted" dir="auto">{dueCards[currentStudyIndex].note}</p>}
                      </div>}
                    </div>
                    <button type="button" className={flipped ? "btn-secondary" : "btn-primary"}
                      aria-expanded={flipped} aria-controls="flashcard-translation"
                      onClick={() => setFlipped(!flipped)}>
                      {t(flipped ? "hide_translation" : "reveal_translation")}
                    </button>
                  </section>

                  {flipped && !rated.has(dueCards[currentStudyIndex]._id) && (
                    <div className="lugani-study-review">
                      <h3>{t("how_well_knew_sm2")}</h3>
                      <div className="lugani-study-ratings">
                        {SCORE_KEYS.map((key, i) => (
                          <button type="button" key={i} className="btn-secondary" disabled={reviewing}
                            onClick={() => void handleStudyScore(i)}>
                            <strong>{i}</strong><span>{t(key)}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Navigation Control Bar */}
                  <div className="flex items-center justify-between px-2 mb-4 w-full">
                    {/* Play/Pause Slideshow Button */}
                    <div className="flex items-center gap-1.5">
                      <button
                        onClick={toggleShuffle}
                        className={`p-3 rounded-full transition-all ${isShuffled ? 'bg-indigo-500/15 text-indigo-500' : 'hover:bg-[var(--l-card-hover)] text-[var(--l-muted)]'}`}
                        title={t("shuffle_deck")}
                      >
                        <Shuffle size={18} />
                      </button>
                      <button
                        onClick={() => setIsPlaying(!isPlaying)}
                        className={`p-3 rounded-full transition-all ${isPlaying ? 'bg-indigo-500/15 text-indigo-500' : 'hover:bg-[var(--l-card-hover)] text-[var(--l-muted)]'}`}
                        title={isPlaying ? t("pause_slideshow") : t("play_slideshow")}
                      >
                        {isPlaying ? <Pause size={18} /> : <Play size={18} />}
                      </button>
                    </div>

                    {/* Centered Controls */}
                    <div className="flex items-center gap-6">
                      <button
                        onClick={handlePrevCard}
                        aria-label={t("previous_card")}
                        disabled={currentStudyIndex === 0}
                        className="p-3 rounded-full hover:bg-[var(--l-card-hover)] disabled:opacity-30 disabled:pointer-events-none transition-colors text-[var(--l-muted)]"
                      >
                        <ArrowLeft size={20} />
                      </button>
                      
                      <span className="text-sm font-semibold tracking-wide text-[var(--l-text2)]">
                        {t("study_remaining")} {dueCards.length - studyResults.length}
                      </span>

                      <button
                        onClick={handleNextCard}
                        aria-label={t("next_card")}
                        disabled={currentStudyIndex + 1 >= dueCards.length}
                        className="p-3 rounded-full hover:bg-[var(--l-card-hover)] disabled:opacity-30 disabled:pointer-events-none transition-colors text-[var(--l-muted)] border border-[var(--l-border)]"
                      >
                        <ArrowRight size={20} />
                      </button>
                    </div>

                    {/* Fullscreen Button */}
                    <button
                      onClick={toggleFullscreen}
                      className="p-3 rounded-full hover:bg-[var(--l-card-hover)] transition-colors text-[var(--l-muted)]"
                      title={t("fullscreen_mode")}
                    >
                      <Maximize2 size={18} />
                    </button>
                  </div>

                  {/* Horizontal Linear Progress Bar */}
                  <div className="w-full h-1.5 rounded-full overflow-hidden" style={{ background: "var(--l-border-subtle)" }}>
                    <div
                      className="h-full bg-indigo-500 rounded-full transition-all duration-300"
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
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ background: "rgba(0,0,0,0.5)", backdropFilter: "blur(4px)" }}>
          <div className="w-full max-w-md p-6 rounded-2xl shadow-2xl animate-fade-in" style={{ background: "var(--l-surface)", border: "1px solid var(--l-border)" }}>
            <div className="flex justify-between items-center mb-4">
              <h2 style={{ fontSize: "18px", fontWeight: 800 }}>{modal === "add" ? t("add_flashcard_modal") : t("edit_flashcard_modal")}</h2>
              <button onClick={() => setModal(null)} className="p-1.5 rounded-lg hover:bg-[var(--l-card-hover)]"><X size={16} /></button>
            </div>

            <form onSubmit={handleSaveCard} className="space-y-4">
              <div>
                <label htmlFor="card-word" className="block text-xs font-bold mb-1.5" style={{ color: "var(--l-muted)" }}>{t("target_word")}</label>
                <input
                  id="card-word"
                  type="text"
                  required
                  placeholder={t("placeholder_target_word")}
                  value={formData.targetWord}
                  onChange={(e) => setFormData({ ...formData, targetWord: e.target.value })}
                  className="form-input"
                />
              </div>

              <div>
                <label htmlFor="card-translation" className="block text-xs font-bold mb-1.5" style={{ color: "var(--l-muted)" }}>{t("turkish_translation_label")}</label>
                <input
                  id="card-translation"
                  type="text"
                  required
                  placeholder={t("placeholder_translation")}
                  value={formData.turkishTranslation}
                  onChange={(e) => setFormData({ ...formData, turkishTranslation: e.target.value })}
                  className="form-input"
                />
              </div>

              <div>
                <label htmlFor="card-example" className="block text-xs font-bold mb-1.5" style={{ color: "var(--l-muted)" }}>{t("example_sentence_optional")}</label>
                <textarea
                  id="card-example"
                  placeholder={t("placeholder_example")}
                  value={formData.exampleSentence}
                  onChange={(e) => setFormData({ ...formData, exampleSentence: e.target.value })}
                  rows={2}
                  className="form-textarea resize-none"
                />
              </div>

              <div>
                <label htmlFor="card-note" className="block text-xs font-bold mb-1.5" style={{ color: "var(--l-muted)" }}>{t("note_optional")}</label>
                <input
                  id="card-note"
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
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ background: "rgba(0,0,0,0.5)", backdropFilter: "blur(4px)" }}>
          <div className="w-full max-w-sm p-6 rounded-2xl shadow-2xl animate-fade-in" style={{ background: "var(--l-surface)", border: "1px solid var(--l-border)" }}>
            <h3 style={{ fontSize: "16px", fontWeight: 800, marginBottom: "8px" }}>{t("delete_flashcard_title")}</h3>
            <p style={{ fontSize: "13px", color: "var(--l-muted)", marginBottom: "20px" }}>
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
