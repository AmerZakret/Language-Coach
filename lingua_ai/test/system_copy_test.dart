import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:lingua_ai/core/localization/language_service.dart';
import 'package:lingua_ai/core/localization/system_copy.dart';
import 'package:lingua_ai/core/theme/app_theme.dart';
import 'package:lingua_ai/services/data_timeline.dart';
import 'package:lingua_ai/services/theme_service.dart';
import 'package:lingua_ai/widgets/client_compatibility_boundary.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    await ThemeService().init();
    await LanguageService().init();
  });

  test('every system string has distinct English and Turkish copy', () async {
    LanguageService().changeLanguage('en');
    final english = {for (final key in systemCopyKeys) key: systemCopy(key)};
    LanguageService().changeLanguage('tr');
    for (final key in systemCopyKeys) {
      expect(systemCopy(key), isNotEmpty, reason: key);
      expect(systemCopy(key), isNot(english[key]), reason: key);
    }
    LanguageService().changeLanguage('en');
  });

  testWidgets('recovery banner follows the interface language without internal IDs', (tester) async {
    LanguageService().changeLanguage('tr');
    addTearDown(() { LanguageService().changeLanguage('en'); });
    DataTimeline().unavailable();
    addTearDown(() => DataTimeline().resetForTesting());
    await tester.pumpWidget(MaterialApp(
      theme: AppTheme.lightTheme,
      home: const ClientCompatibilityBoundary(child: Scaffold(body: Text('Workspace'))),
    ));
    expect(find.text(systemCopy('historyReconcile')), findsOneWidget);
    expect(find.text(systemCopy('reviewSaved')), findsOneWidget);
    expect(find.textContaining('reconciliation'), findsNothing);
    expect(find.textContaining('History:'), findsNothing);
  });
}
