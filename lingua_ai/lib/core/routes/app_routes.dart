import 'package:flutter/material.dart';

import '../../screens/auth/login_screen.dart';
import '../../screens/auth/register_screen.dart';
import '../../screens/home/home_screen.dart';
import '../../screens/home/practice_screen.dart';
import '../../screens/lessons/lesson_screen.dart';
import '../../screens/lessons/lesson_result_screen.dart';
import '../../screens/lessons/managed_attempt_screen.dart';
import '../../screens/coach/ai_coach_screen.dart';
import '../../screens/profile/profile_screen.dart';
import '../../screens/profile/settings_screen.dart';
import '../../screens/writing/writing_practice_screen.dart';
import '../../screens/flashcards/flashcard_review_screen.dart';
import '../../screens/flashcards/flashcards_screen.dart';
import '../../screens/pronunciation/pronunciation_practice_screen.dart';
import '../../screens/community/community_screen.dart';
import '../../screens/progress/progress_screen.dart';
import '../../services/auth_service.dart';
import '../../screens/welcome/onboarding_screen.dart';
import '../../screens/welcome/welcome_screen.dart';
import '../../widgets/bottom_nav_bar.dart';

class AppRoutes {
  static const String welcome = '/welcome';
  static const String onboarding = '/onboarding';
  static const String login = '/login';
  static const String register = '/register';
  static const String home = '/home';
  static const String lessons = '/lessons';
  static const String practice = '/practice';
  static const String lesson = '/lesson';
  static const String lessonResult = '/lesson-result';
  static const String managedLearning = '/learning-attempt';
  static const String aiCoach = '/ai-coach';
  static const String profile = '/profile';
  static const String settings = '/settings';
  static const String writing = '/writing';
  static const String flashcards = '/flashcards';
  static const String flashcardsReview = '/flashcards-review';
  static const String pronunciationPractice = '/pronunciation-practice';
  static const String community = '/community';
  static const String progress = '/progress';

  static WidgetBuilder _signedIn(Widget screen, {bool workspace = false}) =>
      (context) {
        final auth = AuthService();
        if (!auth.isLoggedIn && !auth.isGuest) {
          // Remember where the learner was going; LoginScreen validates it.
          return LoginScreen(returnTo: ModalRoute.of(context)?.settings);
        }
        return workspace ? LuganiWideShell(child: screen) : screen;
      };

  /// Entry screens are for signed-out visitors; an existing account or guest
  /// session goes straight to Home instead of repeating setup.
  static WidgetBuilder _signedOut(Widget screen) => (context) {
        final auth = AuthService();
        if (auth.isLoggedIn || auth.isGuest) {
          return const LuganiWideShell(child: HomeScreen());
        }
        return screen;
      };

  /// Unknown or mistyped deep links never show a routing error: signed-in
  /// learners land on Home, visitors on the welcome screen (web `*` parity).
  static Route<void> unknown(RouteSettings settings) => MaterialPageRoute<void>(
        settings: const RouteSettings(name: AppRoutes.home),
        builder: (context) {
          final auth = AuthService();
          return auth.isLoggedIn || auth.isGuest
              ? const LuganiWideShell(child: HomeScreen())
              : const WelcomeScreen();
        },
      );

  /// Resolves the launch route (on web, the URL) through the same guards; an
  /// unknown name opens the safe fallback instead of a debug routing error.
  static List<Route<dynamic>> initialRoutes(String name) {
    final builder = getRoutes()[name];
    if (builder == null) return [unknown(RouteSettings(name: name))];
    return [MaterialPageRoute<void>(settings: RouteSettings(name: name), builder: builder)];
  }

  static Map<String, WidgetBuilder> getRoutes() {
    return {
      welcome: _signedOut(const WelcomeScreen()),
      onboarding: _signedOut(const OnboardingScreen()),
      login: _signedOut(const LoginScreen()),
      register: _signedOut(const RegisterScreen()),
      home: _signedIn(const HomeScreen(), workspace: true),
      lessons: _signedIn(const HomeScreen(catalog: true), workspace: true),
      practice: _signedIn(const PracticeScreen(), workspace: true),
      lesson: _signedIn(const LessonScreen()),
      lessonResult: _signedIn(const LessonResultScreen()),
      managedLearning: _signedIn(const ManagedAttemptScreen()),
      aiCoach: _signedIn(const AiCoachScreen(), workspace: true),
      profile: _signedIn(const ProfileScreen(), workspace: true),
      settings: _signedIn(const SettingsScreen(), workspace: true),
      writing: _signedIn(const WritingPracticeScreen(), workspace: true),
      flashcards: _signedIn(const FlashcardsScreen(), workspace: true),
      flashcardsReview: _signedIn(const FlashcardReviewScreen()),
      pronunciationPractice: _signedIn(const PronunciationPracticeScreen()),
      community: _signedIn(const CommunityScreen(), workspace: true),
      progress: (context) => _signedIn(
        ProgressScreen(initialTab: ModalRoute.of(context)?.settings.arguments == 2 ? 2 : 0),
        workspace: true,
      )(context),
    };
  }
}
