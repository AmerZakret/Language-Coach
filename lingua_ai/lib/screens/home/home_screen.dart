import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter_tts/flutter_tts.dart';
import 'package:shared_preferences/shared_preferences.dart';
import '../../core/localization/language_service.dart';
import '../../core/localization/target_language_service.dart';
import '../../core/routes/app_routes.dart';
import '../../core/theme/app_theme.dart';
import '../../core/theme/lugani_tokens.dart';
import '../../core/theme/lugani_motion.dart';
import '../../models/lesson.dart';
import '../../services/auth_service.dart';
import '../../services/connectivity_service.dart';
import '../../services/data_timeline.dart';
import '../../services/lesson_api_service.dart';
import '../../services/lesson_checkpoint.dart';
import '../../services/progress_service.dart';
import '../../services/sound_service.dart';
import '../../services/theme_service.dart';
import '../../widgets/bottom_nav_bar.dart';
import '../../widgets/lesson_text.dart';
import '../../widgets/lugani_brand.dart';
import '../../widgets/lugani_learning.dart';
import '../../widgets/profile_identity.dart';
import '../../widgets/target_language_modal.dart';
import 'lesson_units.dart';
import 'managed_courses.dart';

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
  final _lang = LanguageService();
  final _progress = ProgressService();
  final _connection = ConnectivityService();
  final _sound = SoundService();
  late Future<List<Lesson>> _lessons;
  late final Future<SharedPreferences> _prefs = SharedPreferences.getInstance();
  late int _revision;
  FlutterTts? _speech;
  final _speechFocus = Object();
  bool _listening = false;
  bool _speechError = false;

  String t(String key) => _lang.getString(key);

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

  void _reload() {
    if (_speech != null) unawaited(_stopSpeech());
    setState(() {
      _speechError = false;
      _lessons = _api.fetchLessons(_target.currentLanguage);
    });
  }

  @override
  void dispose() {
    _target.removeListener(_reload);
    _timeline.removeListener(_timelineChanged);
    if (_speech != null) unawaited(_stopSpeech());
    super.dispose();
  }

  Future<void> _stopSpeech() async {
    try {
      await _speech?.stop();
    } finally {
      _sound.endMedia(_speechFocus);
    }
  }

  Future<void> _visit(
    String route, {
    Object? arguments,
    LuganiFeedback event = LuganiFeedback.tap,
  }) async {
    if (_speech != null) await _stopSpeech();
    if (!mounted) return;
    unawaited(_sound.feedback(event));
    await Navigator.pushNamed(context, route, arguments: arguments);
    if (mounted) setState(() {});
  }

  Future<void> _listen(LuganiPhrase phrase) async {
    setState(() {
      _listening = true;
      _speechError = false;
    });
    final speech = _speech ??= FlutterTts();
    try {
      await _sound.beginMedia(_speechFocus);
      await speech.setLanguage(phrase.locale);
      await speech.setSpeechRate(.42);
      await speech.awaitSpeakCompletion(true);
      if (mounted && _target.currentLanguage == phrase.language) {
        final result = await speech.speak(phrase.text);
        if (mounted && result == 0) setState(() => _speechError = true);
      }
    } catch (_) {
      if (mounted) setState(() => _speechError = true);
    } finally {
      _sound.endMedia(_speechFocus);
      if (mounted) setState(() => _listening = false);
    }
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: Listenable.merge([
      _lang,
      _progress,
      _auth,
      _connection,
      ThemeService(),
      _sound,
    ]),
    builder: (context, _) => Scaffold(
      appBar: AppBar(
        backgroundColor: AppTheme.backgroundColor,
        title: luganiWideNavigation(context)
            ? null
            : const LuganiBrand(width: 115),
        actions: [
          if (_progress.hasAcknowledgedProgress)
            Padding(
              padding: const EdgeInsetsDirectional.only(end: 7),
              child: Semantics(
                button: true,
                label:
                    '${t('day_streak')} ${_progress.streak}. ${t('pg_view')}',
                excludeSemantics: true,
                child: InkWell(
                  borderRadius: BorderRadius.circular(AppTheme.buttonRadius),
                  onTap: () => _visit(AppRoutes.progress),
                  child: Padding(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 6,
                      vertical: 8,
                    ),
                    child: Row(
                      children: [
                        LuganiIcon(
                          'flame',
                          color: LuganiTokens.of(context).accent,
                        ),
                        Text(
                          '${_progress.streak}',
                          style: const TextStyle(fontWeight: FontWeight.w800),
                        ),
                      ],
                    ),
                  ),
                ),
              ),
            ),
          IconButton(
            tooltip: t('target_language'),
            icon: const LuganiIcon('globe'),
            onPressed: () => showModalBottomSheet<void>(
              context: context,
              useSafeArea: true,
              isScrollControlled: true,
              builder: (_) => const TargetLanguageModal(),
            ),
          ),
          PopupMenuButton<String>(
            tooltip: t('profile_settings_title'),
            onSelected: (route) => _visit(route),
            itemBuilder: (context) => [
              PopupMenuItem(
                value: AppRoutes.progress,
                child: Text(t('progress')),
              ),
              PopupMenuItem(
                value: AppRoutes.profile,
                child: Text(t('profile')),
              ),
              PopupMenuItem(
                value: AppRoutes.settings,
                child: Text(t('settings')),
              ),
            ],
            icon: ProfileIdentity(
              size: 34,
              name: !_auth.isGuest && _auth.hasCurrentProfile
                  ? _auth.currentUserName
                  : null,
            ),
          ),
        ],
      ),
      body: SafeArea(
        top: false,
        child: LuganiEntrance(
          duration: LuganiMotion.page,
          child: FutureBuilder<List<Lesson>>(
            key: ValueKey('$_revision:${_target.currentLanguage}'),
            future: _lessons,
            builder: (context, snapshot) => FutureBuilder<SharedPreferences>(
              future: _prefs,
              builder: (context, preferences) {
                final lessons = snapshot.data ?? const <Lesson>[];
                final completed = _progress.completedLessonIds;
                final owner = _auth.localStorageNamespace;
                final prefs = preferences.data;
                final store = prefs == null
                    ? null
                    : LessonCheckpointStore(prefs, owner);
                final eligible = lessons.where(
                  (lesson) =>
                      !completed.contains(lesson.id) &&
                      !isLessonLocked(lesson, lessons, completed),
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
                    lessons.every((lesson) => completed.contains(lesson.id));
                final count = lessons
                    .where((lesson) => completed.contains(lesson.id))
                    .length;
                final name = _auth.hasCurrentProfile && !_auth.isGuest
                    ? _auth.currentUserName.trim().split(RegExp(r'\s+')).first
                    : '';
                return Center(
                  child: ConstrainedBox(
                    constraints: const BoxConstraints(maxWidth: 1360),
                    child: LayoutBuilder(
                      builder: (context, constraints) {
                        final wide =
                            constraints.maxWidth >= 760 &&
                            MediaQuery.textScalerOf(context).scale(16) < 24;
                        final inset = wide ? 28.0 : 14.0;
                        final title = widget.catalog
                            ? t('lessons')
                            : name.isEmpty
                            ? t('home')
                            : t('home_greeting').replaceFirst('{name}', name);
                        final subtitle = widget.catalog
                            ? '${_target.getLanguageName(_target.currentLanguage)}${ready && lessons.isNotEmpty ? ' · ${t('pg_lessons_progress').replaceAll('{done}', '$count').replaceAll('{total}', '${lessons.length}')}' : ''}'
                            : t('home_subtitle');
                        return ListView(
                          padding: EdgeInsets.fromLTRB(inset, 6, inset, 26),
                          children: [
                            Semantics(
                              header: true,
                              child: Text(
                                title,
                                style: AppTheme.editorial(wide ? 43 : 33),
                              ),
                            ),
                            const SizedBox(height: 5),
                            Text(
                              subtitle,
                              style: TextStyle(color: AppTheme.textSecondary),
                            ),
                            const SizedBox(height: 20),
                            if (_connection.isOffline) ...[
                              Semantics(
                                liveRegion: true,
                                child: Text(
                                  t('offline_catalog'),
                                  style: TextStyle(color: AppTheme.warning),
                                ),
                              ),
                              const SizedBox(height: 12),
                            ],
                            if (widget.catalog) ...[
                              ManagedCourses(
                                key: ValueKey(
                                  'managed:$owner:${_target.currentLanguage}',
                                ),
                                language: _target.currentLanguage,
                                offline: _connection.isOffline,
                              ),
                              if (!ready)
                                LinearProgressIndicator(
                                  semanticsLabel: t('loading'),
                                ),
                              if (ready && lessons.isEmpty)
                                Text(
                                  t(
                                    snapshot.hasError
                                        ? 'error_loading'
                                        : 'no_lessons',
                                  ),
                                ),
                              if (snapshot.hasError)
                                TextButton(
                                  onPressed: _reload,
                                  child: Text(t('try_again')),
                                ),
                              if (lessons.isNotEmpty)
                                LessonUnits(
                                  key: ValueKey(
                                    '$owner:${_target.currentLanguage}',
                                  ),
                                  lessons: lessons,
                                  completed: completed,
                                  store: store,
                                  current: next,
                                  wide: wide,
                                  onOpen: (lesson) => _visit(
                                    AppRoutes.lesson,
                                    arguments: lesson,
                                    event: LuganiFeedback.select,
                                  ),
                                ),
                            ] else
                              _home(
                                context,
                                wide: wide,
                                next: next,
                                resume: resume,
                                fraction: resume == null
                                    ? 0
                                    : store?.displayProgress(resume) ?? 0,
                                ready: ready,
                                failed: snapshot.hasError,
                                allComplete: allComplete,
                                empty: lessons.isEmpty,
                              ),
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
      ),
      bottomNavigationBar: BottomNavBar(currentIndex: widget.catalog ? 1 : 0),
    ),
  );

  Widget _home(
    BuildContext context, {
    required bool wide,
    required Lesson? next,
    required Lesson? resume,
    required double fraction,
    required bool ready,
    required bool failed,
    required bool allComplete,
    required bool empty,
  }) {
    final colors = LuganiTokens.of(context);
    final art = allComplete ? 'trophy' : luganiLessonArt(next);
    final note = failed
        ? 'error_loading'
        : allComplete
        ? 'course_complete'
        : empty
        ? 'no_lessons'
        : 'no_unlocked_lessons';
    final label = next == null
        ? (failed ? 'try_again' : 'lessons')
        : resume != null
        ? 'continue_lesson'
        : _progress.completedLessonIds.isEmpty
        ? 'start_first_lesson'
        : 'start_next_lesson';
    final showArt = MediaQuery.textScalerOf(context).scale(16) < 26;
    final longCompactTitle = !wide && (next?.title.runes.length ?? 0) > 54;
    final heading = next == null
        ? ready
              ? Text(t(note), style: AppTheme.editorial(23))
              : LinearProgressIndicator(semanticsLabel: t('loading'))
        : Semantics(
            header: true,
            child: Text(
              next.title,
              textAlign: TextAlign.start,
              textDirection: lessonTextDirection(next.title),
              style: AppTheme.editorial(wide ? 36 : 25),
            ),
          );
    final meta = next == null
        ? null
        : Text(
            '${t(resume == null ? 'next_lesson' : 'current_lesson')} · ${next.duration} ${t('min')}',
            style: TextStyle(
              color: AppTheme.textSecondary,
              fontWeight: FontWeight.w700,
            ),
          );
    final lead = DecoratedBox(
      decoration: BoxDecoration(
        color: colors.hero,
        borderRadius: BorderRadius.circular(LuganiTokens.panelRadius),
      ),
      child: Padding(
        padding: EdgeInsets.all(wide ? 25 : LuganiTokens.space),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (longCompactTitle) ...[
              Row(
                children: [
                  if (meta != null) Expanded(child: meta),
                  if (showArt)
                    SizedBox(width: 64, child: LuganiArt(art, height: 52)),
                ],
              ),
              const SizedBox(height: 6),
              heading,
            ] else
              Row(
                children: [
                  Expanded(
                    flex: 6,
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        if (meta != null) ...[meta, const SizedBox(height: 7)],
                        heading,
                      ],
                    ),
                  ),
                  if (showArt) ...[
                    const SizedBox(width: 8),
                    Expanded(
                      flex: 4,
                      child: LuganiArt(art, height: wide ? 204 : 119),
                    ),
                  ],
                ],
              ),
            if (next != null) ...[
              const SizedBox(height: 11),
              Row(
                children: [
                  Expanded(
                    child: LuganiProgress(fraction, t('lesson_progress')),
                  ),
                  const SizedBox(width: 10),
                  Text(
                    '${(fraction * 100).round()}%',
                    style: const TextStyle(fontWeight: FontWeight.w800),
                  ),
                ],
              ),
            ],
            if (ready) ...[
              const SizedBox(height: 13),
              FilledButton(
                onPressed: failed
                    ? _reload
                    : () => next == null
                          ? _visit(AppRoutes.lessons)
                          : _visit(AppRoutes.lesson, arguments: next),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Flexible(
                      child: Text(t(label), textAlign: TextAlign.center),
                    ),
                    const SizedBox(width: 8),
                    const LuganiIcon(
                      'arrow-right',
                      directional: true,
                      size: 19,
                    ),
                  ],
                ),
              ),
            ],
          ],
        ),
      ),
    );
    final practice = Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Semantics(
          header: true,
          child: Text(t('quick_practice'), style: AppTheme.editorial(23)),
        ),
        const SizedBox(height: 10),
        _practiceTile(
          'microphone',
          'practice_speaking',
          'speaking_caption',
          AppRoutes.pronunciationPractice,
        ),
        const SizedBox(height: 8),
        _practiceTile(
          'flashcards',
          'review_words',
          'vocab_caption',
          AppRoutes.flashcards,
        ),
      ],
    );
    final phrase = luganiDailyPhrase(_target.currentLanguage, art);
    final aside = Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _dailyGoal(),
        const SizedBox(height: 20),
        _phraseCard(context, phrase),
      ],
    );
    final main = Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [lead, const SizedBox(height: 19), practice],
    );
    return wide
        ? Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Expanded(flex: 18, child: main),
              const SizedBox(width: 22),
              Expanded(flex: 10, child: aside),
            ],
          )
        : Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [main, const SizedBox(height: 23), aside],
          );
  }

  Widget _practiceTile(
    String art,
    String title,
    String caption,
    String route,
  ) => Material(
    color: AppTheme.surfaceColor,
    shape: RoundedRectangleBorder(
      borderRadius: BorderRadius.circular(15),
      side: BorderSide(color: AppTheme.divider),
    ),
    child: InkWell(
      borderRadius: BorderRadius.circular(15),
      onTap: () => _visit(route),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
        child: Row(
          children: [
            SizedBox(width: 49, child: LuganiArt(art, height: 47)),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(t(title), style: AppTheme.editorial(18)),
                  Text(
                    t(caption),
                    style: TextStyle(
                      color: AppTheme.textSecondary,
                      fontSize: 12,
                    ),
                  ),
                ],
              ),
            ),
            const SizedBox(width: 8),
            const LuganiIcon('arrow-right', directional: true, size: 19),
          ],
        ),
      ),
    ),
  );

  Widget _dailyGoal() {
    final today = _progress.todayCompletionCount;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: [
            const LuganiIcon('target'),
            const SizedBox(width: 8),
            Expanded(
              child: Semantics(
                header: true,
                child: Text(t('daily_goal'), style: AppTheme.editorial(22)),
              ),
            ),
            if (today != null)
              Text(
                '${today > 0 ? 1 : 0} / 1',
                style: const TextStyle(fontWeight: FontWeight.w800),
              ),
          ],
        ),
        if (today != null) ...[
          const SizedBox(height: 10),
          LuganiProgress(today > 0 ? 1 : 0, t('daily_goal'), goal: true),
        ],
        const SizedBox(height: 6),
        Text(
          t(
            today == null
                ? 'daily_unavailable'
                : today > 0
                ? 'daily_complete'
                : 'daily_one_lesson',
          ),
          style: TextStyle(color: AppTheme.textSecondary, fontSize: 13),
        ),
      ],
    );
  }

  Widget _phraseCard(BuildContext context, LuganiPhrase phrase) {
    final colors = LuganiTokens.of(context);
    return DecoratedBox(
      decoration: BoxDecoration(
        color: AppTheme.successSurface,
        borderRadius: BorderRadius.circular(LuganiTokens.panelRadius),
      ),
      child: Padding(
        padding: const EdgeInsets.all(LuganiTokens.space),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                Expanded(
                  child: Semantics(
                    header: true,
                    child: Text(
                      t('phrase_of_day'),
                      style: AppTheme.editorial(20),
                    ),
                  ),
                ),
                IconButton(
                  tooltip: t('save_phrase'),
                  icon: LuganiIcon('bookmark-simple', color: colors.leaf),
                  onPressed: () => _visit(
                    AppRoutes.flashcards,
                    arguments: phrase,
                    event: LuganiFeedback.select,
                  ),
                ),
              ],
            ),
            ExcludeSemantics(
              child: Text(
                '“',
                style: TextStyle(
                  fontFamily: AppTheme.serif,
                  color: colors.sage,
                  fontSize: 45,
                  fontWeight: FontWeight.w900,
                  height: .8,
                ),
              ),
            ),
            Text(
              phrase.text,
              textDirection: lessonTextDirection(phrase.text),
              textAlign: TextAlign.start,
              style: AppTheme.editorial(29).copyWith(color: colors.leaf),
            ),
            if (_lang.currentLanguage == 'tr') ...[
              const SizedBox(height: 5),
              Text(phrase.translation),
            ],
            const SizedBox(height: 9),
            Align(
              alignment: AlignmentDirectional.centerStart,
              child: TextButton.icon(
                onPressed: _listening ? null : () => _listen(phrase),
                icon: LuganiIcon('speaker-high', color: colors.leaf),
                label: Text(t('listen'), style: TextStyle(color: colors.leaf)),
              ),
            ),
            if (_speechError)
              Semantics(liveRegion: true, child: Text(t('speech_unavailable'))),
            const Divider(),
            Align(
              alignment: AlignmentDirectional.centerStart,
              child: TextButton.icon(
                onPressed: () => _visit(AppRoutes.aiCoach, arguments: phrase),
                icon: LuganiIcon('chat-circle-dots', color: colors.leaf),
                label: Text(
                  t('try_in_chat'),
                  style: TextStyle(color: colors.leaf),
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}
