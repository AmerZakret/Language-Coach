import apiClient from "./apiClient";
import { dataTimeline } from "../utils/dataTimeline";
import { getSessionRequestConfig, isSessionCurrent } from "../utils/queueSession";

export type Localized = { en: string; tr?: string; ar?: string };
export type ActivityKind = "lesson" | "checkpoint" | "skip";
export type ActivityProgress = { answered: number; total: number };
export type CourseLesson = {
  id: string; title: Localized; description: Localized; required: boolean; available: boolean;
  passed: boolean; inProgress: boolean; missingLessons: string[]; bestBasisPoints: number | null;
  progress?: ActivityProgress | null;
};
type Assessment = { available: boolean; threshold: number; progress?: ActivityProgress | null };
export type CourseUnit = {
  id: string; title: Localized; description: Localized; illustration: string; available: boolean;
  passedVia: "checkpoint" | "skip" | null; missingUnits: string[]; missingRequired: string[];
  completedCount: number; lessons: CourseLesson[]; checkpoint: Assessment; skip: Assessment | null;
};
export type Course = {
  id: string; title: Localized; enrolled: boolean; canEnroll: boolean; passed: boolean; units: CourseUnit[];
  next: { unitId: string; lessonId: string; inProgress: boolean } | null;
};
export type Exercise = { id: string; revision: 1; kind: "single_choice"; prompt: string; choices: string[]; label?: string };
export type Verdict = { exercise: Exercise; selected: number; correctChoice: number; explanation?: string };
export type Result = { basisPoints: number; threshold: number; passed: boolean; correct: number; xpEarned: number };
export type Attempt = {
  id: string; kind: ActivityKind; total: number; answered: number; current: Exercise | null;
  feedback: (Verdict & { correct: boolean }) | null; result: Result | null; review: Verdict[]; objectives: string[];
};
export type HistoryEntry = { id: string; unitId: string; activityId: string; kind: ActivityKind; result: Result; finishedAt: string };
const base = "/progress/learning";
const coursePath = (id: string) => base + "/courses/" + encodeURIComponent(id);

async function send<T>(url: string, body: object) {
  const config = getSessionRequestConfig();
  const operation = dataTimeline.capture();
  // Signed-in work follows the current backend timeline. The server's
  // attempt and exercise IDs reconcile a replay after a lost response.
  await dataTimeline.ensureDiscovered();
  if (!isSessionCurrent(config.sessionSnapshot)) throw new Error("Learning session changed");
  return (await apiClient.post<T>(url, body, { ...config, ...operation })).data;
}

export async function learningCatalog(language: string) {
  return (await apiClient.get<Course[]>(base + "/courses", { params: { targetLanguage: language } })).data;
}
export const enrollCourse = (id: string) => send<{ enrolled: boolean }>(coursePath(id) + "/enroll", {});
export const startAttempt = (course: string, unitId: string, kind: ActivityKind, lessonId?: string, retryOf?: string) =>
  send<Attempt>(coursePath(course) + "/attempts", { unitId, kind, lessonId, retryOf });
export const checkExercise = (id: string, exercise: Exercise, choice: number) =>
  send<Attempt>(base + "/attempts/" + encodeURIComponent(id) + "/answer", {
    exerciseId: exercise.id, revision: exercise.revision, kind: exercise.kind, choice,
  });
export const finishAttempt = (id: string) => send<Attempt>(base + "/attempts/" + encodeURIComponent(id) + "/finish", {});
export const attemptHistory = async (course: string, before?: string) =>
  (await apiClient.get<HistoryEntry[]>(coursePath(course) + "/history", { params: { before } })).data;

export const activityUrl = (course: string, unit: string, kind: ActivityKind, lesson?: string) =>
  "/lessons/learning/" + [course, unit, kind, ...(lesson ? [lesson] : [])].map(encodeURIComponent).join("/");
export function formatScore(basisPoints: number) {
  return (basisPoints / 100).toFixed(basisPoints % 100 ? 2 : 0) + "%";
}
