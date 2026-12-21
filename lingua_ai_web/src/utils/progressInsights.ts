// Presentation-only progress metrics. Everything here is derived from records
// the server or the existing local stores already hold; nothing is written
// back, no XP is awarded and missing records stay "unknown" instead of zero.
// lingua_ai/lib/services/progress_insights.dart mirrors these definitions.

export type DayKey = string; // YYYY-MM-DD in the learner's local calendar
export type ActivityMetric = "lessons" | "reviews";
export type ActivityRange = "7d" | "30d" | "90d" | "12m";
export const ACTIVITY_RANGES: readonly ActivityRange[] = ["7d", "30d", "90d", "12m"];

export interface ReviewSource {
  readonly _id?: string;
  readonly history?: readonly { readonly date?: unknown }[] | null;
}

/** null means the records needed for this metric are not available. */
export interface ActivityIndex {
  readonly lessons: ReadonlyMap<DayKey, number> | null;
  readonly reviews: ReadonlyMap<DayKey, number> | null;
}

export interface Bucket {
  readonly key: string;
  readonly start: Date;
  readonly value: number;
  readonly future: boolean;
  readonly today: boolean;
}

const pad = (value: number) => String(value).padStart(2, "0");

export function dayKey(date: Date): DayKey {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Local midnight `offset` calendar days from `date`; DST-safe because it never adds milliseconds. */
export function shiftDay(date: Date, offset: number) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + offset);
}

function parseInstant(value: unknown, now: Date): Date | null {
  if (typeof value !== "string" && !(value instanceof Date)) return null;
  const time = value instanceof Date ? value.getTime() : Date.parse(value);
  // Future timestamps (clock skew, corrupt cache) are not activity yet.
  if (!Number.isFinite(time) || time > now.getTime()) return null;
  return new Date(time);
}

function add(map: Map<DayKey, number>, key: DayKey) {
  map.set(key, (map.get(key) ?? 0) + 1);
}

/**
 * One completion per lesson ID (the server keeps one completion row per
 * lesson), so repeated attempts and replayed offline syncs cannot inflate it.
 * Reviews are counted once per card/timestamp pair for the same reason.
 */
export function buildActivityIndex(
  lessonCompletionDates: Readonly<Record<string, string>> | undefined,
  cards: readonly ReviewSource[] | null | undefined,
  now = new Date(),
): ActivityIndex {
  let lessons: Map<DayKey, number> | null = null;
  if (lessonCompletionDates) {
    lessons = new Map();
    for (const value of Object.values(lessonCompletionDates)) {
      const date = parseInstant(value, now);
      if (date) add(lessons, dayKey(date));
    }
  }
  let reviews: Map<DayKey, number> | null = null;
  if (cards) {
    reviews = new Map();
    const seen = new Set<string>();
    cards.forEach((card, index) => {
      for (const entry of card.history ?? []) {
        const date = parseInstant(entry?.date, now);
        if (!date) continue;
        const identity = `${card._id ?? `#${index}`}|${date.getTime()}`;
        if (seen.has(identity)) continue;
        seen.add(identity);
        add(reviews!, dayKey(date));
      }
    });
  }
  return { lessons, reviews };
}

export function totalFor(index: ActivityIndex, metric: ActivityMetric) {
  const map = index[metric];
  if (!map) return null;
  let total = 0;
  for (const value of map.values()) total += value;
  return total;
}

export function activitySeries(map: ReadonlyMap<DayKey, number>, range: ActivityRange, now = new Date()): Bucket[] {
  const today = dayKey(now);
  if (range === "12m") {
    const months: Bucket[] = [];
    for (let offset = 11; offset >= 0; offset--) {
      const start = new Date(now.getFullYear(), now.getMonth() - offset, 1);
      const prefix = `${start.getFullYear()}-${pad(start.getMonth() + 1)}-`;
      let value = 0;
      for (const [key, count] of map) if (key.startsWith(prefix)) value += count;
      months.push({ key: prefix.slice(0, 7), start, value, future: false, today: offset === 0 });
    }
    return months;
  }
  const length = range === "7d" ? 7 : range === "30d" ? 30 : 90;
  return Array.from({ length }, (_, index) => {
    const start = shiftDay(now, index - length + 1);
    const key = dayKey(start);
    return { key, start, value: map.get(key) ?? 0, future: false, today: key === today };
  });
}

/** Integer ticks from zero; the value axis never starts above zero. */
export function niceScale(max: number) {
  if (max <= 4) return { top: 4, step: 1 };
  const rough = max / 4;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map(n => n * magnitude).find(n => n >= rough) ?? 10 * magnitude;
  return { top: Math.ceil(max / step) * step, step };
}

/** Distinct local days with at least one confirmed lesson completion. */
export function learningDays(index: ActivityIndex) {
  return index.lessons ? index.lessons.size : null;
}

/** Last seven local days, oldest first; null when completion dates are unavailable. */
export function weekConsistency(index: ActivityIndex, now = new Date()) {
  if (!index.lessons) return null;
  return Array.from({ length: 7 }, (_, offset) => {
    const date = shiftDay(now, offset - 6);
    return { date, key: dayKey(date), done: (index.lessons!.get(dayKey(date)) ?? 0) > 0 };
  });
}

export interface HeatCell { readonly key: DayKey; readonly date: Date; readonly lessons: number | null;
  readonly reviews: number | null; readonly level: 0 | 1 | 2 | 3 | 4; readonly future: boolean; readonly today: boolean }

export function heatLevel(total: number): 0 | 1 | 2 | 3 | 4 {
  return total <= 0 ? 0 : total === 1 ? 1 : total <= 3 ? 2 : total <= 6 ? 3 : 4;
}

/**
 * Week columns (Monday first) ending with the current week. Future cells are
 * flagged so they render as blank, never as "no activity".
 */
export function heatmapWeeks(index: ActivityIndex, weeks: number, now = new Date()): HeatCell[][] {
  const today = dayKey(now);
  const mondayOffset = (now.getDay() + 6) % 7;
  const firstMonday = shiftDay(now, -mondayOffset - (weeks - 1) * 7);
  return Array.from({ length: weeks }, (_, week) => Array.from({ length: 7 }, (_, weekday) => {
    const date = shiftDay(firstMonday, week * 7 + weekday);
    const key = dayKey(date);
    const lessons = index.lessons ? index.lessons.get(key) ?? 0 : null;
    const reviews = index.reviews ? index.reviews.get(key) ?? 0 : null;
    const future = key > today;
    return { key, date, lessons, reviews, future, today: key === today,
      level: future ? 0 : heatLevel((lessons ?? 0) + (reviews ?? 0)) };
  }));
}

export interface PersonalRecords { readonly bestLessonDay: { key: DayKey; count: number } | null;
  readonly bestReviewDay: { key: DayKey; count: number } | null }

export function personalRecords(index: ActivityIndex): PersonalRecords {
  const best = (map: ReadonlyMap<DayKey, number> | null) => {
    let result: { key: DayKey; count: number } | null = null;
    for (const [key, count] of map ?? []) {
      if (!result || count > result.count || (count === result.count && key > result.key)) result = { key, count };
    }
    return result;
  };
  return { bestLessonDay: best(index.lessons), bestReviewDay: best(index.reviews) };
}

// ----- Learning milestones ---------------------------------------------------
// Derived, presentation-only. They are not server achievements: no unlock
// record, no timestamp, no reward. A milestone whose input is unknown is shown
// as "unknown", never as locked progress at zero.

export type MilestoneMetric = "lessons" | "savedWords" | "wordReviews" | "learningDays" | "unitsPassed" | "coursesPassed" | "xp";
export interface MilestoneDefinition { readonly id: string; readonly metric: MilestoneMetric; readonly target: number;
  readonly art: string; readonly action: string }

export const MILESTONES: readonly MilestoneDefinition[] = [
  { id: "first_steps", metric: "lessons", target: 1, art: "first_steps", action: "/lessons" },
  { id: "bookworm", metric: "lessons", target: 10, art: "bookworm", action: "/lessons" },
  { id: "knowledge_builder", metric: "lessons", target: 25, art: "knowledge_builder", action: "/lessons" },
  { id: "consistent_learner", metric: "learningDays", target: 7, art: "consistent_learner", action: "/lessons" },
  { id: "word_collector", metric: "savedWords", target: 10, art: "word_collector", action: "/flashcards" },
  { id: "memory_keeper", metric: "wordReviews", target: 50, art: "memory_keeper", action: "/flashcards" },
  { id: "goal_achiever", metric: "xp", target: 200, art: "goal_achiever", action: "/lessons" },
  { id: "course_explorer", metric: "unitsPassed", target: 1, art: "course_explorer", action: "/lessons" },
  { id: "dedicated_learner", metric: "coursesPassed", target: 1, art: "dedicated_learner", action: "/lessons" },
];

export type MilestoneInputs = Readonly<Partial<Record<MilestoneMetric, number | null>>>;
export type MilestoneState = "earned" | "locked" | "unknown";
export interface MilestoneStatus extends MilestoneDefinition { readonly state: MilestoneState;
  readonly current: number | null }

export function evaluateMilestones(inputs: MilestoneInputs): MilestoneStatus[] {
  return MILESTONES.map(definition => {
    const raw = inputs[definition.metric];
    const current = typeof raw === "number" && Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : null;
    const state: MilestoneState = current === null ? "unknown" : current >= definition.target ? "earned" : "locked";
    return { ...definition, current, state };
  });
}

/**
 * Milestones newly earned since the learner last saw this scope. The first
 * observation of a scope only records a baseline so opening the page never
 * replays a celebration; inputs must be complete (no unknown) to compare.
 */
export function newlyEarned(statuses: readonly MilestoneStatus[], seen: readonly string[] | null) {
  if (statuses.some(status => status.state === "unknown")) return { celebrate: [] as string[], baseline: null };
  const earned = statuses.filter(status => status.state === "earned").map(status => status.id);
  if (seen === null) return { celebrate: [] as string[], baseline: earned };
  const known = new Set(seen);
  return { celebrate: earned.filter(id => !known.has(id)), baseline: [...new Set([...seen, ...earned])] };
}
