import 'package:flutter/material.dart';
import '../../core/localization/language_service.dart';
import '../../core/routes/app_routes.dart';
import '../../core/theme/app_theme.dart';
import '../../models/lesson.dart';
import '../../widgets/lesson_text.dart';

class LessonResultScreen extends StatelessWidget {
  const LessonResultScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final args = ModalRoute.of(context)?.settings.arguments;
    final data = args is Map<String, dynamic>
        ? args
        : const <String, dynamic>{};
    final score = data['score'] ?? 0;
    final total = data['total'] ?? 0;
    final lesson = data['lesson'];
    final lang = LanguageService();
    return Scaffold(
      appBar: AppBar(title: Text(lang.getString('lessons'))),
      body: SafeArea(
        child: Align(
          alignment: Alignment.topCenter,
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 620),
            child: ListView(
              padding: const EdgeInsets.all(22),
              children: [
                Align(
                  alignment: AlignmentDirectional.centerStart,
                  child: Icon(
                    Icons.check_circle_outline,
                    color: AppTheme.success,
                    size: 40,
                  ),
                ),
                const SizedBox(height: 12),
                Semantics(
                  header: true,
                  child: Text(
                    lang.getString('lesson_completed'),
                    style: AppTheme.editorial(34),
                  ),
                ),
                if (lesson is Lesson) ...[
                  const SizedBox(height: 8),
                  Text(
                    lesson.title,
                    textDirection: lessonTextDirection(lesson.title),
                  ),
                ],
                const SizedBox(height: 8),
                Text('${lang.getString('practice_score')} $score/$total'),
                if (data['pending'] == true)
                  Semantics(liveRegion: true, child: Text(lang.getString('completion_pending'))),
                const SizedBox(height: 20),
                FilledButton(
                  onPressed: () => Navigator.pushNamedAndRemoveUntil(
                    context,
                    AppRoutes.home,
                    (_) => false,
                  ),
                  child: Text(lang.getString('continue')),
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
              ],
            ),
          ),
        ),
      ),
    );
  }
}
