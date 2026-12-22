import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:lingua_ai/core/localization/language_service.dart';
import 'package:lingua_ai/core/localization/target_language_service.dart';
import 'package:lingua_ai/core/routes/app_routes.dart';
import 'package:lingua_ai/screens/auth/login_screen.dart';
import 'package:lingua_ai/screens/auth/register_screen.dart';
import 'package:lingua_ai/screens/welcome/entry_flow.dart';
import 'package:lingua_ai/screens/welcome/welcome_screen.dart';
import 'package:lingua_ai/services/auth_service.dart';
import 'package:lingua_ai/services/entry_state.dart';
import 'package:lingua_ai/services/progress_service.dart';
import 'package:lingua_ai/services/sound_service.dart';
import 'package:lingua_ai/services/startup_budget.dart';
import 'package:lingua_ai/services/theme_service.dart';

const _id = '507f1f77bcf86cd799439011';

/// Passwords that must reach the server exactly as typed.
const _passwords = {
  'leading whitespace': '  leading-secret',
  'trailing whitespace': 'trailing-secret  ',
  'internal spaces': 'correct horse battery',
  'unicode characters': 'şifre-Ğüç-密码-🔐',
  'only spaces': '      ',
};

Widget _app(Widget home) => MaterialApp(
      builder: (context, child) => MediaQuery(
        data: MediaQuery.of(context).copyWith(disableAnimations: true),
        child: child!,
      ),
      home: home,
    );

Map<String, dynamic> _session(bool guest) => {
      'access_token': 'test-token',
      'user': {'id': _id, 'name': 'Learner', 'email': 'learner@example.test', 'isGuest': guest, 'targetLanguage': 'en'},
    };

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    await ThemeService().init();
    await LanguageService().init();
    await TargetLanguageService().init();
    await AuthService().init();
    await SoundService().init();
    await ProgressService().init();
  });

  group('exact password handling', () {
    for (final entry in _passwords.entries) {
      testWidgets('sign-in sends ${entry.key} unchanged', (tester) async {
        String? sent;
        await http.runWithClient(() async {
          await tester.pumpWidget(_app(const LoginScreen()));
          await tester.enterText(find.byType(TextField).at(0), '  learner@example.test ');
          await tester.enterText(find.byType(TextField).at(1), entry.value);
          await tester.tap(find.byKey(const Key('auth-submit')));
          await tester.pumpAndSettle();
        }, () => MockClient((request) async {
              if (!request.url.path.endsWith('/auth/login')) return http.Response('{}', 404);
              final body = jsonDecode(request.body) as Map<String, dynamic>;
              sent = body['password'] as String;
              expect(body['email'], 'learner@example.test', reason: 'only the email is normalised');
              return http.Response(jsonEncode({'message': 'Invalid credentials'}), 401);
            }));
        expect(sent, entry.value);
      });
    }

    for (final entry in _passwords.entries) {
      testWidgets('registration sends ${entry.key} unchanged', (tester) async {
        String? sent;
        await http.runWithClient(() async {
          await tester.pumpWidget(_app(const RegisterScreen()));
          final fields = find.byType(TextField);
          await tester.enterText(fields.at(0), 'Learner');
          await tester.enterText(fields.at(1), 'learner@example.test');
          await tester.enterText(fields.at(2), entry.value);
          await tester.enterText(fields.at(3), entry.value);
          await tester.ensureVisible(find.byKey(const Key('auth-submit')));
          await tester.tap(find.byKey(const Key('auth-submit')));
          await tester.pumpAndSettle();
        }, () => MockClient((request) async {
              if (!request.url.path.endsWith('/auth/register')) return http.Response('{}', 404);
              sent = (jsonDecode(request.body) as Map<String, dynamic>)['password'] as String;
              return http.Response(jsonEncode({'message': 'Email already registered'}), 409);
            }));
        expect(sent, entry.value);
      });
    }

    testWidgets('an empty password is rejected locally without a request', (tester) async {
      var requests = 0;
      await http.runWithClient(() async {
        await tester.pumpWidget(_app(const LoginScreen()));
        await tester.enterText(find.byType(TextField).at(0), 'learner@example.test');
        await tester.tap(find.byKey(const Key('auth-submit')));
        await tester.pumpAndSettle();
      }, () => MockClient((request) async {
            if (request.url.path.contains('/auth/')) requests++;
            return http.Response('{}', 404);
          }));
      expect(requests, 0);
    });

    testWidgets('a trailing-space confirmation does not match the password', (tester) async {
      await tester.pumpWidget(_app(const RegisterScreen()));
      final fields = find.byType(TextField);
      await tester.enterText(fields.at(0), 'Learner');
      await tester.enterText(fields.at(1), 'learner@example.test');
      await tester.enterText(fields.at(2), 'secret-value');
      await tester.enterText(fields.at(3), 'secret-value ');
      await tester.ensureVisible(find.byKey(const Key('auth-submit')));
      await tester.tap(find.byKey(const Key('auth-submit')));
      await tester.pump();
      expect(find.text(LanguageService().getString('password_match_error')), findsOneWidget);
    });

    test('login and registration rules follow the backend DTOs', () {
      String? login(String password) => validateAuthInput(AuthMode.login, email: 'a@b.co', password: password)['password'];
      String? register(String password) =>
          validateAuthInput(AuthMode.register, name: 'A', email: 'a@b.co', password: password)['password'];
      expect(login('1'), isNull, reason: 'existing accounts are never blocked by a length rule');
      expect(login(''), 'passwordRequired');
      expect(login('x' * 128), isNull);
      expect(login('x' * 129), 'passwordLong');
      expect(register('x' * 5), 'passwordShort');
      expect(register(' ' * 6), isNull, reason: 'spaces count as characters');
      expect(register('x' * 128), isNull);
      expect(register('x' * 129), 'passwordLong');

      final auth = AuthService();
      expect(auth.loginLocal('a@b.co', '1'), isNull);
      expect(auth.loginLocal('a@b.co', ''), 'fields_empty_error');
      expect(auth.loginLocal('a@b.co', '   '), isNull);
      expect(auth.registerLocal('A', 'a@b.co', '12345', '12345'), 'password_length_error');
      expect(auth.registerLocal('A', 'a@b.co', ' 12345', ' 12345'), isNull);
      expect(auth.registerLocal('A', 'a@b.co', 'secret ', 'secret'), 'password_match_error');
    });

    test('onboarding drafts can never carry a password', () {
      final encoded = EntryState.encodeDraft(
          const OnboardingDraft(step: OnboardingStep.ready, path: EntryPath.setup, language: 'es'));
      expect(encoded, isNot(contains('password')));
      expect((jsonDecode(encoded) as Map).keys.toSet(), {'step', 'path', 'language'});
    });
  });

  group('startup budget', () {
    test('fast work completes inside the budget', () async {
      expect(await waitWithinBudget(Future<void>.value(), const Duration(seconds: 1)), isTrue);
    });

    testWidgets('slow work does not hold startup and keeps running', (tester) async {
      var finished = false;
      bool? result;
      final work = Future<void>.delayed(const Duration(seconds: 30), () => finished = true);
      unawaited(waitWithinBudget(work, startupNetworkBudget).then((value) => result = value));
      await tester.pump(startupNetworkBudget + const Duration(milliseconds: 10));
      expect(result, isFalse);
      expect(finished, isFalse);
      await tester.pump(const Duration(seconds: 30));
      expect(finished, isTrue, reason: 'the check is not cancelled');
    });

    test('failed network work never blocks or throws into startup', () async {
      expect(await waitWithinBudget(Future<void>.error(StateError('offline')), const Duration(seconds: 1)), isTrue);
    });
  });

  group('post-login destinations', () {
    test('only trusted workspace routes are returned to', () {
      expect(EntryState.safeReturn('/settings', null), (name: '/settings', arguments: null));
      expect(EntryState.safeReturn('/progress', 2), (name: '/progress', arguments: 2));
      expect(EntryState.safeReturn('/progress', 'x'), (name: '/progress', arguments: null));
      for (final unsafe in ['/login', '/register', '/welcome', '/onboarding', '/lesson', '/lesson-result',
          '/flashcards-review', 'https://evil.example', '//evil.example', '/settings/../admin', '', null]) {
        expect(EntryState.safeReturn(unsafe, null), isNull, reason: '$unsafe');
      }
    });

    testWidgets('signing in from a guarded route returns there once, then the guard admits the account',
        (tester) async {
      final routes = AppRoutes.getRoutes();
      await http.runWithClient(() async {
        await tester.pumpWidget(MaterialApp(
          builder: (context, child) => MediaQuery(
            data: MediaQuery.of(context).copyWith(disableAnimations: true),
            child: child!,
          ),
          initialRoute: AppRoutes.settings,
          routes: {
            AppRoutes.settings: (context) => AuthService().isLoggedIn
                ? const Text('settings-for-account')
                : routes[AppRoutes.settings]!(context),
            AppRoutes.home: (_) => const Text('home'),
          },
        ));
        expect(find.byType(LoginScreen), findsOneWidget);
        await tester.enterText(find.byType(TextField).at(0), 'learner@example.test');
        await tester.enterText(find.byType(TextField).at(1), 'fixture-secret');
        await tester.tap(find.byKey(const Key('auth-submit')));
        await tester.pumpAndSettle();
      }, () => MockClient((request) async {
            if (request.url.path.endsWith('/auth/login')) return http.Response(jsonEncode(_session(false)), 201);
            return http.Response('{}', 404);
          }));
      expect(find.text('settings-for-account'), findsOneWidget);
      expect(find.byType(LoginScreen), findsNothing);
    });

    testWidgets('a direct sign-in falls back to Home', (tester) async {
      await http.runWithClient(() async {
        await tester.pumpWidget(MaterialApp(
          builder: (context, child) => MediaQuery(
            data: MediaQuery.of(context).copyWith(disableAnimations: true),
            child: child!,
          ),
          home: const LoginScreen(returnTo: RouteSettings(name: 'https://evil.example')),
          routes: {AppRoutes.home: (_) => const Text('home')},
        ));
        await tester.enterText(find.byType(TextField).at(0), 'learner@example.test');
        await tester.enterText(find.byType(TextField).at(1), 'fixture-secret');
        await tester.tap(find.byKey(const Key('auth-submit')));
        await tester.pumpAndSettle();
      }, () => MockClient((request) async {
            if (request.url.path.endsWith('/auth/login')) return http.Response(jsonEncode(_session(false)), 201);
            return http.Response('{}', 404);
          }));
      expect(find.text('home'), findsOneWidget);
    });
  });

  group('compact welcome', () {
    for (final size in const [Size(320, 568), Size(360, 640), Size(390, 844), Size(430, 932)]) {
      testWidgets('all three actions are visible without scrolling at ${size.width.toInt()}x${size.height.toInt()}',
          (tester) async {
        tester.view.physicalSize = size;
        tester.view.devicePixelRatio = 1;
        addTearDown(tester.view.reset);
        await tester.pumpWidget(_app(const WelcomeScreen()));
        await tester.pump();
        expect(tester.takeException(), isNull);
        for (final key in ['welcome-get-started', 'welcome-sign-in', 'welcome-guest']) {
          final rect = tester.getRect(find.byKey(Key(key)));
          if (size.height >= 640) {
            expect(rect.bottom, lessThanOrEqualTo(size.height), reason: '$key at $size');
          }
          expect(rect.height, greaterThanOrEqualTo(44), reason: 'touch target for $key');
        }
      });
    }

    testWidgets('large text still reaches every action by scrolling', (tester) async {
      tester.view.physicalSize = const Size(360, 640);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      await tester.pumpWidget(MaterialApp(
        builder: (context, child) => MediaQuery(
          data: MediaQuery.of(context).copyWith(disableAnimations: true, textScaler: const TextScaler.linear(2)),
          child: child!,
        ),
        home: const WelcomeScreen(),
      ));
      await tester.pump();
      expect(tester.takeException(), isNull);
      await tester.ensureVisible(find.byKey(const Key('welcome-guest')));
      expect(find.byKey(const Key('welcome-guest')).hitTestable(), findsOneWidget);
    });
  });

  testWidgets('unknown deep links fall back to Welcome when signed out, without a routing error', (tester) async {
    await tester.pumpWidget(MaterialApp(
      routes: AppRoutes.getRoutes(),
      initialRoute: '/definitely-not-a-route',
      onUnknownRoute: AppRoutes.unknown,
      onGenerateInitialRoutes: AppRoutes.initialRoutes,
    ));
    await tester.pump(const Duration(milliseconds: 500));
    expect(find.byType(WelcomeScreen), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
}
