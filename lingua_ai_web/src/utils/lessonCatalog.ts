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
export class LessonLanguageMismatchError extends Error {}

export async function loadLessonCatalog(language: TargetLanguage): Promise<LessonCatalog> {
  const cacheKey = `linguaai_lessons_${language}`;
  const code = lessonLanguageCode(language);
  const context = dataTimeline.context();
  try {
    const lessons = (await getLessons(language)).filter(lesson => lesson.targetLanguage === code);
    if (dataTimeline.isContext(context)) {
      try { writeTimelineCache(cacheKey, JSON.stringify(lessons)); } catch { /* Reads remain available. */ }
    }
    return { lessons, offline: false };
  } catch {
    try {
      const cached = readTimelineCache(cacheKey);
      if (cached) {
        const lessons = JSON.parse(cached);
        if (Array.isArray(lessons)) return { lessons: lessons.filter(lesson => lesson?.targetLanguage === code), offline: true };
      }
    } catch { /* Use the bundled catalog if storage cannot be read. */ }
    return { lessons: fallbackLessons.filter(l => l.targetLanguage === code), offline: true };
  }
}

export async function loadLessonDetail(id: string, language: TargetLanguage): Promise<Lesson> {
  const key = `linguaai_lessons_detail_${id}`;
  const code = lessonLanguageCode(language);
  const context = dataTimeline.context();
  try {
    const lesson = await getLessonById(id);
    if (lesson.targetLanguage !== code) throw new LessonLanguageMismatchError();
    if (dataTimeline.isContext(context) && lesson.questions?.length) {
      try { writeTimelineCache(key, JSON.stringify(lesson)); } catch { /* Keep the online result. */ }
    }
    return lesson;
  } catch (error) {
    if (error instanceof LessonLanguageMismatchError) throw error;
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
        if (lesson.id === id && lesson.questions?.length) {
          if (lesson.targetLanguage !== code) throw new LessonLanguageMismatchError();
          return lesson;
        }
      }
    } catch (cacheError) {
      if (cacheError instanceof LessonLanguageMismatchError) throw cacheError;
      // The page can try the bundled lesson.
    }
    throw error;
  }
}
