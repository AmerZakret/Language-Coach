import 'dart:convert';

import 'package:shared_preferences/shared_preferences.dart';

import '../core/localization/target_language.dart';
import '../models/lesson.dart';

/// Pre-session entry state. Holds only non-sensitive choices that already have
/// a device preference plus the onboarding position. Credentials, names and
/// emails are never written here.
enum EntryPath { setup, guest }

enum OnboardingStep { language, feedback, ready }

class OnboardingDraft {
  const OnboardingDraft({required this.step, required this.path, this.language});
  final OnboardingStep step;
  final EntryPath path;
  final String? language;
}

abstract final class EntryState {
  static const draftKey = 'lugani_onboarding_v1';
  static const invitationKey = 'lugani_account_invitation_dismissed_v1';
  static const targetLanguageKey = 'targetLanguage';

  static const learningLanguages = ['en', 'de', 'es', 'fr', 'ar'];
  static const steps = {
    EntryPath.setup: [OnboardingStep.language, OnboardingStep.feedback, OnboardingStep.ready],
    EntryPath.guest: [OnboardingStep.language],
  };

  static OnboardingDraft? parseDraft(String? raw) {
    if (raw == null) return null;
    try {
      final value = jsonDecode(raw);
      if (value is! Map<String, dynamic>) return null;
      final step = OnboardingStep.values.where((item) => item.name == value['step']).firstOrNull;
      if (step == null) return null;
      final path = value['path'] == 'guest' ? EntryPath.guest : EntryPath.setup;
      final language = TargetLanguage.tryCode(value['language'] as String?);
      return OnboardingDraft(step: step, path: path, language: language);
    } catch (_) {
      return null;
    }
  }

  static String encodeDraft(OnboardingDraft draft) => jsonEncode({
        'step': draft.step.name,
        'path': draft.path.name,
        if (draft.language != null) 'language': draft.language,
      });

  static Future<OnboardingDraft?> readDraft() async =>
      parseDraft((await SharedPreferences.getInstance()).getString(draftKey));

  static Future<void> writeDraft(OnboardingDraft draft) async =>
      (await SharedPreferences.getInstance()).setString(draftKey, encodeDraft(draft));

  static Future<void> clearDraft() async =>
      (await SharedPreferences.getInstance()).remove(draftKey);

  /// The device's explicit learning-language choice, if one was ever made.
  static Future<String?> storedLearningLanguage() async =>
      TargetLanguage.tryCode((await SharedPreferences.getInstance()).getString(targetLanguageKey));

  static Future<bool> invitationDismissed(String owner) async =>
      (await SharedPreferences.getInstance()).getString(invitationKey) == owner;

  static Future<void> dismissInvitation(String owner) async =>
      (await SharedPreferences.getInstance()).setString(invitationKey, owner);

  /// Workspace routes a learner may be returned to after signing in. Entry
  /// screens and argument-bound screens (lessons, results, reviews) are
  /// excluded, so a return can never loop or reopen another owner's work.
  static const returnableRoutes = {
    '/home', '/lessons', '/practice', '/ai-coach', '/profile', '/settings',
    '/writing', '/flashcards', '/pronunciation-practice', '/community', '/progress',
  };

  /// A trusted internal destination, or null for the Home fallback.
  static ({String name, Object? arguments})? safeReturn(String? name, Object? arguments) {
    if (name == null || !returnableRoutes.contains(name)) return null;
    // Only Progress takes an argument: the achievements tab index (2).
    if (name == '/progress' && arguments == 2) return (name: name, arguments: 2);
    return (name: name, arguments: null);
  }

  /// First lesson the existing lock rules allow for a new learner. The lesson
  /// screen checks eligibility again on entry.
  static Lesson? firstAvailableLesson(List<Lesson> lessons) {
    for (final lesson in lessons) {
      if (!isLessonLocked(lesson, lessons, const <String>{})) return lesson;
    }
    return null;
  }
}
