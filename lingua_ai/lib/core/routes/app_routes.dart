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
import '../../widgets/bottom_nav_bar.dart';

class AppRoutes {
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
      (_) {
        final auth = AuthService();
        if (!auth.isLoggedIn && !auth.isGuest) return const LoginScreen();
        return workspace ? LuganiWideShell(child: screen) : screen;
      };

  static Map<String, WidgetBuilder> getRoutes() {
    return {
      login: (context) => const LoginScreen(),
      register: (context) => const RegisterScreen(),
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
