import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:lingua_ai/core/localization/system_copy.dart';
import 'package:http/testing.dart';
import 'package:lingua_ai/core/theme/app_theme.dart';
import 'package:lingua_ai/screens/profile/profile_screen.dart';
import 'package:lingua_ai/screens/profile/settings_screen.dart';
import 'package:lingua_ai/services/auth_service.dart';
import 'package:lingua_ai/services/backend_http.dart';
import 'package:lingua_ai/services/data_timeline.dart';
import 'package:lingua_ai/services/sound_service.dart';
import 'package:lingua_ai/services/theme_service.dart';
import 'package:lingua_ai/widgets/client_compatibility_boundary.dart';
import 'package:lingua_ai/widgets/account_deletion_action.dart';
import 'package:lingua_ai/widgets/profile_identity.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  test('initials preserve Arabic and Turkish graphemes and reject email', () {
    expect(profileInitials('Çağla Naz Öztürk'), 'ÇÖ');
    expect(profileInitials('عَلي أحمد'), 'عَأ');
    expect(profileInitials('E\u0301lodie'), 'E\u0301');
    expect(profileInitials('ßeta'), 'ß');
    expect(profileInitials('learner@example.test'), isEmpty);
    expect(profileInitials('123 👋'), isEmpty);
    expect(profileInitials(null), isEmpty);
  });

  testWidgets(
    'guest profile has a neutral identity and keeps milestones visible',
    (tester) async {
      SharedPreferences.setMockInitialValues({'isGuest': true});
      await AuthService().init();
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(360, 820);
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      await tester.pumpWidget(
        const MaterialApp(
          home: Directionality(
            textDirection: TextDirection.rtl,
            child: ProfileScreen(),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('Guest learner'), findsOneWidget);
      expect(find.text('Edit profile'), findsNothing);
      expect(find.text('Learning milestones'), findsOneWidget);
      // Milestone names wrap between words, never mid-word (WP11).
      for (final name in ['First Steps', 'Bookworm', 'Knowledge Builder']) {
        final label = find.text(name);
        if (label.evaluate().isEmpty) continue;
        final paragraph = tester.renderObject<RenderParagraph>(label);
        for (final word in name.split(' ')) {
          final painter = TextPainter(
            text: TextSpan(text: word, style: paragraph.text.style),
            textDirection: TextDirection.ltr,
            textScaler: paragraph.textScaler,
          )..layout();
          expect(paragraph.size.width + 0.5, greaterThanOrEqualTo(painter.width), reason: '$name/$word');
          painter.dispose();
        }
      }
      expect(tester.takeException(), isNull);
    },
  );

  testWidgets(
    'settings search opens appearance and preserves a System selection',
    (tester) async {
      SharedPreferences.setMockInitialValues({'is_dark_mode': true});
      await ThemeService().init();
      expect(ThemeService().isDarkMode, true);
      await tester.pumpWidget(const MaterialApp(home: SettingsScreen()));
      await tester.enterText(find.byType(TextField), 'System');
      await tester.pumpAndSettle();
      expect(find.text('Account settings'), findsNothing);
      await tester.tap(find.text('Appearance'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('System'));
      await tester.pumpAndSettle();
      expect(ThemeService().mode, ThemeMode.system);
      expect(
        (await SharedPreferences.getInstance()).getString('lugani_theme_mode'),
        'system',
      );
      await ThemeService().init();
      expect(ThemeService().mode, ThemeMode.system);
      expect(tester.takeException(), isNull);
    },
  );

  testWidgets('feedback preferences remain independent', (tester) async {
    SharedPreferences.setMockInitialValues({});
    await SoundService().init();
    await SoundService().toggleSound(quiet: true);
    await SoundService().toggleReducedMotion(quiet: true);
    final preferences = await SharedPreferences.getInstance();
    expect(preferences.getBool('sound_enabled'), false);
    expect(preferences.getBool('lugani_reduced_motion'), true);
    expect(preferences.getBool('lugani_haptics'), isNull);
  });

  testWidgets(
    'dark reconciliation warning remains visible and exposes review',
    (tester) async {
      SharedPreferences.setMockInitialValues({'is_dark_mode': true});
      await ThemeService().init();
      DataTimeline().unavailable();
      addTearDown(() => DataTimeline().resetForTesting());
      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.darkTheme,
          home: const ClientCompatibilityBoundary(
            child: Scaffold(body: Text('Workspace')),
          ),
        ),
      );
      final warning = find.text(systemCopy('historyReconcile'));
      expect(warning, findsOneWidget);
      expect(tester.widget<Text>(warning).style?.color, AppTheme.warning);
      expect(find.text(systemCopy('reviewSaved')), findsOneWidget);
    },
  );

  testWidgets(
    'registered deletion requires a password and cancel sends no mutation',
    (tester) async {
      SharedPreferences.setMockInitialValues({});
      DataTimeline().resetForTesting(
        confirmed: '10000000-0000-4000-8000-000000000009',
      );
      addTearDown(() => DataTimeline().resetForTesting());
      await AuthService().init();
      const fixtureOwner = 'aaaaaaaaaaaaaaaaaaaaaaaa';
      await AuthService().setBackendSession(
        name: 'Sample learner',
        id: fixtureOwner,
        email: 'test@example.test',
        token: fixtureOwner,
      );
      final methods = <String>[];
      await runWithClient(
        () async {
          await tester.pumpWidget(
            const MaterialApp(home: Scaffold(body: AccountDeletionAction())),
          );
          await tester.pumpAndSettle();
          await tester.tap(find.text('Delete account'));
          await tester.pumpAndSettle();
          final submit = find.widgetWithText(
            FilledButton,
            'Request account deletion',
          );
          expect(tester.widget<FilledButton>(submit).onPressed, isNull);
          await tester.enterText(find.byType(TextField), 'test-confirmation');
          await tester.pump();
          expect(tester.widget<FilledButton>(submit).onPressed, isNotNull);
          await tester.tap(find.text('Cancel'));
          await tester.pumpAndSettle();
          expect(find.byType(AlertDialog), findsNothing);
        },
        () => MockClient((request) async {
          methods.add(request.method);
          return Response('{"status":"none"}', 200);
        }),
      );
      expect(methods, ['GET']);
    },
  );
}
