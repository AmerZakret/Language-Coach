import type { Lesson } from '../types/lesson';

export function lessonLevel(lesson: Lesson): string {
  return lesson.level || lesson.difficulty || "Beginner";
}

export const lessonLevels: readonly string[] = [
  "Beginner", "Elementary", "Pre-Intermediate", "Intermediate", "Upper-Intermediate", "Advanced",
];

export function isLessonLocked(lesson: Lesson, allLessons: Lesson[], completedLessonIds: string[]): boolean {
  if (completedLessonIds.includes(lesson.id)) return false;
  const levels = lessonLevels;
  const index = levels.indexOf(lessonLevel(lesson));
  if (index <= 0) return false;
  const completed = new Set(completedLessonIds);
  return levels.slice(0, index).some(level => {
    const required = allLessons.filter(candidate =>
      candidate.targetLanguage === lesson.targetLanguage && lessonLevel(candidate) === level);
    return !required.length || required.some(candidate => !completed.has(candidate.id));
  });
}
