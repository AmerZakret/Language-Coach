import 'package:flutter/material.dart';
import '../welcome/account_invitation.dart';
import '../../core/localization/language_service.dart';
import '../../core/routes/app_routes.dart';
import '../../core/theme/app_theme.dart';
import '../../core/theme/lugani_motion.dart';
import '../../core/theme/lugani_tokens.dart';
import '../../models/lesson.dart';
import '../../widgets/lesson_text.dart';
import '../../widgets/lugani_learning.dart';

class LessonResultScreen extends StatelessWidget {
  const LessonResultScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final args = ModalRoute.of(context)?.settings.arguments;
    final data = args is Map<String, dynamic>
        ? args
        : const <String, dynamic>{};
    final score = data['score'];
    final total = data['total'];
    final lesson = data['lesson'];
    final pending = data['pending'] == true;
    final lang = LanguageService();

    void leave(String route) =>
        Navigator.pushNamedAndRemoveUntil(context, route, (_) => false);

    return Scaffold(
      body: SafeArea(
        child: Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 610),
            child: ListView(
              padding: const EdgeInsets.all(LuganiTokens.space * 1.5),
              children: [
                LuganiEntrance(
                  duration: LuganiMotion.celebration,
                  child: Column(
                    children: [
                      Container(
                        width: 144,
                        height: 144,
                        alignment: Alignment.center,
                        decoration: BoxDecoration(
                          shape: BoxShape.circle,
                          color: AppTheme.successSurface,
                        ),
                        child: const LuganiArt('trophy', height: 120),
                      ),
                      const SizedBox(height: LuganiTokens.space),
                      Semantics(
                        header: true,
                        child: Text(
                          lang.getString(
                            pending
                                ? 'lesson_attempt_finished'
                                : 'lesson_completed',
                          ),
                          style: AppTheme.editorial(32),
                          textAlign: TextAlign.center,
                        ),
                      ),
                      if (lesson is Lesson) ...[
                        const SizedBox(height: 8),
                        Text(
                          lesson.title,
                          textAlign: TextAlign.center,
                          textDirection: lessonTextDirection(lesson.title),
                        ),
                      ],
                    ],
                  ),
                ),
                if (score is int && total is int && total > 0) ...[
                  const SizedBox(height: LuganiTokens.space),
                  const Divider(),
                  Padding(
                    padding: const EdgeInsets.symmetric(
                      vertical: LuganiTokens.space,
                    ),
                    child: Wrap(
                      runSpacing: LuganiTokens.space,
                      alignment: WrapAlignment.spaceEvenly,
                      spacing: LuganiTokens.space,
                      children: [
                        _metric(
                          lang.getString('lesson_accuracy'),
                          '${(100 * score / total).round()}%',
                        ),
                        _metric(
                          lang.getString('lesson_correct_count'),
                          '$score',
                        ),
                        _metric(
                          lang.getString('lesson_incorrect_count'),
                          '${total - score}',
                        ),
                      ],
                    ),
                  ),
                  const Divider(),
                ],
                if (pending)
                  Padding(
                    padding: const EdgeInsets.symmetric(
                      vertical: LuganiTokens.space,
                    ),
                    child: Semantics(
                      liveRegion: true,
                      child: Text(
                        lang.getString('completion_pending'),
                        textAlign: TextAlign.center,
                      ),
                    ),
                  ),
                const SizedBox(height: LuganiTokens.space),
                FilledButton(
                  onPressed: () => leave(AppRoutes.home),
                  child: Text(
                    lang.getString('lesson_keep_learning'),
                    textAlign: TextAlign.center,
                  ),
                ),
                OutlinedButton(
                  onPressed: () => leave(AppRoutes.lessons),
                  child: Text(
                    lang.getString('lessons'),
                    textAlign: TextAlign.center,
                  ),
                ),
                if (lesson is Lesson)
                  TextButton(
                    onPressed: () => Navigator.pushReplacementNamed(
                      context,
                      AppRoutes.lesson,
                      arguments: lesson,
                    ),
                    child: Text(lang.getString('retry_lesson')),
                  ),
                // Optional and dismissible; guests only. No completion logic here.
                const AccountInvitation(),
              ],
            ),
          ),
        ),
      ),
    );
  }

  Widget _metric(String label, String value) => Semantics(
    label: '$label $value',
    excludeSemantics: true,
    child: Column(
      children: [
        Text(value, style: AppTheme.editorial(24)),
        Text(label, style: TextStyle(color: AppTheme.textSecondary)),
      ],
    ),
  );
}
