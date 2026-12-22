import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:lingua_ai/core/routes/app_routes.dart';
import 'package:lingua_ai/screens/home/practice_screen.dart';
import 'package:lingua_ai/screens/pronunciation/pronunciation_practice_screen.dart';

void main() {
  testWidgets(
    'Practice hub opens the existing activities and retains compact navigation',
    (tester) async {
      const routes = [
        AppRoutes.pronunciationPractice,
        AppRoutes.aiCoach,
        AppRoutes.writing,
        AppRoutes.flashcards,
      ];
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(360, 800);
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      await tester.pumpWidget(
        MaterialApp(
          home: const PracticeScreen(),
          routes: {
            for (final route in routes)
              route: (_) => Scaffold(body: Text('Opened $route')),
          },
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('Practice'), findsWidgets);
      expect(find.text('Lessons'), findsOneWidget);
      expect(find.text('Home'), findsOneWidget);

      for (final (label, route) in [
        ('Start speaking', AppRoutes.pronunciationPractice),
        ('AI Coach', AppRoutes.aiCoach),
        ('Writing practice', AppRoutes.writing),
        ('Flashcards', AppRoutes.flashcards),
      ]) {
        final action = find.text(label).first;
        await tester.scrollUntilVisible(
          action,
          120,
          scrollable: find.byType(Scrollable).first,
        );
        await tester.tap(action);
        await tester.pumpAndSettle();
        final page = find.text('Opened $route');
        expect(page, findsOneWidget);
        Navigator.of(tester.element(page)).pop();
        await tester.pumpAndSettle();
      }
      expect(tester.takeException(), isNull);
    },
  );

  testWidgets(
    'Studio displays a prompt and provider recovery without requesting audio on entry',
    (tester) async {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(360, 800);
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      await tester.pumpWidget(
        MaterialApp(
          builder: (context, child) => MediaQuery(
            data: MediaQuery.of(context).copyWith(
              disableAnimations: true,
              textScaler: const TextScaler.linear(1.25),
            ),
            child: Directionality(
              textDirection: TextDirection.rtl,
              child: child!,
            ),
          ),
          home: const PronunciationPracticeScreen(),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('Say this aloud'), findsOneWidget);
      final record = tester.widget<IconButton>(
        find.byWidgetPredicate(
          (widget) =>
              widget is IconButton && widget.tooltip == 'Start recording',
        ),
      );
      expect(record.onPressed, isNull);
      final edit = find.text('Choose a phrase');
      await tester.tap(edit);
      await tester.pumpAndSettle();
      expect(
        find.text(
          'No flashcards available. Add some from the Flashcards screen.',
        ),
        findsOneWidget,
      );
      await tester.enterText(
        find.byType(TextField).first,
        'هل يمكنك أن تقول ذلك مرة أخرى؟',
      );
      await tester.tap(find.text('Use this phrase'));
      await tester.pumpAndSettle();
      expect(find.text('هل يمكنك أن تقول ذلك مرة أخرى؟'), findsOneWidget);
      final unavailable = find.text('Pronunciation feedback is unavailable.');
      await tester.scrollUntilVisible(unavailable, 120);
      expect(unavailable, findsOneWidget);
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pumpAndSettle();
    },
  );
}
