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
    final index = levels.indexOf(lesson.curriculumLevel);
    if (index <= 0) return false;
    return levels.take(index).any((level) {
      final requiredLessons = all.where((item) => item.curriculumLevel == level);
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
        backgroundColor: AppTheme.backgroundColor,
        appBar: AppBar(
          title: widget.catalog
              ? Text(lang.getString('lessons'))
              : luganiWideNavigation(context)
              ? Text(lang.getString('home'))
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
                final upcoming = eligible
                    .where((lesson) => lesson.id != next?.id)
                    .firstOrNull;
                final groups = <String, List<Lesson>>{};
                for (final lesson in lessons) {
                  (groups[lesson.curriculumLevel] ??= []).add(lesson);
                }
                return Center(
                  child: ConstrainedBox(
                    constraints: const BoxConstraints(maxWidth: 1150),
                    child: LayoutBuilder(
                      builder: (context, constraints) {
                        final width = constraints.maxWidth;
                        final inset = width >= 680 ? 28.0 : 16.0;
                        final contentWidth = width - 2 * inset;
                        return ListView(
                          padding: EdgeInsets.fromLTRB(inset, 16, inset, 22),
                          children: [
                            if (connection.isOffline)
                              Padding(
                                padding: const EdgeInsets.only(bottom: 10),
                                child: Text(
                                  lang.getString('offline_catalog'),
                                  style: TextStyle(color: AppTheme.warning),
                                ),
                              ),
                            if (widget.catalog) ...[
                              if (ready && lessons.isNotEmpty)
                                Padding(
                                  padding: const EdgeInsets.only(bottom: 10),
                                  child: Text(
                                    '${lessons.where((lesson) => completed.contains(lesson.id)).length} / ${lessons.length} ${lang.getString('completed')}',
                                    style: TextStyle(
                                      color: AppTheme.textSecondary,
                                    ),
                                  ),
                                ),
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
                              for (final group in groups.entries) ...[
                                Padding(
                                  padding: const EdgeInsets.only(
                                    top: 6,
                                    bottom: 9,
                                  ),
                                  child: Semantics(
                                    header: true,
                                    child: Text(
                                      lang.getString(group.key),
                                      style: AppTheme.editorial(21),
                                    ),
                                  ),
                                ),
                                _catalogCards(
                                  context,
                                  lang,
                                  group.value,
                                  lessons,
                                  completed,
                                  store,
                                  next,
                                  contentWidth,
                                ),
                                const SizedBox(height: 15),
                              ],
                            ] else ...[
                              _homeChoices(
                                context,
                                lang,
                                next,
                                resume != null,
                                ready,
                                snapshot.hasError,
                                allComplete,
                                lessons.isEmpty,
                                completed.isEmpty,
                                contentWidth,
                              ),
                              const SizedBox(height: 14),
                              const Divider(),
                              if (upcoming != null)
                                ListTile(
                                  contentPadding: EdgeInsets.zero,
                                  leading: const Icon(Icons.menu_book_outlined),
                                  title: Text(lang.getString('up_next')),
                                  subtitle: Text(
                                    upcoming.title,
                                    textDirection: lessonTextDirection(
                                      upcoming.title,
                                    ),
                                  ),
                                  trailing: const Icon(Icons.chevron_right),
                                  onTap: () => _openLesson(upcoming),
                                ),
                              ListTile(
                                contentPadding: EdgeInsets.zero,
                                leading: const Icon(Icons.insights_outlined),
                                title: Text(lang.getString('learning_stats')),
                                subtitle: Text(
                                  '${completed.length} ${lang.getString('completed')} · ${progress.totalXp} XP',
                                ),
                                trailing: const Icon(Icons.chevron_right),
                                onTap: () => Navigator.pushNamed(
                                  context,
                                  AppRoutes.profile,
                                ),
                              ),
                            ],
                          ],
                        );
                      },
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

  Widget _homeChoices(
    BuildContext context,
    LanguageService lang,
    Lesson? next,
    bool resumable,
    bool ready,
    bool failed,
    bool allComplete,
    bool empty,
    bool first,
    double width,
  ) {
    final wide =
        width >= 650 && MediaQuery.textScalerOf(context).scale(16) < 23;
    final lead = DecoratedBox(
      decoration: BoxDecoration(
        color: AppTheme.surfaceColor,
        border: Border.all(color: AppTheme.divider),
        borderRadius: BorderRadius.circular(AppTheme.cardRadius),
      ),
      child: Padding(
        padding: EdgeInsets.all(wide ? 22 : 15),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            if (next != null) ...[
              Text(
                '${lang.getString(resumable ? 'current_lesson' : 'next_lesson')} · ${next.duration} ${lang.getString('min')}',
                style: TextStyle(
                  color: AppTheme.textSecondary,
                  fontWeight: FontWeight.w700,
                ),
              ),
              const SizedBox(height: 5),
              Semantics(
                header: true,
                child: Text(
                  next.title,
                  textDirection: lessonTextDirection(next.title),
                  style: AppTheme.editorial(wide ? 30 : 24),
                ),
              ),
            ] else if (!ready)
              const LinearProgressIndicator()
            else
              Text(
                lang.getString(
                  failed
                      ? 'error_loading'
                      : allComplete
                      ? 'course_complete'
                      : empty
                      ? 'no_lessons'
                      : 'no_unlocked_lessons',
                ),
                style: AppTheme.editorial(24),
              ),
            if (next != null || ready) ...[
              const SizedBox(height: 14),
              FilledButton(
                onPressed: next != null
                    ? () => _openLesson(next)
                    : failed
                    ? _reload
                    : () => Navigator.pushReplacementNamed(
                        context,
                        AppRoutes.lessons,
                      ),
                child: Text(
                  lang.getString(
                    next == null
                        ? failed
                              ? 'try_again'
                              : 'lessons'
                        : resumable
                        ? 'continue_lesson'
                        : first
                        ? 'start_first_lesson'
                        : 'start_next_lesson',
                  ),
                ),
              ),
            ],
          ],
        ),
      ),
    );
    final practiceWidth = wide ? (width - 22) * .41 : width;
    final stacked =
        MediaQuery.textScalerOf(context).scale(16) >= 23 || practiceWidth < 290;
    final practice = Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Semantics(
          header: true,
          child: Text(
            lang.getString('practice'),
            style: AppTheme.editorial(22),
          ),
        ),
        const SizedBox(height: 7),
        Wrap(
          spacing: 6,
          runSpacing: 6,
          children: [
            for (final item in homePracticeDestinations)
              SizedBox(
                width: stacked ? practiceWidth : (practiceWidth - 6) / 2,
                child: _practiceChoice(context, lang, item),
              ),
          ],
        ),
      ],
    );
    if (wide) {
      return Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Expanded(child: lead),
          const SizedBox(width: 22),
          SizedBox(width: practiceWidth, child: practice),
        ],
      );
    }
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [lead, const SizedBox(height: 15), practice],
    );
  }

  Widget _practiceChoice(
    BuildContext context,
    LanguageService lang,
    LuganiDestination item,
  ) {
    final colors = AppTheme.skill(item.skill!);
    final radius = BorderRadius.circular(10);
    return Material(
      color: colors.surface,
      borderRadius: radius,
      child: InkWell(
        borderRadius: radius,
        onTap: () => Navigator.pushNamed(context, item.route),
        child: ConstrainedBox(
          constraints: const BoxConstraints(minHeight: 52),
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 7),
            child: Row(
              children: [
                Icon(item.icon, color: colors.ink, size: 20),
                const SizedBox(width: 7),
                Expanded(
                  child: Text(
                    lang.getString(item.label),
                    style: TextStyle(
                      color: colors.ink,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  Widget _catalogCards(
    BuildContext context,
    LanguageService lang,
    List<Lesson> group,
    List<Lesson> all,
    Set<String> completed,
    LessonCheckpointStore? store,
    Lesson? current,
    double width,
  ) {
    final enlarged = MediaQuery.textScalerOf(context).scale(16) >= 23;
    final columns = enlarged ? 1 : (width / 226).floor().clamp(1, 4);
    final lane = (width - 12 * (columns - 1)) / columns;
    return Wrap(
      spacing: 12,
      runSpacing: 10,
      children: [
        for (final lesson in group)
          SizedBox(
            width: lane,
            child: _lessonCard(
              context,
              lang,
              lesson,
              locked: _locked(lesson, all, completed),
              complete: completed.contains(lesson.id),
              resumable: (store?.updatedAt(lesson) ?? 0) > 0,
              current: current?.id == lesson.id,
            ),
          ),
      ],
    );
  }

  Widget _lessonCard(
    BuildContext context,
    LanguageService lang,
    Lesson lesson, {
    required bool locked,
    required bool complete,
    required bool resumable,
    required bool current,
  }) {
    final radius = BorderRadius.circular(AppTheme.cardRadius);
    final category = lesson.category.toLowerCase();
    final topicIcon =
        category.contains('conversation') || category.contains('speaking')
        ? Icons.chat_bubble_outline
        : category.contains('grammar') || category.contains('writing')
        ? Icons.edit_outlined
        : Icons.menu_book_outlined;
    final state = locked
        ? 'locked'
        : complete
        ? 'completed'
        : resumable
        ? 'continue_lesson'
        : 'start_lesson';
    final stateColor = locked ? AppTheme.textSecondary : AppTheme.action;
    return Semantics(
      enabled: !locked,
      child: Material(
        color: current
            ? AppTheme.primaryLight
            : locked
            ? AppTheme.backgroundColor
            : AppTheme.surfaceColor,
        shape: RoundedRectangleBorder(
          borderRadius: radius,
          side: BorderSide(color: current ? AppTheme.action : AppTheme.divider),
        ),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: locked ? null : () => _openLesson(lesson),
          child: Padding(
            padding: const EdgeInsets.all(13),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Icon(topicIcon, color: AppTheme.action, size: 20),
                    const SizedBox(width: 7),
                    Expanded(
                      child: Text(
                        lesson.category,
                        style: TextStyle(color: AppTheme.textSecondary),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 6),
                Text(
                  lesson.title,
                  textDirection: lessonTextDirection(lesson.title),
                  style: AppTheme.editorial(19),
                ),
                Text(
                  '${lesson.duration} ${lang.getString('min')} · ${lesson.xpReward} XP',
                  style: TextStyle(color: AppTheme.textSecondary),
                ),
                const SizedBox(height: 6),
                Row(
                  children: [
                    Expanded(
                      child: Text(
                        lang.getString(state),
                        style: TextStyle(
                          color: stateColor,
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                    ),
                    Icon(
                      locked
                          ? Icons.lock_outline
                          : complete
                          ? Icons.check_circle_outline
                          : Icons.arrow_forward,
                      color: stateColor,
                      size: 18,
                    ),
                  ],
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
