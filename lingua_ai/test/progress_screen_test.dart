import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:lingua_ai/core/routes/app_routes.dart';
import 'package:lingua_ai/screens/progress/progress_screen.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  setUp(() => SharedPreferences.setMockInitialValues({}));

  for (final size in [const Size(360, 800), const Size(1280, 900)]) {
    testWidgets('WP08 Flutter: Progress renders honestly for a new learner at ${size.width.toInt()}px', (tester) async {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = size;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final semantics = tester.ensureSemantics();
      await tester.pumpWidget(
        MaterialApp(
          home: const ProgressScreen(),
          routes: {
            AppRoutes.lessons: (_) => const Scaffold(body: Text('Opened lessons')),
            AppRoutes.flashcards: (_) => const Scaffold(body: Text('Opened flashcards')),
          },
        ),
      );
      await tester.pump(const Duration(milliseconds: 600));

      expect(find.text('Progress'), findsWidgets);
      expect(find.text('Overview'), findsOneWidget);
      for (final label in ['Overview', 'Activity', 'Achievements']) {
        final paragraph = tester.renderObject<RenderParagraph>(find.text(label));
        expect(paragraph.didExceedMaxLines, isFalse, reason: '$label tab is not truncated');
      }
      // No acknowledged progress yet: XP is unavailable, not a fabricated zero.
      expect(find.text('Not available'), findsWidgets);
      expect(find.text('Your progress starts here'), findsOneWidget);
      expect(tester.takeException(), isNull, reason: 'overview lays out without overflow');

      await tester.tap(find.text('Activity'));
      await tester.pump(const Duration(milliseconds: 600));
      expect(find.text('Lesson dates are not available yet, so daily lesson activity cannot be shown.'), findsWidgets);
      expect(tester.takeException(), isNull, reason: 'activity lays out without overflow');

      await tester.tap(find.text('Achievements'));
      await tester.pump(const Duration(milliseconds: 600));
      expect(find.text('Learning milestones'), findsOneWidget);
      final firstSteps = find.text('First Steps');
      expect(firstSteps, findsOneWidget);
      // State is spoken as text, not conveyed by colour alone.
      final tile = find.ancestor(
        of: firstSteps,
        matching: find.byWidgetPredicate(
          (widget) => widget is Semantics && (widget.properties.label ?? '').startsWith('First Steps. Waiting for data.'),
        ),
      );
      expect(tile, findsOneWidget);
      await tester.tap(firstSteps);
      await tester.pump(const Duration(milliseconds: 600));
      expect(find.textContaining('How to earn'), findsOneWidget);
      expect(
        find.text('This cannot be checked yet because the data it needs is not available on this account or connection.'),
        findsOneWidget,
      );
      expect(tester.takeException(), isNull);
      semantics.dispose();
    });
  }
}
