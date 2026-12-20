import { dataTimeline } from "./dataTimeline";
import { getOwnerProgressEpoch } from "./progressStorage";
import type { Lesson } from "../types/lesson";

export interface LessonCheckpoint {
  index: number;
  selected: number | null;
  submitted: boolean;
  score: number;
}

interface SavedCheckpoint extends LessonCheckpoint {
  questionSet: string;
  updatedAt: number;
}

function checkpointKey(owner: string, lesson: Lesson) {
  const timeline = dataTimeline.snapshot().lastConfirmed ?? "unverified";
  const epoch = getOwnerProgressEpoch(owner) ?? "local";
  return `lesson_checkpoint_v1:${JSON.stringify([owner, timeline, epoch, lesson.targetLanguage, lesson.id])}`;
}

function fingerprint(lesson: Lesson) {
  return JSON.stringify(lesson.questions?.map(({ id, question, options, correctAnswer }) =>
    [id, question, options, correctAnswer]));
}

function read(owner: string, lesson: Lesson): SavedCheckpoint | null {
  try {
    const value = JSON.parse(localStorage.getItem(checkpointKey(owner, lesson)) ?? "null");
    return Number.isFinite(value?.updatedAt) ? value : null;
  } catch {
    return null;
  }
}

export function checkpointTime(owner: string, lesson: Lesson) {
  return read(owner, lesson)?.updatedAt ?? 0;
}

export function checkpointProgress(owner: string, lesson: Lesson): number {
  const saved = read(owner, lesson);
  const total = lesson.questionCount ?? lesson.questions?.length ?? 0;
  if (!saved || !Number.isInteger(saved.index) || saved.index < 0 || total < 1) return 0;
  return Math.round(Math.min(total, saved.index + Number(saved.submitted === true)) / total * 100);
}

export function restoreCheckpoint(owner: string, lesson: Lesson): LessonCheckpoint | null {
  const saved = read(owner, lesson);
  if (!saved || !Number.isInteger(saved.index) || saved.index < 0 || saved.questionSet !== fingerprint(lesson)) return null;
  const question = lesson.questions?.[saved.index];
  if (!question || (saved.selected !== null && (!Number.isInteger(saved.selected) || saved.selected < 0 ||
      saved.selected >= question.options.length)) || typeof saved.submitted !== "boolean" ||
      (saved.submitted && saved.selected === null) || !Number.isInteger(saved.score) ||
      saved.score < 0 || saved.score > saved.index + Number(saved.submitted)) return null;
  return saved;
}

export function saveCheckpoint(owner: string, lesson: Lesson, checkpoint: LessonCheckpoint | null) {
  try {
    const key = checkpointKey(owner, lesson);
    if (checkpoint) {
      localStorage.setItem(key, JSON.stringify({
        ...checkpoint, questionSet: fingerprint(lesson), updatedAt: Date.now(),
      }));
    } else {
      localStorage.removeItem(key);
    }
    return true;
  } catch {
    // The current exercise still works when device storage is unavailable.
    return false;
  }
}
