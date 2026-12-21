// Presentation-only progress metrics, mirroring
// lingua_ai_web/src/utils/progressInsights.ts. Nothing here writes progress,
// awards XP or creates achievement records; unknown inputs stay null.

enum ActivityMetric { lessons, reviews }

enum ActivityRange { days7, days30, days90, months12 }

class ActivityIndex {
  const ActivityIndex({this.lessons, this.reviews});

  /// null when the records needed for the metric are unavailable.
  final Map<String, int>? lessons;
  final Map<String, int>? reviews;

  Map<String, int>? operator [](ActivityMetric metric) =>
      metric == ActivityMetric.lessons ? lessons : reviews;
}

class ActivityBucket {
  const ActivityBucket(this.key, this.start, this.value, {this.today = false});
  final String key;
  final DateTime start;
  final int value;
  final bool today;
}

class ReviewRecord {
  const ReviewRecord(this.cardId, this.dates);
  final String cardId;
  final List<DateTime?> dates;
}

String _pad(int value) => value.toString().padLeft(2, '0');

/// YYYY-MM-DD in the learner's local calendar.
String dayKey(DateTime date) {
  final local = date.isUtc ? date.toLocal() : date;
  return '${local.year}-${_pad(local.month)}-${_pad(local.day)}';
}

/// Local midnight [offset] calendar days away; DST-safe (no millisecond maths).
DateTime shiftDay(DateTime date, int offset) {
  final local = date.isUtc ? date.toLocal() : date;
  return DateTime(local.year, local.month, local.day + offset);
}

void _add(Map<String, int> map, String key) => map[key] = (map[key] ?? 0) + 1;

/// One completion per lesson ID and one review per card/timestamp pair, so
/// retries and replayed offline syncs cannot inflate activity.
ActivityIndex buildActivityIndex(
  Map<String, DateTime>? lessonCompletionDates,
  List<ReviewRecord>? cards, {
  DateTime? now,
}) {
  final clock = now ?? DateTime.now();
  Map<String, int>? lessons;
  if (lessonCompletionDates != null) {
    lessons = {};
    for (final date in lessonCompletionDates.values) {
      if (!date.isAfter(clock)) _add(lessons, dayKey(date));
    }
  }
  Map<String, int>? reviews;
  if (cards != null) {
    reviews = {};
    final seen = <String>{};
    for (final (index, card) in cards.indexed) {
      for (final date in card.dates) {
        if (date == null || date.isAfter(clock)) continue;
        final id = card.cardId.isEmpty ? '#$index' : card.cardId;
        if (!seen.add('$id|${date.millisecondsSinceEpoch}')) continue;
        _add(reviews, dayKey(date));
      }
    }
  }
  return ActivityIndex(lessons: lessons, reviews: reviews);
}

int? totalFor(ActivityIndex index, ActivityMetric metric) =>
    index[metric]?.values.fold<int>(0, (sum, value) => sum + value);

List<ActivityBucket> activitySeries(
  Map<String, int> map,
  ActivityRange range, {
  DateTime? now,
}) {
  final clock = now ?? DateTime.now();
  final today = dayKey(clock);
  if (range == ActivityRange.months12) {
    return [
      for (var offset = 11; offset >= 0; offset--)
        () {
          final start = DateTime(clock.year, clock.month - offset, 1);
          final prefix = '${start.year}-${_pad(start.month)}-';
          var value = 0;
          map.forEach((key, count) {
            if (key.startsWith(prefix)) value += count;
          });
          return ActivityBucket(
            prefix.substring(0, 7),
            start,
            value,
            today: offset == 0,
          );
        }(),
    ];
  }
  final length = switch (range) {
    ActivityRange.days7 => 7,
    ActivityRange.days30 => 30,
    _ => 90,
  };
  return [
    for (var index = 0; index < length; index++)
      () {
        final start = shiftDay(clock, index - length + 1);
        final key = dayKey(start);
        return ActivityBucket(key, start, map[key] ?? 0, today: key == today);
      }(),
  ];
}

/// Integer ticks from zero; the value axis never starts above zero.
({int top, int step}) niceScale(int max) {
  if (max <= 4) return (top: 4, step: 1);
  final rough = max / 4;
  var magnitude = 1;
  while (magnitude * 10 <= rough) {
    magnitude *= 10;
  }
  final step = [1, 2, 5, 10]
      .map((n) => n * magnitude)
      .firstWhere((n) => n >= rough, orElse: () => 10 * magnitude);
  return (top: (max / step).ceil() * step, step: step);
}

/// Distinct local days with at least one confirmed lesson completion.
int? learningDays(ActivityIndex index) => index.lessons?.length;

typedef ConsistencyDay = ({DateTime date, String key, bool done});

/// Last seven local days, oldest first; null without completion dates.
List<ConsistencyDay>? weekConsistency(ActivityIndex index, {DateTime? now}) {
  final lessons = index.lessons;
  if (lessons == null) return null;
  final clock = now ?? DateTime.now();
  return [
    for (var offset = 0; offset < 7; offset++)
      () {
        final date = shiftDay(clock, offset - 6);
        final key = dayKey(date);
        return (date: date, key: key, done: (lessons[key] ?? 0) > 0);
      }(),
  ];
}

int heatLevel(int total) => total <= 0
    ? 0
    : total == 1
    ? 1
    : total <= 3
    ? 2
    : total <= 6
    ? 3
    : 4;

class HeatCell {
  const HeatCell({
    required this.key,
    required this.date,
    required this.lessons,
    required this.reviews,
    required this.level,
    required this.future,
    required this.today,
  });
  final String key;
  final DateTime date;
  final int? lessons;
  final int? reviews;
  final int level;
  final bool future;
  final bool today;
}

/// Monday-first week columns ending with the current week.
List<List<HeatCell>> heatmapWeeks(
  ActivityIndex index,
  int weeks, {
  DateTime? now,
}) {
  final clock = now ?? DateTime.now();
  final today = dayKey(clock);
  final mondayOffset = (clock.weekday + 6) % 7;
  final firstMonday = shiftDay(clock, -mondayOffset - (weeks - 1) * 7);
  return [
    for (var week = 0; week < weeks; week++)
      [
        for (var weekday = 0; weekday < 7; weekday++)
          () {
            final date = shiftDay(firstMonday, week * 7 + weekday);
            final key = dayKey(date);
            final lessons = index.lessons == null
                ? null
                : index.lessons![key] ?? 0;
            final reviews = index.reviews == null
                ? null
                : index.reviews![key] ?? 0;
            final future = key.compareTo(today) > 0;
            return HeatCell(
              key: key,
              date: date,
              lessons: lessons,
              reviews: reviews,
              future: future,
              today: key == today,
              level: future ? 0 : heatLevel((lessons ?? 0) + (reviews ?? 0)),
            );
          }(),
      ],
  ];
}

typedef DayRecord = ({String key, int count});

DayRecord? bestDay(Map<String, int>? map) {
  DayRecord? result;
  map?.forEach((key, count) {
    if (result == null ||
        count > result!.count ||
        (count == result!.count && key.compareTo(result!.key) > 0)) {
      result = (key: key, count: count);
    }
  });
  return result;
}

// ----- Learning milestones ---------------------------------------------------

enum MilestoneMetric {
  lessons,
  savedWords,
  wordReviews,
  learningDays,
  unitsPassed,
  coursesPassed,
  xp,
}

class MilestoneDefinition {
  const MilestoneDefinition(
    this.id,
    this.metric,
    this.target,
    this.art,
    this.action,
  );
  final String id;
  final MilestoneMetric metric;
  final int target;
  final String art;
  final String action;
}

// dart format off
const milestones = <MilestoneDefinition>[
  MilestoneDefinition('first_steps', MilestoneMetric.lessons, 1, 'first_steps', '/lessons'),
  MilestoneDefinition('bookworm', MilestoneMetric.lessons, 10, 'bookworm', '/lessons'),
  MilestoneDefinition('knowledge_builder', MilestoneMetric.lessons, 25, 'knowledge_builder', '/lessons'),
  MilestoneDefinition('consistent_learner', MilestoneMetric.learningDays, 7, 'consistent_learner', '/lessons'),
  MilestoneDefinition('word_collector', MilestoneMetric.savedWords, 10, 'word_collector', '/flashcards'),
  MilestoneDefinition('memory_keeper', MilestoneMetric.wordReviews, 50, 'memory_keeper', '/flashcards'),
  MilestoneDefinition('goal_achiever', MilestoneMetric.xp, 200, 'goal_achiever', '/lessons'),
  MilestoneDefinition('course_explorer', MilestoneMetric.unitsPassed, 1, 'course_explorer', '/lessons'),
  MilestoneDefinition('dedicated_learner', MilestoneMetric.coursesPassed, 1, 'dedicated_learner', '/lessons'),
];
// dart format on

enum MilestoneState { earned, locked, unknown }

class MilestoneStatus {
  const MilestoneStatus(this.definition, this.state, this.current);
  final MilestoneDefinition definition;
  final MilestoneState state;
  final int? current;
  String get id => definition.id;
}

List<MilestoneStatus> evaluateMilestones(Map<MilestoneMetric, int?> inputs) => [
  for (final definition in milestones)
    () {
      final raw = inputs[definition.metric];
      final current = raw != null && raw >= 0 ? raw : null;
      final state = current == null
          ? MilestoneState.unknown
          : current >= definition.target
          ? MilestoneState.earned
          : MilestoneState.locked;
      return MilestoneStatus(definition, state, current);
    }(),
];

/// First observation only records a baseline; incomplete inputs never compare.
({List<String> celebrate, List<String>? baseline}) newlyEarned(
  List<MilestoneStatus> statuses,
  List<String>? seen,
) {
  if (statuses.any((status) => status.state == MilestoneState.unknown)) {
    return (celebrate: const <String>[], baseline: null);
  }
  final earned = [
    for (final status in statuses)
      if (status.state == MilestoneState.earned) status.id,
  ];
  if (seen == null) return (celebrate: const <String>[], baseline: earned);
  final known = seen.toSet();
  return (
    celebrate: [
      for (final id in earned)
        if (!known.contains(id)) id,
    ],
    baseline: {...seen, ...earned}.toList(),
  );
}
