import { TARGET_LANGUAGE_NAMES, tryTargetLanguageCode } from "../../utils/targetLanguage";
import type { TargetLanguage, TargetLanguageCode } from "../../types/language";
import type { Lesson } from "../../types/lesson";
import { isLessonLocked } from "../../utils/lessonLock";

/*
 * Pre-session entry state. Holds only non-sensitive choices that already have a
 * device preference (learning language) plus onboarding position. Credentials,
 * names and emails are never written here.
 */
const DRAFT_KEY = "lugani_onboarding_v1";
const DESTINATION_KEY = "lugani_entry_destination_v1";
const NEW_ACCOUNT_LANGUAGE_KEY = "lugani_new_account_language_v1";
const INVITATION_KEY = "lugani_account_invitation_dismissed_v1";
const TARGET_LANGUAGE_KEY = "linguaai_target_language";

export const ONBOARDING_STEPS = ["language", "feedback", "ready"] as const;
export type OnboardingStep = typeof ONBOARDING_STEPS[number];
export type EntryPath = "setup" | "guest";
export interface OnboardingDraft { step: OnboardingStep; path: EntryPath; language?: TargetLanguageCode }

export const STEPS_BY_PATH: Record<EntryPath, OnboardingStep[]> = {
  setup: ["language", "feedback", "ready"],
  guest: ["language"],
};
export const SCENE_INTERVAL_MS = 6000;

/** First lesson the existing lock rules allow for a new learner; eligibility is re-checked on entry. */
export function firstAvailableLesson(lessons: Lesson[]): Lesson | undefined {
  return lessons.find(lesson => !isLessonLocked(lesson, lessons, []));
}

export const LEARNING_LANGUAGES = Object.keys(TARGET_LANGUAGE_NAMES) as TargetLanguageCode[];

function safeStorage(kind: "local" | "session"): Storage | undefined {
  try { return kind === "local" ? window.localStorage : window.sessionStorage; } catch { return undefined; }
}

export function readOnboardingDraft(): OnboardingDraft | undefined {
  try {
    const value = JSON.parse(safeStorage("local")?.getItem(DRAFT_KEY) ?? "null") as Partial<OnboardingDraft> | null;
    if (!value || !ONBOARDING_STEPS.includes(value.step as OnboardingStep)) return undefined;
    const path: EntryPath = value.path === "guest" ? "guest" : "setup";
    const language = tryTargetLanguageCode(value.language);
    return { step: value.step as OnboardingStep, path, ...(language ? { language } : {}) };
  } catch { return undefined; }
}

export function writeOnboardingDraft(draft: OnboardingDraft) {
  try {
    safeStorage("local")?.setItem(DRAFT_KEY, JSON.stringify({ step: draft.step, path: draft.path, language: draft.language }));
  } catch { /* Onboarding remains usable without persistence. */ }
}

export function clearOnboardingDraft() {
  try { safeStorage("local")?.removeItem(DRAFT_KEY); } catch { /* Nothing to clear. */ }
}

/** The device's current learning-language choice, if one was made. */
export function storedLearningLanguage(): TargetLanguageCode | undefined {
  try { return tryTargetLanguageCode(safeStorage("local")?.getItem(TARGET_LANGUAGE_KEY)); } catch { return undefined; }
}

export function learningLanguageName(code: TargetLanguageCode): TargetLanguage {
  return TARGET_LANGUAGE_NAMES[code];
}

/*
 * Trusted internal destinations only. Anything else (absolute URLs, protocol
 * relative paths, backslashes, encoded traversal, entry screens) collapses to "/".
 */
const ALLOWED = /^\/(?:lessons(?:\/[A-Za-z0-9_-]{1,96}(?:\/[A-Za-z0-9_-]{1,96}){0,4})?|practice|writing|ai-coach|flashcards|pronunciation-practice|community|progress|profile|settings)?$/;
export function safeDestination(value: unknown): string {
  if (typeof value !== "string" || value.length > 300) return "/";
  const [path, ...rest] = value.split("?");
  if (rest.length > 1 || !ALLOWED.test(path)) return "/";
  const query = rest[0];
  if (query === undefined || query === "") return path;
  return /^[A-Za-z0-9_=&.-]{1,120}$/.test(query) ? `${path}?${query}` : path;
}

export function setPendingDestination(path: string) {
  try { safeStorage("session")?.setItem(DESTINATION_KEY, safeDestination(path)); } catch { /* Home is the fallback. */ }
}

export function peekPendingDestination(): string {
  try { return safeDestination(safeStorage("session")?.getItem(DESTINATION_KEY) ?? "/"); } catch { return "/"; }
}

export function clearPendingDestination() {
  try { safeStorage("session")?.removeItem(DESTINATION_KEY); } catch { /* Nothing to clear. */ }
}

/*
 * A newly registered account starts with the backend default learning language.
 * When the learner chose a language before registering, mark that specific new
 * account so its profile adopts the device choice once, through the existing
 * authenticated profile endpoint. Existing accounts that sign in are never marked.
 */
export function markNewAccountLanguage(userId: string) {
  const language = storedLearningLanguage();
  if (!language || !/^[a-f\d]{24}$/i.test(userId)) return;
  try { safeStorage("local")?.setItem(NEW_ACCOUNT_LANGUAGE_KEY, JSON.stringify({ userId, language })); } catch { /* Optional. */ }
}

export function hasNewAccountLanguage(userId: string): boolean {
  try {
    const value = JSON.parse(safeStorage("local")?.getItem(NEW_ACCOUNT_LANGUAGE_KEY) ?? "null") as { userId?: string } | null;
    return !!value && value.userId === userId;
  } catch { return false; }
}

export function takeNewAccountLanguage(userId: string): TargetLanguageCode | undefined {
  const storage = safeStorage("local");
  try {
    const value = JSON.parse(storage?.getItem(NEW_ACCOUNT_LANGUAGE_KEY) ?? "null") as { userId?: string; language?: string } | null;
    if (!value) return undefined;
    if (value.userId !== userId) return undefined;
    storage?.removeItem(NEW_ACCOUNT_LANGUAGE_KEY);
    return tryTargetLanguageCode(value.language);
  } catch {
    try { storage?.removeItem(NEW_ACCOUNT_LANGUAGE_KEY); } catch { /* Ignore. */ }
    return undefined;
  }
}

/*
 * After a confirmed guest sign-out from the invitation, the protected-route
 * redirect opens the screen the learner chose instead of the default sign-in.
 */
const SIGN_OUT_ENTRY_KEY = "lugani_signout_entry_v1";
export function setSignOutEntry(path: "/login" | "/register") {
  try { safeStorage("session")?.setItem(SIGN_OUT_ENTRY_KEY, path); } catch { /* Sign-in is the fallback. */ }
}
export function peekSignOutEntry(): "/login" | "/register" | undefined {
  try {
    const value = safeStorage("session")?.getItem(SIGN_OUT_ENTRY_KEY);
    return value === "/login" || value === "/register" ? value : undefined;
  } catch { return undefined; }
}
export function clearSignOutEntry() {
  try { safeStorage("session")?.removeItem(SIGN_OUT_ENTRY_KEY); } catch { /* Nothing to clear. */ }
}

/* The optional account invitation is shown at most until the learner dismisses it. */
export function invitationDismissed(owner: string): boolean {
  try { return safeStorage("local")?.getItem(INVITATION_KEY) === owner || safeStorage("local")?.getItem(INVITATION_KEY) === "*"; } catch { return true; }
}

export function dismissInvitation(owner: string) {
  try { safeStorage("local")?.setItem(INVITATION_KEY, owner); } catch { /* Session-only dismissal. */ }
}
