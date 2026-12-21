import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:lingua_ai/services/progress_insights.dart';
import 'package:lingua_ai/widgets/progress/badge_art.dart';
import 'package:lingua_ai/widgets/progress/milestone_badge.dart';

DateTime local(int y, int m, int d, [int h = 12, int min = 0]) => DateTime(y, m, d, h, min);

void main() {
  test('WP08 Flutter: activity counts once per local day, ignores the future and replays', () {
    final now = DateTime(2026, 12, 21, 15);
    final index = buildActivityIndex(
      {
        'a': local(2026, 12, 21, 9),
        'b': local(2026, 12, 21, 10),
        'c': local(2026, 12, 19),
        'future': local(2026, 12, 22),
      },
      [
        ReviewRecord('card-1', [local(2026, 12, 21, 8), local(2026, 12, 21, 8), local(2026, 12, 20)]),
        ReviewRecord('card-2', [local(2026, 12, 21, 8), null]),
      ],
      now: now,
    );
    expect(index.lessons!['2026-12-21'], 2);
    expect(index.lessons!.containsKey('2026-12-22'), isFalse);
    expect(totalFor(index, ActivityMetric.lessons), 3);
    expect(index.reviews!['2026-12-21'], 2);
    expect(totalFor(index, ActivityMetric.reviews), 3);
  });

  test('WP08 Flutter: unknown sources stay unknown, never zero', () {
    final index = buildActivityIndex(null, null);
    expect(index.lessons, isNull);
    expect(totalFor(index, ActivityMetric.reviews), isNull);
    expect(learningDays(index), isNull);
    expect(weekConsistency(index), isNull);
    final cells = heatmapWeeks(index, 13, now: DateTime(2026, 12, 21)).expand((w) => w);
    expect(cells.every((c) => c.lessons == null && c.reviews == null), isTrue);
    expect(learningDays(buildActivityIndex({}, const [])), 0);
  });

  test('WP08 Flutter: ranges include today, months bucket by calendar, leap day is kept', () {
    final now = DateTime(2026, 12, 21, 18);
    final map = {'2026-12-21': 2, '2026-12-15': 1, '2026-11-30': 4, '2026-01-02': 3, '2025-12-31': 9};
    final week = activitySeries(map, ActivityRange.days7, now: now);
    expect(week.length, 7);
    expect(week.last.key, '2026-12-21');
    expect(week.last.today, isTrue);
    expect(week.first.key, '2026-12-15');
    expect(activitySeries(map, ActivityRange.days30, now: now).fold<int>(0, (s, b) => s + b.value), 7);
    final months = activitySeries(map, ActivityRange.months12, now: now);
    expect(months.length, 12);
    expect(months.last.key, '2026-12');
    expect(months.first.key, '2026-01');
    expect(months.first.value, 3);
    final leap = activitySeries({'2028-02-29': 1}, ActivityRange.days7, now: DateTime(2028, 3, 2, 9));
    expect(leap.map((b) => b.key).toList().sublist(4), ['2028-02-29', '2028-03-01', '2028-03-02']);
    final keys = activitySeries({}, ActivityRange.days90, now: DateTime(2026, 3, 30, 0, 30)).map((b) => b.key);
    expect(keys.toSet().length, 90, reason: 'calendar arithmetic never skips or repeats a day');
  });

  test('WP08 Flutter: heatmap is Monday-first, flags future days and grades intensity', () {
    final now = DateTime(2026, 12, 23, 10); // Wednesday
    final index = buildActivityIndex(
      {'a': local(2026, 12, 23, 9)},
      [ReviewRecord('x', [for (var h = 1; h <= 3; h++) local(2026, 12, 22, h)])],
      now: now,
    );
    final cells = heatmapWeeks(index, 2, now: now).expand((w) => w).toList();
    for (final (n, cell) in cells.indexed) {
      expect(cell.date.weekday, n % 7 + 1);
    }
    expect(cells.singleWhere((c) => c.today).key, '2026-12-23');
    expect(cells.where((c) => c.future).every((c) => c.level == 0), isTrue);
    expect(cells.singleWhere((c) => c.key == '2026-12-22').level, 2);
    expect([0, 1, 2, 3, 4, 6, 7, 40].map(heatLevel).toList(), [0, 1, 2, 2, 3, 3, 4, 4]);
  });

  test('WP08 Flutter: week consistency, records and chart scale match web definitions', () {
    final now = DateTime(2026, 12, 21, 12);
    final index = buildActivityIndex(
      {'a': local(2026, 12, 21), 'b': local(2026, 12, 19), 'c': local(2026, 12, 19, 13), 'd': local(2026, 12, 1)},
      null,
      now: now,
    );
    expect(weekConsistency(index, now: now)!.map((d) => d.done).toList(), [false, false, false, false, true, false, true]);
    expect(learningDays(index), 3);
    expect(bestDay(index.lessons), (key: '2026-12-19', count: 2));
    expect(bestDay(index.reviews), isNull);
    expect(niceScale(0), (top: 4, step: 1));
    expect(niceScale(7), (top: 8, step: 2));
    for (final max in [23, 99, 101, 940]) {
      final scale = niceScale(max);
      expect(scale.top >= max && scale.top % scale.step == 0, isTrue);
    }
  });

  test('WP08 Flutter: milestones are derived, unknown without data, and celebrate only new ones', () {
    final statuses = evaluateMilestones({
      MilestoneMetric.lessons: 10,
      MilestoneMetric.xp: 199,
      MilestoneMetric.learningDays: null,
      MilestoneMetric.savedWords: 0,
      MilestoneMetric.wordReviews: 50,
      MilestoneMetric.unitsPassed: 0,
      MilestoneMetric.coursesPassed: 0,
    });
    final by = {for (final s in statuses) s.id: s};
    expect(by['first_steps']!.state, MilestoneState.earned);
    expect(by['bookworm']!.state, MilestoneState.earned);
    expect(by['knowledge_builder']!.state, MilestoneState.locked);
    expect(by['goal_achiever']!.state, MilestoneState.locked);
    expect(by['consistent_learner']!.state, MilestoneState.unknown);
    expect(newlyEarned(statuses, null).baseline, isNull, reason: 'incomplete data never compares');

    final complete = {
      for (final metric in MilestoneMetric.values) metric: 0,
      MilestoneMetric.lessons: 1,
      MilestoneMetric.learningDays: 1,
    };
    final first = evaluateMilestones(complete);
    expect(newlyEarned(first, null).celebrate, isEmpty);
    expect(newlyEarned(first, null).baseline, ['first_steps']);
    final later = evaluateMilestones({...complete, MilestoneMetric.savedWords: 12});
    expect(newlyEarned(later, ['first_steps']).celebrate, ['word_collector']);
  });

  test('WP08 Flutter: every milestone has parseable flat-vector artwork', () {
    final palettes = badgePalettes[Brightness.light]!;
    for (final milestone in milestones) {
      final art = badgeArt[milestone.art];
      expect(art, isNotNull, reason: milestone.art);
      expect(palettes[art!.family], isNotNull);
      for (final shape in art.shapes.whereType<BadgePath>()) {
        final bounds = parseBadgePath(shape.d).getBounds();
        expect(bounds.left >= 0 && bounds.top >= 0 && bounds.right <= 64 && bounds.bottom <= 64, isTrue);
      }
    }
    expect(() => parseBadgePath('M0 0 C1 1 2 2 3 3 Z'), throwsFormatException);
  });

  testWidgets('WP08 Flutter: badges paint in both themes, locked and earned', (tester) async {
    for (final brightness in Brightness.values) {
      await tester.pumpWidget(
        MaterialApp(
          theme: ThemeData(brightness: brightness),
          home: Scaffold(
            body: Wrap(
              children: [
                for (final m in milestones) ...[
                  MilestoneBadge(art: m.art, earned: true),
                  MilestoneBadge(art: m.art, earned: false, size: 40),
                ],
              ],
            ),
          ),
        ),
      );
      expect(find.byType(MilestoneBadge), findsNWidgets(milestones.length * 2));
      expect(tester.takeException(), isNull);
    }
  });
}
