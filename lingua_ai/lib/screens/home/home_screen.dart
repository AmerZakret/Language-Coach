import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';
import '../../core/localization/language_service.dart';
import '../../core/localization/target_language_service.dart';
import '../../core/routes/app_routes.dart';
import '../../core/theme/app_theme.dart';
import '../../models/lesson.dart';
import '../../services/auth_service.dart';
import '../../services/connectivity_service.dart';
import '../../services/data_timeline.dart';
import '../../services/lesson_api_service.dart';
import '../../services/lesson_checkpoint.dart';
import '../../services/progress_service.dart';
import '../../services/theme_service.dart';
import '../../widgets/bottom_nav_bar.dart';
import '../../widgets/lesson_text.dart';
import '../../widgets/lugani_brand.dart';
import '../../widgets/target_language_modal.dart';

class HomeScreen extends StatefulWidget {
  const HomeScreen({super.key, this.catalog = false});

  final bool catalog;

  @override
  State<HomeScreen> createState() => _HomeScreenState();
}

class _HomeScreenState extends State<HomeScreen> {
  final _api = LessonApiService();
  final _auth = AuthService();
  final _target = TargetLanguageService();
  final _timeline = DataTimeline();
  late Future<List<Lesson>> _lessons;
  late final Future<SharedPreferences> _prefs = SharedPreferences.getInstance();
  late int _revision;

  @override
  void initState() {
    super.initState();
    _revision = _timeline.revision;
    _lessons = _api.fetchLessons(_target.currentLanguage);
    _target.addListener(_reload);
    _timeline.addListener(_timelineChanged);
  }

  void _timelineChanged() {
    if (_revision == _timeline.revision) return;
    _revision = _timeline.revision;
    _reload();
  }

  void _reload() => setState(() {
    _lessons = _api.fetchLessons(_target.currentLanguage);
  });

  @override
  void dispose() {
    _target.removeListener(_reload);
    _timeline.removeListener(_timelineChanged);
    super.dispose();
  }

  bool _locked(Lesson lesson, List<Lesson> all, Set<String> completed) {
    const levels = [
      'Beginner',
      'Elementary',
      'Pre-Intermediate',
      'Intermediate',
      'Upper-Intermediate',
      'Advanced',
    ];
    final index = levels.indexOf(lesson.difficulty);
    if (index <= 0) return false;
    return levels.take(index).any((level) {
      final requiredLessons = all.where((item) => item.difficulty == level);
      return requiredLessons.isEmpty ||
          requiredLessons.any((item) => !completed.contains(item.id));
    });
  }

  Future<void> _openLesson(Lesson lesson) async {
    await Navigator.pushNamed(context, AppRoutes.lesson, arguments: lesson);
    if (mounted) setState(() {});
  }

  @override
  Widget build(BuildContext context) {
    final lang = LanguageService();
    final progress = ProgressService();
    final connection = ConnectivityService();
    return ListenableBuilder(
      listenable: Listenable.merge([
        lang,
        progress,
        _auth,
        connection,
        ThemeService(),
      ]),
      builder: (context, child) => Scaffold(
        backgroundColor:
            !widget.catalog && Theme.of(context).brightness == Brightness.light
            ? AppTheme.cream
            : AppTheme.backgroundColor,
        appBar: AppBar(
          backgroundColor: !widget.catalog ? Colors.transparent : null,
          title: widget.catalog
              ? Text(lang.getString('lessons'))
              : const LuganiBrand(),
          actions: [
            IconButton(
              tooltip: lang.getString('target_language'),
              icon: const Icon(Icons.language),
              onPressed: () => showModalBottomSheet<void>(
                context: context,
                useSafeArea: true,
                isScrollControlled: true,
                builder: (_) => const TargetLanguageModal(),
              ),
            ),
            IconButton(
              icon: const Icon(Icons.person_outline),
              tooltip: lang.getString('profile'),
              onPressed: () => Navigator.pushNamed(context, AppRoutes.profile),
            ),
          ],
        ),
        body: SafeArea(
          top: false,
          child: FutureBuilder<List<Lesson>>(
            key: ValueKey('$_revision:${_target.currentLanguage}'),
            future: _lessons,
            builder: (context, snapshot) => FutureBuilder<SharedPreferences>(
              future: _prefs,
              builder: (context, preferences) {
                final lessons = snapshot.data ?? const <Lesson>[];
                final completed = progress.completedLessonIds;
                final owner = _auth.localStorageNamespace;
                final prefs = preferences.data;
                final store = prefs == null
                    ? null
                    : LessonCheckpointStore(prefs, owner);
                final eligible = lessons.where(
                  (lesson) =>
                      !completed.contains(lesson.id) &&
                      !_locked(lesson, lessons, completed),
                );
                Lesson? resume;
                var mostRecent = 0;
                for (final lesson in eligible) {
                  final time = store?.updatedAt(lesson) ?? 0;
                  if (time > mostRecent) {
                    mostRecent = time;
                    resume = lesson;
                  }
                }
                final next = resume ?? eligible.firstOrNull;
                final ready = snapshot.connectionState == ConnectionState.done;
                final allComplete =
                    lessons.isNotEmpty &&
                    lessons.every((l) => completed.contains(l.id));
                return Align(
                  alignment: Alignment.topCenter,
                  child: ConstrainedBox(
                    constraints: const BoxConstraints(maxWidth: 740),
                    child: ListView(
                      padding: const EdgeInsets.fromLTRB(18, 8, 18, 18),
                      children: [
                        if (connection.isOffline)
                          Padding(
                            padding: const EdgeInsets.only(bottom: 8),
                            child: Text(
                              lang.getString('offline_catalog'),
                              style: TextStyle(color: AppTheme.warning),
                            ),
                          ),
                        if (widget.catalog) ...[
                          if (!ready) const LinearProgressIndicator(),
                          if (ready && lessons.isEmpty)
                            Text(
                              lang.getString(
                                snapshot.hasError
                                    ? 'error_loading'
                                    : 'no_lessons',
                              ),
                            ),
                          if (snapshot.hasError)
                            TextButton(
                              onPressed: _reload,
                              child: Text(lang.getString('try_again')),
                            ),
                          for (final lesson in lessons)
                            _lessonRow(
                              context,
                              lang,
                              lesson,
                              _locked(lesson, lessons, completed),
                              completed.contains(lesson.id),
                            ),
                        ] else ...[
                          Semantics(
                            header: true,
                            child: Text(
                              lang.getString('home'),
                              style: AppTheme.editorial(38),
                            ),
                          ),
                          const SizedBox(height: 12),
                          ClipRRect(
                            borderRadius: BorderRadius.circular(13),
                            child: Image.asset(
                              'assets/images/lugani-lesson-cover.webp',
                              height: (MediaQuery.sizeOf(context).height * .22)
                                  .clamp(86, 182)
                                  .toDouble(),
                              width: double.infinity,
                              fit: BoxFit.cover,
                              alignment: const Alignment(0, -.15),
                              excludeFromSemantics: true,
                            ),
                          ),
                          const SizedBox(height: 14),
                          if (next != null) ...[
                            Text(
                              lang.getString(
                                resume == null
                                    ? 'next_lesson'
                                    : 'current_lesson',
                              ),
                              style: TextStyle(
                                color: AppTheme.textSecondary,
                                fontWeight: FontWeight.w700,
                              ),
                            ),
                            const SizedBox(height: 4),
                            Semantics(
                              header: true,
                              child: Text(
                                next.title,
                                textDirection: lessonTextDirection(next.title),
                                style: AppTheme.editorial(28),
                              ),
                            ),
                          ] else if (!ready)
                            const LinearProgressIndicator()
                          else
                            Text(
                              lang.getString(
                                snapshot.hasError
                                    ? 'error_loading'
                                    : allComplete
                                    ? 'course_complete'
                                    : lessons.isEmpty
                                    ? 'no_lessons'
                                    : 'no_unlocked_lessons',
                              ),
                              style: AppTheme.editorial(24),
                            ),
                          const SizedBox(height: 15),
                          if (next != null)
                            FilledButton(
                              onPressed: () => _openLesson(next),
                              child: Text(
                                lang.getString(
                                  resume != null
                                      ? 'continue_lesson'
                                      : completed.isEmpty
                                      ? 'start_first_lesson'
                                      : 'start_next_lesson',
                                ),
                              ),
                            )
                          else if (ready)
                            FilledButton(
                              onPressed: snapshot.hasError
                                  ? _reload
                                  : () => Navigator.pushReplacementNamed(
                                      context,
                                      AppRoutes.lessons,
                                    ),
                              child: Text(
                                lang.getString(
                                  snapshot.hasError ? 'try_again' : 'lessons',
                                ),
                              ),
                            ),
                          const SizedBox(height: 7),
                          OutlinedButton.icon(
                            onPressed: () => Navigator.pushNamed(
                              context,
                              AppRoutes.pronunciationPractice,
                            ),
                            icon: const Icon(Icons.mic_none),
                            label: Text(lang.getString('practice_speaking')),
                          ),
                          const SizedBox(height: 12),
                          const Divider(),
                          ListTile(
                            contentPadding: EdgeInsets.zero,
                            leading: const Icon(Icons.style_outlined),
                            title: Text(lang.getString('review_words')),
                            trailing: const Icon(Icons.chevron_right),
                            onTap: () => Navigator.pushNamed(
                              context,
                              AppRoutes.flashcards,
                            ),
                          ),
                          ListTile(
                            contentPadding: EdgeInsets.zero,
                            leading: const Icon(Icons.insights_outlined),
                            title: Text(lang.getString('learning_stats')),
                            subtitle: Text(
                              '${completed.length} ${lang.getString('completed')} · ${progress.totalXp} XP',
                            ),
                            trailing: const Icon(Icons.chevron_right),
                            onTap: () =>
                                Navigator.pushNamed(context, AppRoutes.profile),
                          ),
                        ],
                      ],
                    ),
                  ),
                );
              },
            ),
          ),
        ),
        bottomNavigationBar: BottomNavBar(currentIndex: widget.catalog ? 1 : 0),
      ),
    );
  }

  Widget _lessonRow(
    BuildContext context,
    LanguageService lang,
    Lesson lesson,
    bool locked,
    bool complete,
  ) {
    return Column(
      children: [
        ListTile(
          contentPadding: EdgeInsets.zero,
          minTileHeight: 60,
          enabled: !locked,
          leading: Icon(
            locked
                ? Icons.lock_outline
                : complete
                ? Icons.check_circle_outline
                : Icons.menu_book_outlined,
          ),
          title: Text(
            lesson.title,
            textDirection: lessonTextDirection(lesson.title),
            style: AppTheme.editorial(20),
          ),
          subtitle: Text(
            locked
                ? lang.getString('locked')
                : complete
                ? lang.getString('completed')
                : '${lang.getString(lesson.difficulty)} · ${lesson.duration} ${lang.getString('min')}',
          ),
          onTap: locked ? null : () => _openLesson(lesson),
        ),
        const Divider(height: 1),
      ],
    );
  }
}
