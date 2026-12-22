// WP12 final visual polish regressions: copy completeness, single-line
// navigation labels, wide-rail parity with web, and shared initials.
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:lingua_ai/core/localization/app_strings.dart';
import 'package:lingua_ai/core/theme/app_theme.dart';
import 'package:lingua_ai/models/lesson.dart';
import 'package:lingua_ai/screens/home/lesson_units.dart';
import 'package:lingua_ai/screens/writing/writing_practice_screen.dart';
import 'package:lingua_ai/widgets/bottom_nav_bar.dart';
import 'package:lingua_ai/widgets/profile_identity.dart';
import 'package:shared_preferences/shared_preferences.dart';

Iterable<File> _dartFiles(Directory dir) => dir
    .listSync(recursive: true)
    .whereType<File>()
    .where((file) => file.path.endsWith('.dart'));

void main() {
  setUp(() => SharedPreferences.setMockInitialValues({}));

  test(
    'every literal t(\'key\') used in lib exists in English and Turkish',
    () {
      final pattern = RegExp(r"\bt\('([a-z][a-z0-9_]+)'\)");
      final used = <String>{};
      for (final file in _dartFiles(Directory('lib'))) {
        for (final match in pattern.allMatches(file.readAsStringSync())) {
          used.add(match.group(1)!);
        }
      }
      expect(used.length, greaterThan(100));
      final en = AppStrings.strings['en']!;
      final tr = AppStrings.strings['tr']!;
      final missing =
          used
              .where((key) => !en.containsKey(key) || !tr.containsKey(key))
              .toList()
            ..sort();
      expect(missing, isEmpty, reason: 'raw keys must never reach the screen');
    },
  );

  test('progress count units and sign-out wording', () {
    for (final lang in ['en', 'tr']) {
      final strings = AppStrings.strings[lang]!;
      expect(strings['pg_unit_lesson'], isNotNull);
      expect(strings['pg_unit_review'], isNotNull);
    }
    expect(AppStrings.strings['en']!['pg_unit_lesson'], 'lesson');
    expect(AppStrings.strings['en']!['logout'], 'Sign out');
    final progress = File(
      'lib/screens/progress/progress_screen.dart',
    ).readAsStringSync();
    expect(
      progress,
      contains("count == 1 ? 'pg_unit_lesson' : 'pg_unit_lessons'"),
    );
  });

  test('community avatars use the profile initials rule', () {
    expect(profileInitials('Deniz Yılmaz'), 'DY');
    final tile = File(
      'lib/screens/community/community_post_tile.dart',
    ).readAsStringSync();
    expect(tile, contains('profileInitials(name)'));
    expect(tile, isNot(contains('characters.take(2)')));
  });

  for (final scale in [1.0, 2.0]) {
    testWidgets('writing header is not clipped at text scale $scale', (
      tester,
    ) async {
      tester.view.physicalSize = const Size(360, 740);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      await tester.pumpWidget(
        MaterialApp(
          builder: (context, child) => MediaQuery(
            data: MediaQuery.of(
              context,
            ).copyWith(textScaler: TextScaler.linear(scale)),
            child: child!,
          ),
          home: const WritingPracticeScreen(),
        ),
      );
      await tester.pump();
      final bar = tester.getRect(find.byType(AppBar));
      final title = find.descendant(
        of: find.byType(AppBar),
        matching: find.byType(Text),
      );
      expect(title, findsNWidgets(2));
      final chip = find.ancestor(
        of: title.last,
        matching: find.byType(Container),
      );
      expect(tester.getRect(title.first).top, greaterThanOrEqualTo(bar.top));
      expect(tester.getRect(chip.first).bottom, lessThanOrEqualTo(bar.bottom));
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
    });
  }

  testWidgets('bottom navigation labels stay on one line at large text', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(360, 740);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(
      const MediaQuery(
        data: MediaQueryData(
          size: Size(360, 740),
          textScaler: TextScaler.linear(1.6),
        ),
        child: MaterialApp(
          home: Scaffold(
            body: SizedBox.shrink(),
            bottomNavigationBar: BottomNavBar(currentIndex: 4),
          ),
        ),
      ),
    );
    await tester.pump();
    expect(tester.takeException(), isNull);
    final label = find.text('Community');
    expect(label, findsOneWidget);
    expect(tester.widget<Text>(label).maxLines, 1);
    expect(
      find.ancestor(of: label, matching: find.byType(FittedBox)),
      findsOneWidget,
    );
    final box = tester.renderObject<RenderBox>(label);
    final style = tester.widget<Text>(label).style!;
    // One line high: the label must not have wrapped onto a second line.
    expect(box.size.height, lessThan(style.fontSize! * 1.6 * 2));
  });

  testWidgets('wide rail lists the Practice hub like the web sidebar', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(1280, 900);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(
      MaterialApp(
        initialRoute: '/home',
        routes: {
          '/home': (_) =>
              const LuganiWideShell(child: Scaffold(body: SizedBox.shrink())),
        },
      ),
    );
    await tester.pump();
    expect(tester.takeException(), isNull);
    // Section heading plus the hub link itself.
    expect(find.text('Practice'), findsNWidgets(2));
    expect(find.text('Writing'), findsOneWidget);
    final practice = tester.getTopLeft(find.text('Practice').last);
    final writing = tester.getTopLeft(find.text('Writing'));
    expect(practice.dy, lessThan(writing.dy));
    expect(tester.widget<Text>(find.text('Pronunciation')).maxLines, 1);
  });

  testWidgets(
    'a long single-word lesson title stacks its button instead of splitting',
    (tester) async {
      tester.view.physicalSize = const Size(390, 800);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      Lesson lesson(String id, String title) => Lesson(
        id: id,
        targetLanguage: 'es',
        title: title,
        description: '',
        category: 'Conversation',
        difficulty: 'Beginner',
        duration: 5,
        xpReward: 20,
        questions: [],
      );
      final first = lesson('es_1', 'La Familia');
      final second = lesson('es_2', 'Presentaciones');
      await tester.pumpWidget(
        MediaQuery(
          data: const MediaQueryData(
            size: Size(390, 800),
            textScaler: TextScaler.linear(1.3),
          ),
          child: MaterialApp(
            theme: AppTheme.darkTheme,
            home: Scaffold(
              body: LessonUnits(
                lessons: [first, second],
                completed: const {},
                current: first,
                store: null,
                wide: false,
                onOpen: (_) {},
              ),
            ),
          ),
        ),
      );
      await tester.pump();
      expect(tester.takeException(), isNull);
      final title = find.text('Presentaciones');
      expect(title, findsOneWidget);
      final paragraph = tester.renderObject<RenderParagraph>(title);
      final lines = paragraph
          .getBoxesForSelection(
            const TextSelection(baseOffset: 0, extentOffset: 'Presentaciones'.length),
          )
          .map((box) => box.top.round())
          .toSet();
      expect(lines, hasLength(1), reason: 'the word must stay on one line');
    },
  );
}
