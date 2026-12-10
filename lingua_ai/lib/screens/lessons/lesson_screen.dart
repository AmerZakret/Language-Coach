import 'dart:async';
import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';
import '../../core/localization/language_service.dart';
import '../../core/localization/target_language_service.dart';
import '../../core/routes/app_routes.dart';
import '../../core/theme/app_theme.dart';
import '../../models/lesson.dart';
import '../../services/auth_service.dart';
import '../../services/data_timeline.dart';
import '../../services/lesson_api_service.dart';
import '../../services/lesson_checkpoint.dart';
import '../../services/progress_epoch.dart';
import '../../services/progress_service.dart';
import '../../services/sound_service.dart';
import '../../widgets/lesson_text.dart';

class LessonScreen extends StatefulWidget {
  const LessonScreen({super.key});

  @override
  State<LessonScreen> createState() => _LessonScreenState();
}

class _LessonScreenState extends State<LessonScreen> {
  final _session = AuthService().captureSession();
  final _languageVersion = TargetLanguageService().languageVersion;
  final _language = TargetLanguageService().currentLanguage;
  final _scroll = ScrollController();
  final _promptFocus = FocusNode();
  Lesson? _summary;
  Lesson? _lesson;
  LessonCheckpointStore? _store;
  SharedPreferences? _prefs;
  int? _epoch;
  LessonCheckpoint _checkpoint = const LessonCheckpoint();
  bool _loading = true;
  bool _loadFailed = false;
  bool _wrongLanguage = false;
  bool _locked = false;
  bool _saving = false;
  bool _saveFailed = false;

  bool get _current =>
      _session.isDataCurrent &&
      _languageVersion == TargetLanguageService().languageVersion &&
      (_prefs == null || _epoch == ProgressEpoch.read(_prefs!, _session.ownerNamespace));

  @override
  void initState() {
    super.initState();
    for (final source in [
      DataTimeline(),
      AuthService(),
      TargetLanguageService(),
    ]) {
      source.addListener(_onContextChanged);
    }
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_summary != null || !_current) return;
    final args = ModalRoute.of(context)?.settings.arguments;
    if (args is Lesson) {
      _summary = args;
      if (args.targetLanguage == _language) {
        unawaited(_load(args));
      } else {
        _loading = false;
        _wrongLanguage = true;
      }
    } else {
      _loading = false;
      _loadFailed = true;
    }
  }

  void _onContextChanged() {
    if (!_current && mounted) setState(() {});
  }

  @override
  void dispose() {
    for (final source in [
      DataTimeline(),
      AuthService(),
      TargetLanguageService(),
    ]) {
      source.removeListener(_onContextChanged);
    }
    _scroll.dispose();
    _promptFocus.dispose();
    super.dispose();
  }

  Future<void> _load(Lesson summary) async {
    setState(() {
      _loading = true;
      _loadFailed = false;
    });
    try {
      final full = summary.questions.isNotEmpty
          ? summary
          : await LessonApiService().fetchLessonById(
              summary.id, targetLanguage: _language);
      final completed = ProgressService().completedLessonIds;
      if (isLessonLocked(full, const [], completed)) {
        final catalog = await LessonApiService().fetchLessons(_language);
        if (!mounted || !_current) return;
        if (isLessonLocked(full, catalog, completed)) {
          setState(() {
            _locked = true;
            _loading = false;
          });
          return;
        }
      }
      try {
        final prefs = await SharedPreferences.getInstance();
        _epoch = ProgressEpoch.read(prefs, _session.ownerNamespace);
        _prefs = prefs;
        _store = LessonCheckpointStore(prefs, _session.ownerNamespace);
      } catch (_) {
        // Local storage may be unavailable on this device.
      }
      if (!mounted || !_current) return;
      setState(() {
        _lesson = full;
        _checkpoint = _store?.restore(full) ?? const LessonCheckpoint();
        _loading = false;
      });
    } catch (error) {
      if (!mounted || !_current) return;
      setState(() {
        _loading = false;
        _loadFailed = true;
        _wrongLanguage = error is LessonLanguageMismatchException;
      });
    }
  }

  void _update(LessonCheckpoint checkpoint) {
    if (!_current || _lesson == null) return;
    setState(() => _checkpoint = checkpoint);
    unawaited(_store?.save(_lesson!, checkpoint));
  }

  Future<void> _act() async {
    final lesson = _lesson;
    final state = _checkpoint;
    if (!_current || lesson == null || state.selected == null || _saving) {
      return;
    }
    final question = lesson.questions[state.index];
    if (!state.submitted) {
      final correct =
          question.options[state.selected!] == question.correctAnswer;
      _update(
        LessonCheckpoint(
          index: state.index,
          selected: state.selected,
          submitted: true,
          score: state.score + (correct ? 1 : 0),
        ),
      );
      if (correct) {
        SoundService().playCorrect();
      } else {
        SoundService().playWrong();
      }
      return;
    }
    if (state.index + 1 < lesson.questions.length) {
      _update(LessonCheckpoint(index: state.index + 1, score: state.score));
      if (_scroll.hasClients) _scroll.jumpTo(0);
      _promptFocus.requestFocus();
      return;
    }

    setState(() {
      _saving = true;
      _saveFailed = false;
    });
    try {
      final saved = await ProgressService().completeLesson(
        lesson.id,
        lesson.xpReward,
        lessonLanguage: lesson.targetLanguage,
        score: (100 * state.score / lesson.questions.length).round(),
      );
      if (!mounted || !_current) return;
      await _store?.save(lesson, null);
      if (!mounted || !_current) return;
      unawaited(
        Navigator.pushReplacementNamed(
          context,
          AppRoutes.lessonResult,
          arguments: {
            'score': state.score,
            'total': lesson.questions.length,
            'lesson': lesson,
            'pending': !saved,
          },
        ),
      );
    } catch (_) {
      if (mounted && _current) {
        setState(() {
          _saving = false;
          _saveFailed = true;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final lang = LanguageService();
    final lesson = _lesson;
    if (!_current || _wrongLanguage || _locked) {
      return Scaffold(
        appBar: AppBar(title: Text(lang.getString('refresh_required'))),
        body: SafeArea(
          child: Center(
            child: Padding(
              padding: const EdgeInsets.all(24),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(lang.getString(_wrongLanguage
                      ? 'lesson_wrong_language'
                      : _locked ? 'lesson_prerequisites_required' : 'lesson_context_changed')),
                  TextButton(
                    onPressed: () => Navigator.pushNamedAndRemoveUntil(
                      context, AppRoutes.lessons, (_) => false),
                    child: Text(lang.getString('lessons')),
                  ),
                ],
              ),
            ),
          ),
        ),
      );
    }
    if (_loading || _loadFailed || lesson == null || lesson.questions.isEmpty) {
      final summary = _summary;
      return Scaffold(
        appBar: AppBar(title: Text(lang.getString(_loadFailed ? 'error_loading' : 'lessons'))),
        body: SafeArea(
          child: Center(
            child: _loading
                ? CircularProgressIndicator(
                    semanticsLabel: lang.getString('lesson_loading'),
                  )
                : Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Text(lang.getString('no_questions')),
                      if (_loadFailed && summary != null)
                        TextButton(
                          onPressed: () => _load(summary),
                          child: Text(lang.getString('try_again')),
                        ),
                    ],
                  ),
          ),
        ),
      );
    }

    final state = _checkpoint;
    final q = lesson.questions[state.index];
    final right =
        state.selected != null && q.options[state.selected!] == q.correctAnswer;
    final isLast = state.index + 1 == lesson.questions.length;
    return Scaffold(
      appBar: AppBar(title: Text(lang.getString('lessons'))),
      body: SafeArea(
        top: false,
        child: Align(
          alignment: Alignment.topCenter,
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 620),
            child: ListView(
              controller: _scroll,
              padding: const EdgeInsets.fromLTRB(18, 15, 18, 24),
              children: [
                Semantics(
                  header: true,
                  child: Text(
                    lesson.title,
                    style: AppTheme.editorial(30),
                    textDirection: lessonTextDirection(lesson.title),
                  ),
                ),
                const SizedBox(height: 12),
                Text(
                  '${lang.getString('question_count')} ${state.index + 1} / ${lesson.questions.length}',
                  style: TextStyle(color: AppTheme.textSecondary),
                ),
                const SizedBox(height: 5),
                LinearProgressIndicator(
                  value:
                      (state.index + (state.submitted ? 1 : 0)) /
                      lesson.questions.length,
                  borderRadius: BorderRadius.circular(9),
                ),
                const SizedBox(height: 14),
                DecoratedBox(
                  decoration: BoxDecoration(
                    color: Theme.of(context).brightness == Brightness.dark
                        ? AppTheme.primaryLight
                        : AppTheme.cream,
                    borderRadius: BorderRadius.circular(12),
                  ),
                  child: Padding(
                    padding: const EdgeInsets.all(17),
                    child: Focus(
                      focusNode: _promptFocus,
                      skipTraversal: true,
                      child: Semantics(
                        header: true,
                        child: Text(
                          q.question,
                          style: AppTheme.editorial(22),
                          textDirection: lessonTextDirection(q.question),
                        ),
                      ),
                    ),
                  ),
                ),
                const SizedBox(height: 14),
                for (var i = 0; i < q.options.length; i++)
                  _answer(
                    context,
                    lang,
                    i,
                    q.options[i],
                    q.options[i] == q.correctAnswer,
                  ),
                if (state.submitted) ...[
                  const SizedBox(height: 6),
                  Semantics(
                    liveRegion: true,
                    child: Container(
                      padding: const EdgeInsets.all(13),
                      decoration: BoxDecoration(
                        color: right
                            ? AppTheme.successSurface
                            : AppTheme.errorSurface,
                        borderRadius: BorderRadius.circular(10),
                      ),
                      child: Text(
                        right
                            ? lang.getString('answer_correct')
                            : '${lang.getString('answer_incorrect')}\n${lang.getString('correct_answer')} ${q.correctAnswer}',
                        style: TextStyle(
                          color: right ? AppTheme.success : AppTheme.error,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                    ),
                  ),
                ],
                if (_saveFailed)
                  Padding(
                    padding: const EdgeInsets.only(top: 12),
                    child: Semantics(
                      liveRegion: true,
                      child: Text(
                        lang.getString('completion_save_failed'),
                        style: TextStyle(color: AppTheme.error),
                      ),
                    ),
                  ),
                const SizedBox(height: 12),
                FilledButton(
                  onPressed: state.selected == null || _saving ? null : _act,
                  child: Text(
                    lang.getString(
                      _saving
                          ? 'lesson_loading'
                          : _saveFailed
                          ? 'try_again'
                          : state.submitted
                          ? isLast
                                ? 'see_results'
                                : 'continue'
                          : 'check_answer',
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

  Widget _answer(
    BuildContext context,
    LanguageService lang,
    int index,
    String option,
    bool correct,
  ) {
    final state = _checkpoint;
    final selected = state.selected == index;
    final revealed = state.submitted && (correct || selected);
    final foreground = revealed
        ? correct
              ? AppTheme.success
              : AppTheme.error
        : AppTheme.textPrimary;
    final background = revealed
        ? correct
              ? AppTheme.successSurface
              : AppTheme.errorSurface
        : selected
        ? AppTheme.primaryLight
        : AppTheme.surfaceColor;
    final icon = revealed
        ? correct
              ? Icons.check_circle_outline
              : Icons.cancel_outlined
        : selected
        ? Icons.radio_button_checked
        : Icons.radio_button_unchecked;
    final border = revealed
        ? foreground
        : selected
        ? AppTheme.action
        : AppTheme.border;
    final shape = RoundedRectangleBorder(
      borderRadius: BorderRadius.circular(10),
      side: BorderSide(color: border, width: selected ? 2 : 1),
    );

    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: Semantics(
        selected: selected,
        inMutuallyExclusiveGroup: true,
        value: revealed
            ? lang.getString(correct ? 'answer_correct' : 'answer_incorrect')
            : null,
        child: Material(
          color: background,
          shape: shape,
          child: ListTile(
            minTileHeight: 50,
            shape: shape,
            leading: Icon(icon, color: foreground),
            title: Text(
              option,
              textDirection: lessonTextDirection(option),
              style: TextStyle(color: foreground),
            ),
            onTap: state.submitted
                ? null
                : () => _update(
                    LessonCheckpoint(
                      index: state.index,
                      selected: index,
                      score: state.score,
                    ),
                  ),
          ),
        ),
      ),
    );
  }
}
