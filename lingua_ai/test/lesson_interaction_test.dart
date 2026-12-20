import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:lingua_ai/core/localization/language_service.dart';
import 'package:lingua_ai/models/lesson.dart';
import 'package:lingua_ai/screens/lessons/lesson_interaction.dart';
import 'package:lingua_ai/screens/lessons/lesson_screen.dart';
import 'package:lingua_ai/services/lesson_checkpoint.dart';
import 'package:lingua_ai/services/sound_service.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  final blank = Question(
    id: 'blank',
    question: 'I __ here.',
    options: ['is', 'am', 'are'],
    correctAnswer: 'am',
    type: 'fill_blank',
  );
  final lesson = Lesson(
    id: 'lesson-fixture',
    targetLanguage: 'en',
    title: 'Introducing a friend',
    description: '',
    category: 'Conversation',
    difficulty: 'Beginner',
    duration: 0,
    xpReward: 0,
    questions: [
      blank,
      Question(
        id: 'meaning',
        question: 'Welcome',
        options: ['Hoş geldin', 'Yarın'],
        correctAnswer: 'Hoş geldin',
        type: 'vocabulary_match',
      ),
    ],
  );

  test(
    'option and grading policy accepts edits before check and grades only once',
    () {
      const empty = LessonCheckpoint();
      expect(identical(checkLessonAnswer(empty, blank), empty), isTrue);
      expect(identical(selectLessonOption(empty, blank, -1), empty), isTrue);
      final answer = selectLessonOption(
        selectLessonOption(empty, blank, 0),
        blank,
        1,
      );
      final checked = checkLessonAnswer(answer, blank);
      expect(checked.score, 1);
      expect(checked.submitted, isTrue);
      expect(identical(checkLessonAnswer(checked, blank), checked), isTrue);
      expect(identical(selectLessonOption(checked, blank, 0), checked), isTrue);
      expect(
        lessonInstruction('vocabulary_match'),
        'lesson_instruction_meaning',
      );
    },
  );

  testWidgets(
    'checking locks the answer and exit restores the same checked draft',
    (tester) async {
      SharedPreferences.setMockInitialValues({'sound_enabled': false});
      await LanguageService().init();
      await SoundService().init();
      await tester.pumpWidget(
        MaterialApp(
          home: Builder(
            builder: (context) => Scaffold(
              body: TextButton(
                onPressed: () =>
                    Navigator.pushNamed(context, '/lesson', arguments: lesson),
                child: const Text('Open fixture lesson'),
              ),
            ),
          ),
          routes: {'/lesson': (_) => const LessonScreen()},
        ),
      );
      Future<void> open() async {
        await tester.tap(find.text('Open fixture lesson'));
        await tester.pumpAndSettle();
      }

      final check = find.widgetWithText(FilledButton, 'Check answer');
      await open();
      expect(find.text('Fill in the blank'), findsOneWidget);
      expect(tester.widget<FilledButton>(check).onPressed, isNull);

      await tester.tap(find.text('am'));
      await tester.pump();
      await tester.tap(find.text('is'));
      await tester.pump();
      final act = tester.widget<FilledButton>(check).onPressed!;
      act();
      act();
      await tester.pumpAndSettle();
      expect(find.text('Not quite'), findsOneWidget);
      expect(find.textContaining('Correct answer'), findsOneWidget);
      expect(find.widgetWithText(FilledButton, 'Continue'), findsOneWidget);
      expect(
        tester.widget<ListTile>(find.widgetWithText(ListTile, 'am')).onTap,
        isNull,
      );

      await tester.tap(find.byTooltip('Exit lesson'));
      await tester.pumpAndSettle();
      expect(find.textContaining('Your place is saved'), findsOneWidget);
      await tester.tap(find.widgetWithText(TextButton, 'Exit lesson'));
      await tester.pumpAndSettle();
      await open();
      expect(find.text('Not quite'), findsOneWidget);
      expect(find.widgetWithText(FilledButton, 'Continue'), findsOneWidget);
    },
  );

  testWidgets(
    'compact RTL shell keeps lesson direction and honors reduced motion',
    (tester) async {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(320, 690);
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      SharedPreferences.setMockInitialValues({'sound_enabled': false});
      await LanguageService().init();
      await SoundService().init();
      await tester.pumpWidget(
        MaterialApp(
          builder: (context, child) => MediaQuery(
            data: MediaQuery.of(context).copyWith(
              textScaler: const TextScaler.linear(1.65),
              disableAnimations: true,
            ),
            child: Directionality(
              textDirection: TextDirection.rtl,
              child: child!,
            ),
          ),
          onGenerateRoute: (_) => MaterialPageRoute<void>(
            settings: RouteSettings(arguments: lesson),
            builder: (_) => const LessonScreen(),
          ),
        ),
      );
      await tester.pumpAndSettle();
      final option = find.text('are');
      expect(tester.widget<Text>(option).textDirection, TextDirection.ltr);
      expect(
        tester
            .widgetList<AnimatedContainer>(find.byType(AnimatedContainer))
            .any((widget) => widget.duration == Duration.zero),
        isTrue,
      );
      expect(
        tester.getBottomRight(find.byType(FilledButton)).dy,
        lessThanOrEqualTo(690),
      );
      expect(tester.takeException(), isNull);
    },
  );
}
