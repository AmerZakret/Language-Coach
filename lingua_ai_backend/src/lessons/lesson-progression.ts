export const LESSON_LEVELS = [
  'Beginner',
  'Elementary',
  'Pre-Intermediate',
  'Intermediate',
  'Upper-Intermediate',
  'Advanced',
] as const;

export function prerequisiteLevels(level: string) {
  const index = LESSON_LEVELS.findIndex((candidate) => candidate === level);
  return index < 1 ? [] : LESSON_LEVELS.slice(0, index);
}

export function lessonLevelOrder(level: string) {
  const index = LESSON_LEVELS.findIndex((candidate) => candidate === level);
  return index === -1 ? LESSON_LEVELS.length : index;
}
