import { dataTimeline } from '../utils/dataTimeline';
import { readTimelineCache, writeTimelineCache } from '../utils/timelineCache';
import { targetLanguageCode, targetLanguageTtsLocale } from '../utils/targetLanguage';
import type { TargetLanguageCode } from '../types/language';
import { useState, useEffect, useRef, useCallback } from "react";
import { VocabularyWorkspace } from "../components/flashcards/VocabularyWorkspace";
import { playFeedback } from "../utils/soundService";
import { isAxiosError } from "axios";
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

export interface CardData {
  _id: string;
  userId: string;
  targetWord: string;
  turkishTranslation: string;
  nativeLanguage?: string;
  nativeTranslation?: string;
  targetLanguage?: TargetLanguageCode;
  exampleSentence?: string;
  note?: string;
  interval: number;
  easinessFactor: number;
  nextReviewDate: string;
  createdAt?: string;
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

const blankForm = { targetWord: "", turkishTranslation: "", exampleSentence: "", note: "" };
export type CardForm = typeof blankForm;

type FlashcardSuggestion = { flashcardPhrase?: unknown; translation?: unknown; targetLanguage?: unknown; owner?: unknown };

export function FlashcardsPage({ suggestion, onEditorDone }: {
  suggestion?: FlashcardSuggestion | null;
  onEditorDone?: (result?: { word: string; translation: string; pending: boolean }) => void;
} = {}) {
  const { user, isGuest, token } = useAuth();
  const queueOwner = getUserProgressKey(user, isGuest, token);
  const localOnly = queueOwner === 'local_guest';
  const { t, language } = useLanguage();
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
  const [pendingChanges, setPendingChanges] = useState(0);
  const [failedReviewCount, setFailedReviewCount] = useState(0);
  useEffect(() => {
    const isCurrent = captureContext();
    const refresh = () => {
      if (!isCurrent()) return;
      try {
        setFailedReviewCount(getFailedOfflineActions().filter(action => action.type === 'review-flashcard').length);
        const changes = getOfflineQueue().filter(action =>
          action.type.endsWith('-flashcard') && dataTimeline.provenance(action) === 'CURRENT');
        setPendingChanges(changes.length);
        setPendingCards(new Set(changes.filter(action => action.type === 'review-flashcard')
          .map(action => String(action.payload.cardId ?? action.payload.id))));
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
  const writeInFlight = useRef<symbol | null>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [writing, setWriting] = useState(false);
  const [initialForm, setInitialForm] = useState(blankForm);
  const [detailId, setDetailId] = useState<string | null>(null);

  // Data states
  const [allCards, setAllCards] = useState<CardData[]>([]);
  const [dueCards, setDueCards] = useState<CardData[]>([]);
  const [originalDueCards, setOriginalDueCards] = useState<CardData[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Form states
  const [formData, setFormData] = useState(blankForm);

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
  const [paused, setPaused] = useState(false);
  const [resumeCards, setResumeCards] = useState<CardData[]>([]);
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
      const cachedDue = all ?? readCards("due");
      const due = (cachedDue ?? []).filter(card => Date.parse(card?.nextReviewDate) <= now);
      setDueCards(due);
      setOriginalDueCards(due);
      return cachedDue !== null;
    };
    setLoading(true);
    setLoadFailed(false);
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
      const cached = loadCachedCards();
      setLoadFailed(true);
      if (cached) setError(t("offline_data"));
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [captureContext, localOnly, targetLanguage, t, userId]);

  const handleStudyScore = useCallback(async (score: number) => {
    const isCurrent = captureContext();
    if (!isCurrent() || reviewInFlight.current) return;
    const card = dueCards[currentStudyIndex];
    if (!card || rated.has(card._id) || pendingCards.has(card._id)) return;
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
      playFeedback('confirm');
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
  }, [captureContext, dueCards, currentStudyIndex, localOnly, targetLanguage, queueOwner, allCards, userId, isOffline, rated, pendingCards]);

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
      writeInFlight.current = null;
      setWriting(false);
      setDetailId(null);
      setStarredCards({});
      setPaused(false);
      setResumeCards([]);
      if ('speechSynthesis' in window) window.speechSynthesis.cancel();
      setRated(new Set());
      setReviewing(false);
      setPendingRating(false);
      setAllCards([]);
      setDueCards([]);
      setOriginalDueCards([]);
      if (suggestedWord && (suggestedTranslation || onEditorDone) && !usedSuggestion.current) {
        usedSuggestion.current = true;
        const prefilled = { ...blankForm, targetWord: suggestedWord, turkishTranslation: suggestedTranslation };
        setFormData(prefilled);
        setInitialForm(prefilled);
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
  }, [user, targetLanguage, captureContext, fetchCards, scope, suggestedWord, suggestedTranslation, onEditorDone]);

  useEffect(() => {
    const handleFullscreenChange = () => {
      setIsFullscreen(!!document.fullscreenElement);
    };
    document.addEventListener("fullscreenchange", handleFullscreenChange);
    return () => {
      document.removeEventListener("fullscreenchange", handleFullscreenChange);
      clearTimeout(noticeTimer.current);
      if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    };
  }, []);

  // Slideshow previews answers without submitting a rating.
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined;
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
    setError(null);
    setInitialForm(blankForm);
    setFormData(blankForm);
    setModal("add");
  };

  const handleOpenEdit = (card: CardData) => {
    setError(null);
    setSelectedCard(card);
    const draft = {
      targetWord: card.targetWord,
      turkishTranslation: card.turkishTranslation,
      exampleSentence: card.exampleSentence || "",
      note: card.note || "",
    };
    setInitialForm(draft);
    setFormData(draft);
    setModal("edit");
  };

  const handleSaveCard = async (e: React.FormEvent) => {
    e.preventDefault();
    const isCurrent = captureContext();
    if (!isCurrent() || !modal || writeInFlight.current || (onEditorDone && loading)) return;
    if (!formData.targetWord.trim() || !formData.turkishTranslation.trim()) {
      setError(t("field_required_error"));
      return;
    }
    const submission = Symbol('save');
    writeInFlight.current = submission;
    setWriting(true);
    setError(null);
    try { await saveCard(); }
    catch { if (isCurrent()) setError(t('failed_save_card')); }
    finally {
      if (writeInFlight.current === submission) {
        writeInFlight.current = null;
        if (isCurrent()) setWriting(false);
      }
    }
  };

  const saveCard = async () => {
    const isCurrent = captureContext();

    if (localOnly) {
      try {
        const newCard: CardData = { _id: `local_${createFlashcardOperationId()}`, userId, ...formData,
          interval: 0, easinessFactor: 2.5, nextReviewDate: new Date().toISOString(),
          createdAt: new Date().toISOString(), reviewCount: 0 };
        const { all, due } = await mutateLocalGuestCards<CardData>(targetLanguage, latest => modal === 'add'
          ? [newCard, ...latest] : latest.map(card => card._id === selectedCard?._id ? { ...card, ...formData } : card), isCurrent);
        if (!isCurrent()) return;
        setAllCards(all); setDueCards(due); setOriginalDueCards(due); setModal(null);
        showSuccess(t(modal === 'add' ? 'flashcard_created' : 'flashcard_updated'));
        onEditorDone?.({ word: formData.targetWord, translation: formData.turkishTranslation, pending: false });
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
          createdAt: new Date().toISOString(),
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
      onEditorDone?.({ word: formData.targetWord, translation: formData.turkishTranslation, pending: true });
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
      if (onEditorDone) onEditorDone({ word: formData.targetWord, translation: formData.turkishTranslation, pending: false });
      else void fetchCards();
    } catch (err) {
      if (!isCurrent()) return;
      console.error("Failed to save card");
      const message: unknown = isAxiosError(err) ? err.response?.data?.message : undefined;
      setError(typeof message === 'string' ? message : t("failed_save_card"));
    }
  };

  const handleDeleteCard = async (cardId: string) => {
    const isCurrent = captureContext();
    if (!isCurrent() || writeInFlight.current) return;
    const submission = Symbol('delete');
    writeInFlight.current = submission;
    setWriting(true);
    setError(null);
    try { await deleteCard(cardId); }
    catch { if (isCurrent()) setError(t('failed_delete_card')); }
    finally {
      if (writeInFlight.current === submission) {
        writeInFlight.current = null;
        if (isCurrent()) setWriting(false);
      }
    }
  };

  const deleteCard = async (cardId: string) => {
    const isCurrent = captureContext();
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
    playFeedback('confirm');
    setSuccessMsg(msg);
    clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => { if (isCurrent()) setSuccessMsg(null); }, 3000);
  };

  // Study functions
  const startStudy = () => {
    if (failedReviewCount < 0) return;
    setSuccessMsg(null);
    setError(null);
    if (paused && resumeCards.length && !loading) {
      const refreshed = new Map(originalDueCards.map(card => [card._id, card]));
      const retained = resumeCards.flatMap(card => {
        if (rated.has(card._id)) return [card];
        const current = refreshed.get(card._id);
        return current && !pendingCards.has(card._id) ? [current] : [];
      });
      const next = retained.findIndex(card => !rated.has(card._id));
      if (next >= 0) {
        const previous = retained.findIndex(card => card._id === resumeCards[currentStudyIndex]?._id);
        setCurrentStudyIndex(previous < 0 ? next : previous);
        setDueCards(retained);
        resetFace();
        setView('study');
        return;
      }
    }
    const eligible = originalDueCards.filter(card => !pendingCards.has(card._id) && !rated.has(card._id));
    if (!eligible.length) return;
    setRated(new Set());
    setPaused(false);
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


  const stopSpeech = () => {
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
  };

  const speakWord = (text: string, translation = false) => {
    if ('speechSynthesis' in window) {
      stopSpeech();
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = translation ? 'tr-TR' : targetLanguageTtsLocale(targetLanguage);
      window.speechSynthesis.speak(utterance);
    } else {
      setError(t("tts_unsupported"));
    }
  };

  const toggleStar = (cardId: string) => {
    playFeedback('toggle');
    setStarredCards(previous => ({ ...previous, [cardId]: !previous[cardId] }));
  };

  const resetFace = () => {
    stopSpeech();
    setFlipped(false);
    setHintVisible(false);
  };

  const toggleShuffle = () => {
    if (reviewInFlight.current) return;
    const ordered = isShuffled
      ? originalDueCards.filter(card => dueCards.some(candidate => candidate._id === card._id))
      : [...dueCards];
    if (!isShuffled) {
      for (let index = ordered.length - 1; index > 0; index--) {
        const other = Math.floor(Math.random() * (index + 1));
        [ordered[index], ordered[other]] = [ordered[other], ordered[index]];
      }
    }
    if (!ordered.length) return;
    setDueCards(ordered);
    setIsShuffled(!isShuffled);
    setCurrentStudyIndex(Math.max(0, ordered.findIndex(card => !rated.has(card._id))));
    resetFace();
  };

  const toggleFullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    else void document.getElementById("study-container")?.requestFullscreen?.().catch(() => {});
  };

  const handleNextCard = () => {
    if (reviewInFlight.current || currentStudyIndex + 1 >= dueCards.length) return;
    setCurrentStudyIndex(previous => previous + 1);
    resetFace();
  };

  const handlePrevCard = () => {
    if (reviewInFlight.current || currentStudyIndex === 0) return;
    setCurrentStudyIndex(previous => previous - 1);
    resetFace();
  };

  const getHintText = (card: CardData) => {
    if (card.note) return card.note;
    if (card.turkishTranslation) {
      const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
      const prefix = Array.from(segmenter.segment(card.turkishTranslation), part => part.segment).slice(0, 2).join('');
      return `${t("starts_with")} ?${prefix}??`;
    }
    return t("no_hint_available");
  };

  const finishStudy = () => {
    if (reviewInFlight.current) return;
    stopSpeech();
    setIsPlaying(false);
    if (document.fullscreenElement?.id === 'study-container') void document.exitFullscreen().catch(() => {});
    setResumeCards(studyFinished ? [] : dueCards);
    setPaused(!studyFinished);
    setView("list");
    void fetchCards();
  };

  const ready = visibleScope === scope;
  const dueIds = new Set(originalDueCards.filter(card => !rated.has(card._id) && !pendingCards.has(card._id)).map(card => card._id));
  const detail = allCards.find(card => card._id === detailId);
  const reviewNotice = failedReviewCount < 0
    ? language === 'tr' ? 'Kayıtlı tekrarlar okunamadı. Yerel depolamayı onarıp tekrar dene.' : 'Saved review work cannot be read. Recover local storage before submitting reviews.'
    : failedReviewCount > 0
      ? language === 'tr' ? `${failedReviewCount} tekrar eşitlenemedi ve kendiliğinden yeniden denenmeyecek. Kartlarını yenileyip tekrar dene.`
        : `Failed reviews retained for inspection (${failedReviewCount}) will not retry automatically. Refresh your cards before reviewing them again.`
      : null;

  return (
    <VocabularyWorkspace key={scope} t={t} language={language ?? 'en'} target={targetLanguageCode(targetLanguage)}
      loading={!ready || (loading && allCards.length === 0)} loadFailed={ready && loadFailed}
      cards={ready ? allCards : []} due={dueIds}
      starred={starredCards} onStar={toggleStar} onSpeak={speakWord} onStopSpeech={stopSpeech}
      error={ready ? error : null} success={ready ? successMsg : null} onClearError={() => setError(null)}
      onRefresh={() => void fetchCards()} failedReviews={failedReviewCount} reviewNotice={reviewNotice} pendingChanges={pendingChanges}
      detail={ready ? detail : undefined} onDetail={setDetailId} onAdd={handleOpenAdd} onEdit={handleOpenEdit}
      deleteId={ready ? deleteConfirmId : null} onDelete={setDeleteConfirmId} onConfirmDelete={handleDeleteCard}
      modal={ready ? modal : null} form={formData} setForm={setFormData} writing={writing}
      dirty={Object.keys(formData).some(key => formData[key as keyof CardForm] !== initialForm[key as keyof CardForm])}
      editorOnly={!!onEditorDone} loadingEditor={!!onEditorDone && loading}
      onCloseForm={() => { setError(null); setModal(null); onEditorDone?.(); }} onSave={handleSaveCard}
      onStart={startStudy} paused={paused && !loading && dueIds.size > 0}
      study={ready && view === 'study' ? {
        cards: dueCards, card: dueCards[currentStudyIndex], index: currentStudyIndex, rated, reviewing,
        results: studyResults, finished: studyFinished, flipped, hint: hintVisible,
        onFlip: () => setFlipped(previous => !previous), onHint: () => setHintVisible(previous => !previous),
        hintText: dueCards[currentStudyIndex] ? getHintText(dueCards[currentStudyIndex]) : '',
        onScore: handleStudyScore, onExit: finishStudy,
        onPrevious: handlePrevCard, onNext: handleNextCard, onShuffle: toggleShuffle, shuffled: isShuffled,
        onSlideshow: () => setIsPlaying(previous => !previous), playing: isPlaying,
        onFullscreen: toggleFullscreen, fullscreen: isFullscreen,
        pending: pendingRating && [...rated].some(id => pendingCards.has(id)),
      } : undefined} />
  );
}
