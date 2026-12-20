import type { Lesson } from "../types/lesson";
import { checkpointTime } from "./lessonCheckpoint";
import { isLessonLocked } from "./lessonLock";

export function nextLearningLesson(lessons: Lesson[], completed: string[], owner: string) {
  let first: Lesson | undefined;
  let resume: Lesson | undefined;
  let latest = 0;
  for (const lesson of lessons) {
    if (completed.includes(lesson.id) || isLessonLocked(lesson, lessons, completed)) continue;
    first ??= lesson;
    const time = checkpointTime(owner, lesson);
    if (time > latest) {
      latest = time;
      resume = lesson;
    }
  }
  return { next: resume ?? first, resume };
}

export function lessonArt(lesson: Lesson | undefined) {
  const title = lesson?.title.toLocaleLowerCase() ?? "";
  if (/coffee|caf[eé]|restaurant|menu|kaffee|kahve|قهوة/.test(title)) return "coffee";
  if (/direction|travel|transport|ticket|station|voyage|viaje|reise|اتجاه|سفر/.test(title)) return "map";
  if (/greet|introduc|conversation|salut|salud|begrüß|تحي/.test(title)) return "greetings";
  if (lesson && /speaking|pronunciation/i.test(lesson.category)) return "microphone";
  return "flashcards";
}

export function artUrl(art: string) {
  return `/assets/lugani/art/${art}.webp`;
}

export function todayCompletionCount(dates: Record<string, string> | undefined) {
  if (!dates) return undefined;
  const today = new Date().toDateString();
  return Object.values(dates).filter(date => new Date(date).toDateString() === today).length;
}
