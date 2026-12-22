import 'widgets/client_compatibility_boundary.dart';
import 'package:flutter/material.dart';
import 'core/theme/app_theme.dart';
import 'core/localization/language_service.dart';
import 'core/routes/app_routes.dart';
import 'services/auth_service.dart';
import 'services/theme_service.dart';
import 'services/sound_service.dart';

class LinguaAIApp extends StatefulWidget {
  const LinguaAIApp({super.key});

  @override
  State<LinguaAIApp> createState() => _LinguaAIAppState();
}

class _LinguaAIAppState extends State<LinguaAIApp> {
  final _navigatorKey = GlobalKey<NavigatorState>();

  @override
  Widget build(BuildContext context) {
    final auth = AuthService();
    final String initial = (auth.isLoggedIn || auth.isGuest)
        ? AppRoutes.home
        : AppRoutes.welcome;
    final themeService = ThemeService();

    return ListenableBuilder(
      listenable: Listenable.merge([
        themeService,
        SoundService(),
        LanguageService(),
      ]),
      builder: (context, _) {
        return MaterialApp(
          title: 'Lugani',
          navigatorKey: _navigatorKey,
          debugShowCheckedModeBanner: false,
          theme: AppTheme.lightTheme,
          darkTheme: AppTheme.darkTheme,
          themeMode: themeService.mode,
          themeAnimationDuration: SoundService().reducedMotion
              ? Duration.zero
              : kThemeAnimationDuration,
          builder: (context, child) {
            final media = MediaQuery.of(context);
            return MediaQuery(
              data: media.copyWith(
                disableAnimations:
                    media.disableAnimations || SoundService().reducedMotion,
              ),
              child: Directionality(
                textDirection: LanguageService().currentLanguage == 'ar'
                    ? TextDirection.rtl
                    : TextDirection.ltr,
                child: ClientCompatibilityBoundary(
                  navigatorKey: _navigatorKey,
                  child: child ?? const SizedBox.shrink(),
                ),
              ),
            );
          },
          initialRoute: initial,
          routes: AppRoutes.getRoutes(),
          onUnknownRoute: AppRoutes.unknown,
          onGenerateInitialRoutes: AppRoutes.initialRoutes,
        );
      },
    );
  }
}
