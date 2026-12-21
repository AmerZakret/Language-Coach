import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:lingua_ai/core/localization/target_language_service.dart';
import 'package:lingua_ai/core/routes/app_routes.dart';
import 'package:lingua_ai/screens/flashcards/flashcard_review_screen.dart';
import 'package:lingua_ai/screens/flashcards/flashcards_screen.dart';
import 'package:lingua_ai/screens/flashcards/vocabulary_editor.dart';
import 'package:lingua_ai/services/auth_service.dart';
import 'package:lingua_ai/services/flashcard_service.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('horizontal swipes are directional and must cross the threshold', () {
    expect(vocabularySwipeDirection(67, TextDirection.ltr), 0);
    expect(vocabularySwipeDirection(-67, TextDirection.rtl), 0);
    expect(vocabularySwipeDirection(-68, TextDirection.ltr), 1);
    expect(vocabularySwipeDirection(68, TextDirection.ltr), -1);
    expect(vocabularySwipeDirection(-68, TextDirection.rtl), -1);
    expect(vocabularySwipeDirection(68, TextDirection.rtl), 1);
  });

  testWidgets('editor keeps a failed draft and protects against double save', (
    tester,
  ) async {
    final pending = Completer<void>();
    var saves = 0;
    final scope = ChangeNotifier();
    addTearDown(scope.dispose);
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: VocabularyEditor(
            isCurrent: () => true,
            scope: scope,
            onSave: (word, translation, example, note) {
              saves++;
              expect(word, 'notebook');
              expect(translation, 'defter');
              return pending.future;
            },
          ),
        ),
      ),
    );
    await tester.enterText(find.byType(TextFormField).at(0), 'notebook');
    await tester.enterText(find.byType(TextFormField).at(1), 'defter');
    await tester.ensureVisible(find.text('Save'));
    await tester.tap(find.text('Save'));
    await tester.tap(find.text('Save'));
    expect(saves, 1);
    pending.completeError(StateError('synthetic write rejection'));
    await tester.pumpAndSettle();
    expect(find.text('Failed to save card'), findsOneWidget);
    expect(find.text('notebook'), findsOneWidget);
    await tester.ensureVisible(find.byTooltip('Cancel'));
    await tester.tap(find.byTooltip('Cancel'));
    await tester.pumpAndSettle();
    expect(find.text('Discard changes?'), findsOneWidget);
    await tester.tap(find.text('Keep editing'));
    await tester.pumpAndSettle();
    expect(find.text('defter'), findsOneWidget);
  });

  testWidgets(
    'library filters and a paused review keeps its place and persists one rating',
    (tester) async {
      final speech = <String>[];
      final messenger =
          TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
      messenger.setMockMethodCallHandler(const MethodChannel('flutter_tts'), (
        call,
      ) async {
        speech.add(call.method);
        return 1;
      });
      addTearDown(
        () => messenger.setMockMethodCallHandler(
          const MethodChannel('flutter_tts'),
          null,
        ),
      );
      SharedPreferences.setMockInitialValues({});
      final service = FlashcardService();
      await tester.runAsync(() async {
        await AuthService().init();
        await AuthService().loginAsGuest();
        await TargetLanguageService().init();
        await service.init();
        await service.createFlashcard('notebook', 'defter');
        await service.createFlashcard('rain check', 'ertelemek');
      });
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(390, 920);
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final semantics = tester.ensureSemantics();
      await tester.pumpWidget(
        MaterialApp(
          builder: (context, child) => MediaQuery(
            data: MediaQuery.of(context).copyWith(disableAnimations: true),
            child: child!,
          ),
          home: const FlashcardsScreen(),
          routes: {
            AppRoutes.flashcardsReview: (_) => const FlashcardReviewScreen(),
          },
        ),
      );
      await tester.pumpAndSettle();
      await tester.enterText(find.byType(TextField), 'defter');
      await tester.pumpAndSettle();
      expect(find.text('notebook'), findsOneWidget);
      expect(find.text('rain check'), findsNothing);
      await tester.tap(find.byTooltip('Clear search'));
      await tester.pumpAndSettle();
      expect(find.text('rain check'), findsOneWidget);
      await tester.tap(find.text('Start review'));
      await tester.pumpAndSettle();
      final first = service.dueCards.first;
      expect(find.text(first.targetWord), findsOneWidget);
      expect(find.text(first.turkishTranslation), findsNothing);
      expect(find.bySemanticsLabel(first.turkishTranslation), findsNothing);
      expect(find.text('Very easy'), findsNothing);
      await tester.tap(find.byTooltip('Listen'));
      await tester.pumpAndSettle();
      expect(find.text(first.turkishTranslation), findsNothing);
      final face = find.text(first.targetWord);
      await tester.drag(face, const Offset(-45, 0));
      await tester.pumpAndSettle();
      expect(find.text(first.targetWord), findsOneWidget);
      await tester.tap(find.text('Reveal translation'));
      await tester.pumpAndSettle();
      expect(find.text(first.turkishTranslation), findsOneWidget);
      await tester.tap(find.text('Very easy'));
      await tester.pumpAndSettle();
      expect(
        service.allCards.singleWhere((card) => card.id == first.id).reviewCount,
        1,
      );
      final next = service.dueCards.single;
      expect(find.text(next.targetWord), findsOneWidget);
      await tester.tap(find.byTooltip('Close review'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Pause review'));
      await tester.pumpAndSettle();
      expect(speech, containsAllInOrder(['speak', 'stop']));
      await tester.tap(find.text('Continue review'));
      await tester.pumpAndSettle();
      expect(find.text(next.targetWord), findsOneWidget);
      expect(find.text('2 / 2'), findsOneWidget);
      expect(find.text(next.turkishTranslation), findsNothing);
      expect(tester.takeException(), isNull);
      semantics.dispose();
    },
  );
}
