import { useEffect, useState } from "react";
import apiClient from "../../api/apiClient";
import { learningCatalog } from "../../api/learningApi";
import type { Course } from "../../api/learningApi";
import { useAuth } from "../../context/AuthContext";
import { useNetwork } from "../../context/NetworkContext";
import { useSync } from "../../context/SyncContext";
import { useTargetLanguage } from "../../context/TargetLanguageContext";
import { dataTimeline } from "../../utils/dataTimeline";
import { loadLessonCatalog } from "../../utils/lessonCatalog";
import type { LessonCatalog } from "../../utils/lessonCatalog";
import { lessonLanguageCode } from "../../utils/lessonLanguage";
import { getSessionRequestConfig } from "../../utils/queueSession";
import { targetLanguageCode } from "../../utils/targetLanguage";
import { readTimelineCache } from "../../utils/timelineCache";
import { getUserProgressKey } from "../../utils/userKey";
import { useSessionGuard } from "../../utils/useSessionGuard";
import type { ReviewSource } from "../../utils/progressInsights";

export interface VocabularyCard extends ReviewSource { readonly reviewCount?: number }
/** "cache" marks data read from this device while the account cannot be reached. */
export type Source<T> = { status: "loading" } | { status: "ready"; data: T; origin: "server" | "cache" } | { status: "unavailable" };

interface Loaded { scope: string; cards: Source<VocabularyCard[]>; courses: Source<Course[]>; lessons: Source<LessonCatalog> }

const loading = { status: "loading" } as const;
const unavailable = { status: "unavailable" } as const;

function cached<T>(key: string, localOnly: boolean, valid: (value: unknown) => value is T): Source<T> {
  try {
    const value: unknown = JSON.parse(readTimelineCache(key, localOnly) ?? "null");
    return valid(value) ? { status: "ready", data: value, origin: "cache" } : unavailable;
  } catch {
    return unavailable;
  }
}
const isArray = <T,>(value: unknown): value is T[] => Array.isArray(value);

/**
 * Read-only companions to ProgressContext for the Progress page: flashcards
 * (saved words and review history) and course catalogs. Every response is
 * tied to the owner/language/timeline scope it was requested for, so a late
 * reply cannot paint another account's or language's numbers.
 */
export function useProgressData() {
  const { user, isGuest, token } = useAuth();
  const { targetLanguage } = useTargetLanguage();
  const { isOffline } = useNetwork();
  const { syncRevision } = useSync();
  const owner = getUserProgressKey(user, isGuest, token);
  const localOnly = owner === "local_guest";
  const userId = user?.id || user?.email || (isGuest ? "guest@lingua.ai" : "unknown");
  const captureContext = useSessionGuard(owner, targetLanguage);
  const scope = JSON.stringify([owner, targetLanguage, dataTimeline.context(), isOffline, syncRevision]);
  const [loaded, setLoaded] = useState<Loaded>();

  useEffect(() => {
    const isCurrent = captureContext();
    let active = true;
    const current = () => active && isCurrent();
    const cardsKey = `flashcards_all_${userId}_${targetLanguage}`;
    const coursesKey = JSON.stringify(["learning_catalog_v1", owner, targetLanguage]);
    const state: Loaded = { scope, cards: loading, courses: loading, lessons: loading };
    const publish = (patch: Partial<Loaded>) => {
      if (!current()) return;
      Object.assign(state, patch);
      setLoaded({ ...state });
    };
    publish({});

    // Guests without an account session have no server review history; the
    // local guest store does not keep dated reviews, so it stays unavailable.
    if (localOnly || !token) publish({ cards: unavailable });
    else if (isOffline) publish({ cards: cached<VocabularyCard[]>(cardsKey, localOnly, isArray<VocabularyCard>) });
    else void apiClient.get(`/flashcards/all?targetLanguage=${targetLanguageCode(targetLanguage)}`, getSessionRequestConfig())
      .then(response => publish({ cards: isArray<VocabularyCard>(response.data)
        ? { status: "ready", data: response.data, origin: "server" } : unavailable }))
      .catch(() => publish({ cards: cached<VocabularyCard[]>(cardsKey, localOnly, isArray<VocabularyCard>) }));

    if (!token) publish({ courses: unavailable });
    else if (isOffline) publish({ courses: cached<Course[]>(coursesKey, false, isArray<Course>) });
    else void learningCatalog(lessonLanguageCode(targetLanguage))
      .then(courses => publish({ courses: isArray<Course>(courses)
        ? { status: "ready", data: courses, origin: "server" } : unavailable }))
      .catch(() => publish({ courses: cached<Course[]>(coursesKey, false, isArray<Course>) }));

    void loadLessonCatalog(targetLanguage)
      .then(catalog => publish({ lessons: { status: "ready", data: catalog, origin: catalog.offline ? "cache" : "server" } }))
      .catch(() => publish({ lessons: unavailable }));
    return () => { active = false; };
  }, [captureContext, scope, owner, localOnly, token, isOffline, targetLanguage, userId]);

  const current = loaded?.scope === scope ? loaded : undefined;
  return {
    owner,
    cards: current?.cards ?? loading,
    courses: current?.courses ?? loading,
    lessons: current?.lessons ?? loading,
  };
}
