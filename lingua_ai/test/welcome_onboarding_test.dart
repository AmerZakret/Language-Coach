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
import 'package:lingua_ai/models/lesson.dart';
import 'package:lingua_ai/screens/auth/login_screen.dart';
import 'package:lingua_ai/screens/welcome/account_invitation.dart';
import 'package:lingua_ai/screens/welcome/entry_flow.dart';
import 'package:lingua_ai/screens/welcome/onboarding_screen.dart';
import 'package:lingua_ai/screens/welcome/welcome_art.dart';
import 'package:lingua_ai/screens/welcome/welcome_copy.dart';
import 'package:lingua_ai/screens/welcome/welcome_screen.dart';
import 'package:lingua_ai/services/auth_api_service.dart';
import 'package:lingua_ai/services/auth_service.dart';
import 'package:lingua_ai/services/entry_state.dart';
import 'package:lingua_ai/services/progress_service.dart';
import 'package:lingua_ai/services/sound_service.dart';
import 'package:lingua_ai/services/theme_service.dart';

const _guestId = '507f1f77bcf86cd799439011';

Lesson _lesson(String id, String level) => Lesson.fromJson({
      'id': id,
      'targetLanguage': 'es',
      'title': 'Lesson $id',
      'description': '',
      'category': 'basics',
      'difficulty': level,
      'level': level,
      'duration': 5,
      'xpReward': 10,
      'questions': const [],
    });

Widget _app(Widget home, {bool reduceMotion = false, Map<String, WidgetBuilder>? routes}) => MaterialApp(
      routes: routes ?? const {},
      builder: (context, child) => MediaQuery(
        data: MediaQuery.of(context).copyWith(disableAnimations: reduceMotion),
        child: child!,
      ),
      home: home,
    );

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

  group('authentication input and errors', () {
    test('registration mirrors backend limits; login adds no account hints', () {
      // Only the length of the typed input matters; fields and copy keys are checked exactly.
      void check(AuthMode mode, String name, String email, int length, List<String> fields, List<String> copyKeys) {
        final typed = 'x' * length;
        final errors = validateAuthInput(mode, name: name, email: email, password: typed);
        expect(errors.keys, fields);
        expect(errors.values, copyKeys);
      }

      check(AuthMode.login, '', 'a@b.co', 3, [], []);
      check(AuthMode.login, '', '', 0, ['email', 'password'], ['emailInvalid', 'passwordRequired']);
      check(AuthMode.register, ' ', 'a@b.co', 5, ['name', 'password'], ['nameRequired', 'passwordShort']);
      check(AuthMode.register, 'n' * 101, 'a@b.co', 129, ['name', 'password'], ['nameTooLong', 'passwordLong']);
      check(AuthMode.register, 'Çağla', 'a@b.co', 6, [], []);
    });

    test('failures map to fixed copy keys and never raw server text', () {
      expect(authErrorKey(AuthMode.login, const AuthRequestException(401, 'Invalid credentials')), 'invalidCredentials');
      expect(authErrorKey(AuthMode.login, const AuthRequestException(400, 'email must be an email')), 'invalidCredentials');
      expect(authErrorKey(AuthMode.register, const AuthRequestException(409, 'Email already registered')), 'emailTaken');
      expect(authErrorKey(AuthMode.register, const AuthRequestException(400, 'reserved for guest sessions')), 'emailReserved');
      expect(authErrorKey(AuthMode.register, const AuthRequestException(400, 'password too short')), 'fixFields');
      expect(authErrorKey(AuthMode.login, const AuthRequestException(429, 'Too many')), 'rateLimited');
      expect(authErrorKey(AuthMode.login, http.ClientException('private diagnostics')), 'network');
      expect(authErrorKey(AuthMode.login, TimeoutException('slow')), 'network');
      expect(authErrorKey(AuthMode.register, const FormatException('incomplete authentication session')), 'server');
    });

    test('auth API keeps the status code for rejected requests', () async {
      await http.runWithClient(() async {
        await expectLater(
          AuthApiService().login('a@b.co', 'secret'),
          throwsA(isA<AuthRequestException>().having((e) => e.statusCode, 'status', 429)),
        );
      }, () => MockClient((_) async => http.Response(jsonEncode({'message': 'Too many requests'}), 429)));
    });

    test('English and Turkish copy share keys and placeholders', () async {
      for (final key in welcomeCopyKeys) {
        LanguageService().changeLanguage('en');
        final en = welcomeCopy(key);
        LanguageService().changeLanguage('tr');
        final tr = welcomeCopy(key);
        Set<String> holes(String text) => RegExp(r'\{\w+\}').allMatches(text).map((m) => m[0]!).toSet();
        expect(holes(en), holes(tr), reason: key);
        expect(tr, isNotEmpty, reason: key);
      }
      expect(welcomeCopy('stepOf', {'n': 1, 'total': 3}), 'Adım 1 / 3');
      LanguageService().changeLanguage('en');
      expect(welcomeCopy('inviteBody'), contains("aren't moved to an account automatically"));
    });
  });

  group('entry state', () {
    test('drafts hold only step, path and a supported language', () {
      final encoded = EntryState.encodeDraft(
          const OnboardingDraft(step: OnboardingStep.feedback, path: EntryPath.setup, language: 'es'));
      expect((jsonDecode(encoded) as Map).keys.toSet(), {'step', 'path', 'language'});
      final draft = EntryState.parseDraft(encoded)!;
      expect([draft.step, draft.path, draft.language], [OnboardingStep.feedback, EntryPath.setup, 'es']);
      expect(EntryState.parseDraft('{"step":"admin"}'), isNull);
      expect(EntryState.parseDraft('{not json'), isNull);
      expect(EntryState.parseDraft('{"step":"ready","path":"x","language":"klingon"}')?.language, isNull);
      expect(EntryState.steps[EntryPath.guest], [OnboardingStep.language]);
    });

    test('first lesson follows existing lock rules', () {
      expect(EntryState.firstAvailableLesson([_lesson('later', 'Elementary'), _lesson('first', 'Beginner')])?.id, 'first');
      expect(EntryState.firstAvailableLesson(const []), isNull);
    });

    test('invitation dismissal is scoped to one guest owner', () async {
      await EntryState.dismissInvitation('guest_a');
      expect(await EntryState.invitationDismissed('guest_a'), isTrue);
      expect(await EntryState.invitationDismissed('guest_b'), isFalse);
    });
  });

  group('artwork', () {
    test('every scene parses into drawable shapes', () {
      for (final id in ['cafe', 'speaking', 'vocabulary', 'journey', 'ready']) {
        final shapes = sceneShapes(id);
        expect(shapes, isNotEmpty);
        for (final shape in shapes) {
          if (shape.geometry.path != null) expect(shape.geometry.path!.getBounds().isFinite, isTrue);
        }
      }
      expect(welcomeSceneCount, 4);
      expect(parseSvgPath('M0 0 H10 V10 L0 10 C1 2 3 4 5 6 Z').getBounds(), const Rect.fromLTWH(0, 0, 10, 10));
    });

    testWidgets('scenes rotate on a timer, pause on request and offer manual choice', (tester) async {
      await tester.pumpWidget(_app(const SizedBox(width: 400, height: 340, child: WelcomeArt())));
      final state = tester.state<WelcomeArtState>(find.byType(WelcomeArt));
      expect(state.index, 0);
      expect(state.rotating, isTrue);
      await tester.pump(sceneInterval + const Duration(milliseconds: 50));
      expect(state.index, 1);
      await tester.tap(find.byTooltip(welcomeCopy('pauseArt')));
      await tester.pump();
      expect(state.paused, isTrue);
      await tester.pump(sceneInterval * 2);
      expect(state.index, 1, reason: 'paused art never advances');
      await tester.tap(find.bySemanticsLabel(welcomeCopy('showScene', {'n': 4, 'total': 4})));
      await tester.pump(const Duration(seconds: 1));
      expect(state.index, 3);
      state.didChangeAppLifecycleState(AppLifecycleState.paused);
      expect(state.rotating, isFalse, reason: 'background apps do not animate');
    });

    testWidgets('reduced motion keeps one still scene with manual navigation only', (tester) async {
      await tester.pumpWidget(_app(const SizedBox(width: 400, height: 340, child: WelcomeArt()), reduceMotion: true));
      final state = tester.state<WelcomeArtState>(find.byType(WelcomeArt));
      expect(state.rotating, isFalse);
      expect(find.byTooltip(welcomeCopy('pauseArt')), findsNothing);
      await tester.pump(sceneInterval * 2);
      expect(state.index, 0);
      await tester.tap(find.bySemanticsLabel(welcomeCopy('showScene', {'n': 2, 'total': 4})));
      await tester.pump();
      expect(state.index, 1);
    });
  });

  group('welcome and onboarding', () {
    for (final size in const [Size(360, 640), Size(390, 844), Size(820, 1180), Size(1280, 800)]) {
      testWidgets('welcome shows all three actions without overflow at ${size.width.toInt()}', (tester) async {
        tester.view.physicalSize = size;
        tester.view.devicePixelRatio = 1;
        addTearDown(tester.view.reset);
        await tester.pumpWidget(_app(const WelcomeScreen(), reduceMotion: true));
        await tester.pump();
        expect(tester.takeException(), isNull);
        for (final key in ['welcome-get-started', 'welcome-sign-in', 'welcome-guest']) {
          await tester.ensureVisible(find.byKey(Key(key)));
          expect(find.byKey(Key(key)), findsOneWidget);
        }
        expect(find.text(welcomeCopy('welcomeTitle')), findsOneWidget);
      });
    }

    testWidgets('setup needs a language, preserves choices and goes back a step', (tester) async {
      tester.view.physicalSize = const Size(390, 844);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      await tester.pumpWidget(_app(Builder(
        builder: (context) => TextButton(
          onPressed: () => Navigator.of(context).push(MaterialPageRoute(
            settings: const RouteSettings(arguments: OnboardingArguments(path: EntryPath.setup)),
            builder: (_) => OnboardingScreen(lessonLoader: (_) async => [_lesson('es_1', 'Beginner')]),
          )),
          child: const Text('open'),
        ),
      ), reduceMotion: true));
      await tester.tap(find.text('open'));
      await tester.pumpAndSettle();
      expect(find.text(welcomeCopy('stepOf', {'n': 1, 'total': 3})), findsOneWidget);
      await tester.tap(find.byKey(const Key('onboarding-continue')));
      await tester.pump();
      expect(find.text(welcomeCopy('languageRequired')), findsOneWidget);

      await tester.tap(find.byKey(const Key('language-es')));
      await tester.pump();
      await tester.tap(find.byKey(const Key('onboarding-continue')));
      await tester.pumpAndSettle();
      expect(find.text(welcomeCopy('feedbackTitle')), findsOneWidget);
      expect(TargetLanguageService().currentLanguage, 'es');
      expect(LanguageService().currentLanguage, 'en', reason: 'interface language is independent');
      final draft = await EntryState.readDraft();
      expect([draft?.step, draft?.language], [OnboardingStep.feedback, 'es']);

      await tester.tap(find.byTooltip(welcomeCopy('back')));
      await tester.pumpAndSettle();
      expect(tester.getSemantics(find.byKey(const Key('language-es'))), isSemantics(isChecked: true),
          reason: 'choice is preserved');

      await tester.tap(find.byKey(const Key('onboarding-continue')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('onboarding-continue')));
      await tester.pumpAndSettle();
      expect(find.text(welcomeCopy('readyTitle')), findsOneWidget);
      expect(find.textContaining('Lesson es_1'), findsOneWidget);
      expect(find.text(welcomeCopy('startLesson')), findsOneWidget);
    });

    test('guest start creates one session even when tapped repeatedly', () async {
      var calls = 0;
      final gate = Completer<void>();
      await http.runWithClient(() async {
        final first = GuestEntry.start();
        final second = GuestEntry.start();
        gate.complete();
        expect(await Future.wait([first, second]), [true, true]);
        expect(await GuestEntry.start(), isTrue, reason: 'an existing guest is reused');
      }, () => MockClient((request) async {
            calls++;
            await gate.future;
            return http.Response(jsonEncode({
              'access_token': 'test-guest-token',
              'user': {'id': _guestId, 'name': 'Guest', 'email': 'guest-$_guestId@guest.lingua.local', 'isGuest': true, 'targetLanguage': 'en'},
            }), 201);
          }));
      expect(calls, 1);
      expect(AuthService().isGuest, isTrue);
      expect(AuthService().currentUserId, _guestId);
    });

    test('guest start falls back to the existing device-only guest offline', () async {
      await http.runWithClient(() async {
        expect(await GuestEntry.start(), isTrue);
      }, () => MockClient((_) async => throw http.ClientException('offline')));
      expect(AuthService().isGuest, isTrue);
      expect(AuthService().localStorageNamespace, 'local_guest');
    });
  });

  group('sign in', () {
    testWidgets('password can be revealed and invalid input sends nothing', (tester) async {
      var requests = 0;
      await http.runWithClient(() async {
        await tester.pumpWidget(_app(const LoginScreen(), reduceMotion: true));
        final password = find.byType(TextField).at(1);
        expect(tester.widget<TextField>(password).obscureText, isTrue);
        await tester.tap(find.byTooltip(welcomeCopy('showPassword')));
        await tester.pump();
        expect(tester.widget<TextField>(password).obscureText, isFalse);
        await tester.tap(find.byKey(const Key('auth-submit')));
        await tester.pump();
        expect(find.text(welcomeCopy('emailInvalid')), findsOneWidget);
      }, () => MockClient((_) async {
            requests++;
            return http.Response('{}', 500);
          }));
      expect(requests, 0);
    });

    testWidgets('wrong credentials show one fixed message and keep the user signed out', (tester) async {
      var requests = 0;
      final release = Completer<void>();
      await http.runWithClient(() async {
        await tester.pumpWidget(_app(const LoginScreen(), reduceMotion: true));
        await tester.enterText(find.byType(TextField).at(0), 'learner@example.test');
        await tester.enterText(find.byType(TextField).at(1), 'wrong-fixture');
        // Second submit (keyboard Done) while the first request is in flight.
        await tester.tap(find.byKey(const Key('auth-submit')));
        await tester.testTextInput.receiveAction(TextInputAction.done);
        release.complete();
        await tester.pumpAndSettle();
      }, () => MockClient((request) async {
            if (!request.url.path.endsWith('/auth/login')) return http.Response('{}', 404);
            requests++;
            await release.future;
            return http.Response(jsonEncode({'message': 'Invalid credentials', 'statusCode': 401}), 401);
          }));
      expect(requests, 1, reason: 'duplicate submissions are ignored');
      expect(find.text(welcomeCopy('invalidCredentials')), findsOneWidget);
      expect(find.text('Invalid credentials'), findsNothing);
      expect(AuthService().isLoggedIn, isFalse);
    });
  });

  group('routing', () {
    testWidgets('entry routes send existing sessions straight to Home', (tester) async {
      await AuthService().setGuestSession(
          token: _guestId, id: _guestId, email: 'guest-$_guestId@guest.lingua.local', name: 'Guest');
      final routes = AppRoutes.getRoutes();
      for (final name in [AppRoutes.welcome, AppRoutes.onboarding, AppRoutes.login, AppRoutes.register]) {
        late Widget built;
        await tester.pumpWidget(_app(Builder(builder: (context) {
          built = routes[name]!(context);
          return const SizedBox();
        })));
        expect(built, isNot(isA<WelcomeScreen>()), reason: name);
        expect(built, isNot(isA<OnboardingScreen>()), reason: name);
        expect(built, isNot(isA<LoginScreen>()), reason: name);
      }
    });

    testWidgets('signed-out visitors see entry screens and protected routes stay guarded', (tester) async {
      final routes = AppRoutes.getRoutes();
      late Widget welcome, progress;
      await tester.pumpWidget(_app(Builder(builder: (context) {
        welcome = routes[AppRoutes.welcome]!(context);
        progress = routes[AppRoutes.lesson]!(context);
        return const SizedBox();
      })));
      expect(welcome, isA<WelcomeScreen>());
      expect(progress, isA<LoginScreen>());
    });
  });

  group('account invitation', () {
    testWidgets('registered members never see it', (tester) async {
      await AuthService().setBackendSession(name: 'A', email: 'a@example.test', token: _guestId, id: _guestId);
      await tester.pumpWidget(_app(const Scaffold(body: AccountInvitation())));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('account-invitation')), findsNothing);
    });

    testWidgets('pending guest work blocks leaving; dismissal is remembered', (tester) async {
      await AuthService().setGuestSession(
          token: _guestId, id: _guestId, email: 'guest-$_guestId@guest.lingua.local', name: 'Guest');
      await tester.pumpWidget(_app(Scaffold(body: AccountInvitation(pendingCount: () async => 2)), reduceMotion: true));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('account-invitation')), findsOneWidget);
      await tester.tap(find.text(welcomeCopy('createAccount')));
      await tester.pumpAndSettle();
      expect(find.text(welcomeCopy('leavePending')), findsOneWidget);
      expect(find.byKey(const Key('invite-confirm-leave')), findsNothing);
      await tester.tap(find.text(welcomeCopy('stayGuest')));
      await tester.pumpAndSettle();
      expect(AuthService().isGuest, isTrue);

      await tester.tap(find.byKey(const Key('invite-dismiss')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('account-invitation')), findsNothing);
      expect(await EntryState.invitationDismissed('guest_$_guestId'), isTrue);
    });
  });
}
