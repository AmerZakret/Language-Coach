import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:lingua_ai/services/auth_service.dart';
import 'package:lingua_ai/services/data_timeline.dart';
import 'package:lingua_ai/services/learning_api.dart';
import 'package:lingua_ai/screens/lessons/managed_attempt_screen.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test(
    'protected learning metadata is cached by owner, language and timeline',
    () async {
      SharedPreferences.setMockInitialValues({});
      await AuthService().init();
      DataTimeline().resetForTesting(
        confirmed: '11111111-1111-4111-8111-111111111111',
      );
      Future<void> signIn(String name, String id) =>
          AuthService().setBackendSession(
            name: name,
            email: '$name@example.invalid',
            token: id,
            id: id,
          );
      const firstLearner = '000000000000000000000001';
      await signIn('first', firstLearner);
      final api = LearningApi();
      final fixture = [
        {'id': 'course', 'units': [], 'enrolled': true},
      ];
      final result = await http.runWithClient(
        () => api.catalog('en'),
        () => MockClient((request) async {
          expect(request.url.path, '/progress/learning/courses');
          expect(request.url.queryParameters['targetLanguage'], 'en');
          expect(request.headers['authorization'], 'Bearer $firstLearner');
          return http.Response(jsonEncode(fixture), 200);
        }),
      );
      expect(result, fixture);
      expect(await api.catalog('en', offline: true), fixture);
      expect(await api.catalog('ar', offline: true), isEmpty);
      await signIn('second', '000000000000000000000002');
      expect(await api.catalog('en', offline: true), isEmpty);
      expect(await LearningApi().catalog('en', offline: true), isEmpty);
      await signIn('first', firstLearner);
      DataTimeline().resetForTesting(
        confirmed: '22222222-2222-4222-8222-222222222222',
      );
      expect(await LearningApi().catalog('en', offline: true), isEmpty);
    },
  );

  test(
    'assessment display keeps a below-threshold fractional score below 80%',
    () {
      expect(learningScore(7999), '79.99%');
      expect(learningScore(8000), '80%');
    },
  );

  testWidgets('a cold lesson route returns to the catalog for server resume', (
    tester,
  ) async {
    await tester.pumpWidget(
      MaterialApp(
        home: const ManagedAttemptScreen(),
        routes: {
          '/lessons': (_) => const Scaffold(body: Text('Fixture catalog')),
        },
      ),
    );
    expect(find.widgetWithText(FilledButton, 'Lessons'), findsOneWidget);
    await tester.tap(find.widgetWithText(FilledButton, 'Lessons'));
    await tester.pumpAndSettle();
    expect(find.text('Fixture catalog'), findsOneWidget);
  });
}
