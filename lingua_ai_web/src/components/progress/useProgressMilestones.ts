import { useMemo } from "react";
import type { useProgress } from "../../context/ProgressContext";
import { buildActivityIndex, evaluateMilestones, learningDays, totalFor } from "../../utils/progressInsights";
import type { useProgressData } from "./useProgressData";

export function useProgressMilestones(
  progress: ReturnType<typeof useProgress>["progress"],
  cards: ReturnType<typeof useProgressData>["cards"],
  courses: ReturnType<typeof useProgressData>["courses"],
) {
  const cardList = cards.status === "ready" ? cards.data : null;
  const index = useMemo(() => buildActivityIndex(progress.lessonCompletionDates, cardList),
    [progress.lessonCompletionDates, cardList]);
  const enrolled = courses.status === "ready" ? courses.data.filter(course => course.enrolled) : null;
  const lessons = progress.available ? progress.completedLessonIds.length : null;
  const xp = progress.available ? progress.totalXp : null;
  const days = learningDays(index);
  const words = cardList?.length ?? null;
  const reviews = totalFor(index, "reviews");
  const unitsPassed = enrolled?.reduce((sum, course) => sum + course.units.filter(unit => unit.passedVia).length, 0) ?? null;
  const coursesPassed = enrolled?.filter(course => course.passed).length ?? null;
  // Progress uses stable results to detect new milestones.
  const statuses = useMemo(() => evaluateMilestones({ lessons, xp, learningDays: days, savedWords: words,
    wordReviews: reviews, unitsPassed, coursesPassed }), [lessons, xp, days, words, reviews, unitsPassed, coursesPassed]);
  return { index, statuses };
}
