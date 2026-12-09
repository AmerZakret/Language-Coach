import { getLessonById, getLessons, LessonNotFoundError } from "../api/lessonsApi";
import { fallbackLessons } from "../data/fallbackLessons";
import type { TargetLanguage } from "../types/language";
import type { Lesson } from "../types/lesson";
import { dataTimeline } from "./dataTimeline";
import { lessonLanguageCode } from "./lessonLanguage";
import { readTimelineCache, writeTimelineCache } from "./timelineCache";

export interface LessonCatalog {
  lessons: Lesson[];
  offline: boolean;
}
export async function loadLessonCatalog(language: TargetLanguage): Promise<LessonCatalog> {
  const cacheKey = `linguaai_lessons_${language}`;
  const context = dataTimeline.context();
  try {
    const lessons = await getLessons(language);
    if (dataTimeline.isContext(context)) {
      try { writeTimelineCache(cacheKey, JSON.stringify(lessons)); } catch { /* Reads remain available. */ }
    }
    return { lessons, offline: false };
  } catch {
    try {
      const cached = readTimelineCache(cacheKey);
      if (cached) {
        const lessons = JSON.parse(cached);
        if (Array.isArray(lessons)) return { lessons, offline: true };
      }
    } catch { /* Use the bundled catalog if storage cannot be read. */ }
    return { lessons: fallbackLessons.filter(l => l.targetLanguage === lessonLanguageCode(language)), offline: true };
  }
}

export async function loadLessonDetail(id: string): Promise<Lesson> {
  const key = `linguaai_lessons_detail_${id}`;
  const context = dataTimeline.context();
  try {
    const lesson = await getLessonById(id);
    if (dataTimeline.isContext(context) && lesson.questions?.length) {
      try { writeTimelineCache(key, JSON.stringify(lesson)); } catch { /* Keep the online result. */ }
    }
    return lesson;
  } catch (error) {
    if (error instanceof LessonNotFoundError) {
      if (dataTimeline.isContext(context)) {
        try { localStorage.removeItem(key); } catch { /* The 404 remains authoritative. */ }
      }
      throw error;
    }
    try {
      const cached = readTimelineCache(key);
      if (cached) {
        const lesson: Lesson = JSON.parse(cached);
        if (lesson.id === id && lesson.questions?.length) return lesson;
      }
    } catch { /* The page can try the bundled lesson. */ }
    throw error;
  }
}
