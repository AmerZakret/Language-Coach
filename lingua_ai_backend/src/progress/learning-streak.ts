const DAY_MS = 86_400_000;

/** Count consecutive UTC days with a first lesson completion. Yesterday stays
 * active through today until the learner completes their first lesson. */
export function learningStreak(
  dates: Iterable<Date | undefined>,
  now: Date,
): number {
  const today = Math.floor(now.getTime() / DAY_MS);
  const days = new Set<number>();
  for (const date of dates) {
    const time = date instanceof Date ? date.getTime() : NaN;
    if (Number.isFinite(time) && time <= now.getTime()) {
      days.add(Math.floor(time / DAY_MS));
    }
  }
  let day = days.has(today) ? today : today - 1;
  let streak = 0;
  while (days.has(day)) {
    streak++;
    day--;
  }
  return streak;
}
