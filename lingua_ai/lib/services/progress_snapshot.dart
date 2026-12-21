import '../models/flashcard.dart';
import 'learning_api.dart';
import 'progress_insights.dart';
import 'progress_service.dart';

class ProgressSnapshot {
  ProgressSnapshot({
    required this.index,
    required this.statuses,
    required this.available,
    required this.totalXp,
    required this.streak,
    required this.lessonsCompleted,
    required this.savedWords,
    required this.reviewedWords,
    required this.courses,
    required this.coursesKnown,
  });

  factory ProgressSnapshot.from({
    required ProgressService progress,
    required List<Flashcard> cards,
    required List<LearningJson>? courses,
    required bool coursesLoaded,
  }) {
    final index = buildActivityIndex(progress.completionDates, [
      for (final card in cards)
        ReviewRecord(card.id, [for (final h in card.history) h.date]),
    ]);
    final available = progress.hasAcknowledgedProgress;
    final enrolled = courses
        ?.where((course) => course['enrolled'] == true)
        .toList();
    final known = coursesLoaded && courses != null;
    int unitsPassed() => enrolled!.fold(
      0,
      (sum, course) =>
          sum +
          ((course['units'] as List?) ?? const [])
              .where((unit) => (unit as Map)['passedVia'] != null)
              .length,
    );
    final statuses = evaluateMilestones({
      MilestoneMetric.lessons: available
          ? progress.completedLessonsCount
          : null,
      MilestoneMetric.xp: available ? progress.totalXp : null,
      MilestoneMetric.learningDays: learningDays(index),
      MilestoneMetric.savedWords: cards.length,
      MilestoneMetric.wordReviews: totalFor(index, ActivityMetric.reviews),
      MilestoneMetric.unitsPassed: known ? unitsPassed() : null,
      MilestoneMetric.coursesPassed: known
          ? enrolled!.where((course) => course['passed'] == true).length
          : null,
    });
    return ProgressSnapshot(
      index: index,
      statuses: statuses,
      available: available,
      totalXp: progress.totalXp,
      streak: progress.streak,
      lessonsCompleted: progress.completedLessonsCount,
      savedWords: cards.length,
      reviewedWords: cards.where((card) => card.reviewCount > 0).length,
      courses: courses ?? const [],
      coursesKnown: known,
    );
  }

  final ActivityIndex index;
  final List<MilestoneStatus> statuses;
  final bool available;
  final int totalXp, streak, lessonsCompleted, savedWords, reviewedWords;
  final List<LearningJson> courses;
  final bool coursesKnown;

  bool get newLearner => lessonsCompleted == 0 && savedWords == 0;
}
