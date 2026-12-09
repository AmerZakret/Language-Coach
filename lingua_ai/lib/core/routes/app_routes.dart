import 'package:flutter/material.dart';

import '../../screens/auth/login_screen.dart';
import '../../screens/auth/register_screen.dart';
import '../../screens/home/home_screen.dart';
import '../../screens/home/practice_screen.dart';
import '../../screens/lessons/lesson_screen.dart';
import '../../screens/lessons/lesson_result_screen.dart';
import '../../screens/coach/ai_coach_screen.dart';
import '../../screens/profile/profile_screen.dart';
import '../../screens/writing/writing_practice_screen.dart';
import '../../screens/flashcards/flashcard_review_screen.dart';
import '../../screens/flashcards/flashcards_screen.dart';
import '../../screens/pronunciation/pronunciation_practice_screen.dart';
import '../../screens/community/community_screen.dart';
import '../../services/auth_service.dart';

class AppRoutes {
  static const String login = '/login';
  static const String register = '/register';
  static const String home = '/home';
  static const String lessons = '/lessons';
  static const String practice = '/practice';
  static const String lesson = '/lesson';
  static const String lessonResult = '/lesson-result';
  static const String aiCoach = '/ai-coach';
  static const String profile = '/profile';
  static const String writing = '/writing';
  static const String flashcards = '/flashcards';
  static const String flashcardsReview = '/flashcards-review';
  static const String pronunciationPractice = '/pronunciation-practice';
  static const String community = '/community';

  static WidgetBuilder _signedIn(Widget screen) => (_) {
    final auth = AuthService();
    return auth.isLoggedIn || auth.isGuest ? screen : const LoginScreen();
  };

  static Map<String, WidgetBuilder> getRoutes() {
    return {
      login: (context) => const LoginScreen(),
      register: (context) => const RegisterScreen(),
      home: _signedIn(const HomeScreen()),
      lessons: _signedIn(const HomeScreen(catalog: true)),
      practice: _signedIn(const PracticeScreen()),
      lesson: _signedIn(const LessonScreen()),
      lessonResult: _signedIn(const LessonResultScreen()),
      aiCoach: _signedIn(const AiCoachScreen()),
      profile: _signedIn(const ProfileScreen()),
      writing: _signedIn(const WritingPracticeScreen()),
      flashcards: _signedIn(const FlashcardsScreen()),
      flashcardsReview: _signedIn(const FlashcardReviewScreen()),
      pronunciationPractice: _signedIn(const PronunciationPracticeScreen()),
      community: _signedIn(const CommunityScreen()),
    };
  }
}
