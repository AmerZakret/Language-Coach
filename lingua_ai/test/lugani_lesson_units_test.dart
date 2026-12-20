import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:lingua_ai/core/theme/app_theme.dart';
import 'package:lingua_ai/models/lesson.dart';
import 'package:lingua_ai/screens/home/lesson_units.dart';

Lesson summary(String id, String title, String level) => Lesson(
  id: id,
  targetLanguage: 'en',
  title: title,
  description: '',
  category: 'Conversation',
  difficulty: level,
  duration: 5,
  xpReward: 20,
  questions: [],
);

void main() {
  testWidgets(
    'legacy placement survives the offline cache and explains unavailable assessments',
    (tester) async {
      final original = summary(
        'author-id',
        'Simple Past (Regular & Irregular)',
        'Elementary',
      );
      final decoded = Lesson.fromJson({
        ...original.toJson(),
        'curriculum': {
          'courseId': 'legacy-english',
          'unitId': 'legacy-en-elementary',
          'order': 8,
          'checkpoint': 'unavailable',
          'skipTest': 'unavailable',
        },
      });
      final cached = Lesson.fromJson(decoded.toJson());
      expect(cached.id, original.id);
      expect(cached.curriculum?.unitId, 'legacy-en-elementary');
      final earlier = summary('earlier', 'Earlier lesson', 'Beginner');
      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.darkTheme,
          home: Scaffold(
            body: LessonUnits(
              lessons: [earlier, cached],
              completed: const {'earlier'},
              current: cached,
              store: null,
              wide: false,
              onOpen: (_) {},
            ),
          ),
        ),
      );
      expect(
        find.byKey(const ValueKey('legacy-en-elementary')),
        findsOneWidget,
      );
      expect(
        find.text('Checkpoints and skip tests are unavailable for this unit.'),
        findsOneWidget,
      );
      expect(find.widgetWithText(FilledButton, 'Start lesson'), findsOneWidget);
    },
  );

  testWidgets(
    'opens current level, previews locked metadata, preserves both disclosures',
    (tester) async {
      final first = summary('first', 'Greeting a friend', 'Beginner');
      final locked = summary('locked', 'Getting around town', 'Elementary');
      final opened = <Lesson>[];
      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.lightTheme,
          home: Scaffold(
            body: SingleChildScrollView(
              child: LessonUnits(
                lessons: [first, locked],
                completed: const {},
                store: null,
                current: first,
                wide: false,
                onOpen: opened.add,
              ),
            ),
          ),
        ),
      );
      expect(find.text(first.title), findsOneWidget);
      expect(find.text(locked.title), findsNothing);
      await tester.tap(find.text('Elementary'));
      await tester.pumpAndSettle();
      expect(find.text(first.title), findsOneWidget);
      expect(find.text(locked.title), findsOneWidget);
      expect(find.text('Complete Beginner to unlock'), findsOneWidget);
      expect(find.widgetWithText(FilledButton, 'Start lesson'), findsOneWidget);
      await tester.tap(find.text(locked.title));
      expect(opened, isEmpty);
      await tester.tap(find.widgetWithText(FilledButton, 'Start lesson'));
      expect(opened, [first]);
      await tester.tap(find.text('Beginner'));
      await tester.pumpAndSettle();
      expect(find.text(first.title), findsNothing);
      expect(find.text(locked.title), findsOneWidget);
    },
  );
}
