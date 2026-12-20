import 'dart:async';
import 'package:flutter/material.dart';
import '../../core/theme/lugani_motion.dart';
import '../../core/theme/lugani_tokens.dart';
import '../../widgets/lugani_learning.dart';
import 'package:shared_preferences/shared_preferences.dart';
import '../../core/localization/language_service.dart';
import '../../core/localization/target_language_service.dart';
import '../../core/routes/app_routes.dart';
import '../../core/theme/app_theme.dart';
import '../../models/lesson.dart';
import '../../services/auth_service.dart';
import '../../services/data_timeline.dart';
import '../../services/connectivity_service.dart';
import '../../services/lesson_api_service.dart';
import '../../services/lesson_checkpoint.dart';
import '../../services/progress_epoch.dart';
import '../../services/progress_service.dart';
import '../../services/sound_service.dart';
import '../../widgets/lesson_text.dart';
import 'lesson_interaction.dart';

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
  final _feedbackKey = GlobalKey();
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
  bool _exitApproved = false;
  bool _askingToExit = false;
  Future<bool> _checkpointWrite = Future.value(true);
  final _clock = Stopwatch()..start();
  int _checkedAt = -1000;

  bool get _current =>
      _session.isDataCurrent &&
      _languageVersion == TargetLanguageService().languageVersion &&
      (_prefs == null ||
          _epoch == ProgressEpoch.read(_prefs!, _session.ownerNamespace));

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
              summary.id,
              targetLanguage: _language,
            );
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

  bool _update(LessonCheckpoint expected, LessonCheckpoint next) {
    if (!_current ||
        _lesson == null ||
        !identical(_checkpoint, expected) ||
        identical(expected, next)) {
      return false;
    }
    setState(() => _checkpoint = next);
    _checkpointWrite = _store?.save(_lesson!, next) ?? Future.value(false);
    return true;
  }

  Future<void> _act(LessonCheckpoint state) async {
    final lesson = _lesson;
    if (!_current ||
        lesson == null ||
        state.selected == null ||
        _saving ||
        !identical(_checkpoint, state)) {
      return;
    }
    final question = lesson.questions[state.index];
    if (!state.submitted) {
      if (_update(state, checkLessonAnswer(state, question))) {
        _checkedAt = _clock.elapsedMilliseconds;
        WidgetsBinding.instance.addPostFrameCallback((_) {
          final panel = _feedbackKey.currentContext;
          if (mounted && panel != null) {
            unawaited(
              Scrollable.ensureVisible(
                panel,
                alignmentPolicy: ScrollPositionAlignmentPolicy.keepVisibleAtEnd,
                duration: LuganiMotion.duration(panel, LuganiMotion.component),
              ),
            );
          }
        });
        unawaited(
          SoundService().feedback(
            lessonAnswerIsCorrect(question, state.selected)
                ? LuganiFeedback.correct
                : LuganiFeedback.incorrect,
          ),
        );
      }
      return;
    }
    // The same rapid tap must not activate the Continue action revealed by Check.
    if (_clock.elapsedMilliseconds - _checkedAt <
        LuganiMotion.component.inMilliseconds) {
      return;
    }
    if (state.index + 1 < lesson.questions.length) {
      if (_update(
        state,
        LessonCheckpoint(index: state.index + 1, score: state.score),
      )) {
        if (_scroll.hasClients) _scroll.jumpTo(0);
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (mounted) _promptFocus.requestFocus();
        });
        unawaited(SoundService().feedback(LuganiFeedback.progress));
      }
      return;
    }

    setState(() {
      _saving = true;
      _saveFailed = false;
    });
    try {
      final progress = ProgressService();
      final previousLevel = progress.currentLevel;
      final previousStreak = progress.streak;
      final previousToday = progress.todayCompletionCount;
      final hadProgress = progress.hasAcknowledgedProgress;
      final saved = await progress.completeLesson(
        lesson.id,
        lesson.xpReward,
        lessonLanguage: lesson.targetLanguage,
        score: (100 * state.score / lesson.questions.length).round(),
      );
      if (!mounted || !_current) return;
      await _checkpointWrite;
      if (!mounted || !_current) return;
      await _store?.save(lesson, null);
      if (!mounted || !_current) return;
      if (saved) {
        final event = hadProgress && progress.currentLevel != previousLevel
            ? LuganiFeedback.levelUp
            : hadProgress && progress.streak > previousStreak
            ? LuganiFeedback.streak
            : previousToday == 0 && (progress.todayCompletionCount ?? 0) > 0
            ? LuganiFeedback.achievement
            : LuganiFeedback.lessonComplete;
        unawaited(SoundService().feedback(event));
      }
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
        unawaited(SoundService().feedback(LuganiFeedback.notification));
        setState(() {
          _saving = false;
          _saveFailed = true;
        });
      }
    }
  }

  bool get _hasAttempt => _checkpoint.index > 0 || _checkpoint.selected != null;

  void _leave() {
    final navigator = Navigator.of(context);
    if (navigator.canPop()) {
      navigator.pop();
    } else {
      unawaited(navigator.pushReplacementNamed(AppRoutes.lessons));
    }
  }

  Future<void> _requestExit() async {
    if (_saving || _askingToExit) return;
    if (!_hasAttempt || !_current) {
      _leave();
      return;
    }
    _askingToExit = true;
    final lang = LanguageService();
    final pendingWrite = _checkpointWrite;
    final saved = await pendingWrite;
    if (!mounted) return;
    if (!_current || _saving) {
      _askingToExit = false;
      return;
    }
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: Text(lang.getString('lesson_exit_title')),
        content: Text(
          lang.getString(
            saved && identical(_checkpointWrite, pendingWrite)
                ? 'lesson_exit_saved'
                : 'lesson_exit_unsaved',
          ),
        ),
        actions: [
          FilledButton(
            autofocus: true,
            onPressed: () => Navigator.pop(dialogContext, false),
            child: Text(lang.getString('lesson_keep_learning')),
          ),
          TextButton(
            onPressed: () => Navigator.pop(dialogContext, true),
            child: Text(lang.getString('lesson_exit_title')),
          ),
        ],
      ),
    );
    _askingToExit = false;
    if (confirmed != true || !mounted || _saving) return;
    setState(() => _exitApproved = true);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _leave();
    });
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
                  Text(
                    lang.getString(
                      _wrongLanguage
                          ? 'lesson_wrong_language'
                          : _locked
                          ? 'lesson_prerequisites_required'
                          : 'lesson_context_changed',
                    ),
                  ),
                  TextButton(
                    onPressed: () => Navigator.pushNamedAndRemoveUntil(
                      context,
                      AppRoutes.lessons,
                      (_) => false,
                    ),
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
        appBar: AppBar(
          title: Text(
            lang.getString(_loadFailed ? 'error_loading' : 'lessons'),
          ),
        ),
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
    final question = lesson.questions[state.index];
    final right = lessonAnswerIsCorrect(question, state.selected);
    final isLast = state.index + 1 == lesson.questions.length;
    final colors = LuganiTokens.of(context);
    final sound = SoundService();
    final connectivity = ConnectivityService();
    final questionNumber = state.index + 1;
    final steps = lesson.questions.length;
    return PopScope(
      canPop: _exitApproved || (!_hasAttempt && !_saving),
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) unawaited(_requestExit());
      },
      child: Scaffold(
        body: SafeArea(
          bottom: false,
          child: Column(
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(_inset, 8, _inset, 8),
                child: Center(
                  child: ConstrainedBox(
                    constraints: const BoxConstraints(maxWidth: 800),
                    child: Row(
                      children: [
                        IconButton(
                          tooltip: lang.getString('lesson_exit_title'),
                          onPressed: _saving ? null : _requestExit,
                          icon: const LuganiIcon('x'),
                        ),
                        const SizedBox(width: LuganiTokens.space),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                lesson.title,
                                maxLines: 2,
                                overflow: TextOverflow.ellipsis,
                                textDirection: lessonTextDirection(
                                  lesson.title,
                                ),
                                style: Theme.of(context).textTheme.labelLarge,
                              ),
                              const SizedBox(height: 6),
                              Row(
                                children: [
                                  Expanded(
                                    child: LuganiProgress(
                                      (state.index +
                                              (state.submitted ? 1 : 0)) /
                                          steps,
                                      lang.getString('lesson_progress'),
                                    ),
                                  ),
                                  const SizedBox(width: 8),
                                  Semantics(
                                    label:
                                        '${lang.getString('question_count')} $questionNumber / $steps',
                                    excludeSemantics: true,
                                    child: Text(
                                      '$questionNumber / $steps',
                                      textDirection: TextDirection.ltr,
                                      style: Theme.of(
                                        context,
                                      ).textTheme.labelSmall,
                                    ),
                                  ),
                                ],
                              ),
                            ],
                          ),
                        ),
                        const SizedBox(width: LuganiTokens.space),
                        ListenableBuilder(
                          listenable: sound,
                          builder: (context, _) => IconButton(
                            tooltip: lang.getString('sound_effects'),
                            isSelected: sound.isSoundEnabled,
                            onPressed: sound.toggleSound,
                            selectedIcon: const LuganiIcon('speaker-high'),
                            icon: const CustomPaint(
                              foregroundPainter: _MutedSpeaker(),
                              child: LuganiIcon('speaker-high'),
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              ),
              ListenableBuilder(
                listenable: connectivity,
                builder: (context, _) => connectivity.isOffline
                    ? Semantics(
                        liveRegion: true,
                        child: Text(lang.getString('offline_mode')),
                      )
                    : const SizedBox.shrink(),
              ),
              Expanded(
                child: Center(
                  child: ConstrainedBox(
                    constraints: const BoxConstraints(maxWidth: _canvasWidth),
                    child: ListView(
                      controller: _scroll,
                      padding: const EdgeInsets.fromLTRB(
                        _inset,
                        26,
                        _inset,
                        16,
                      ),
                      children: [
                        LuganiEntrance(
                          key: ValueKey(state.index),
                          duration: LuganiMotion.page,
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.stretch,
                            children: [
                              Semantics(
                                header: true,
                                child: Text(
                                  lang.getString(
                                    lessonInstruction(question.type),
                                  ),
                                  style: AppTheme.editorial(28),
                                ),
                              ),
                              const SizedBox(height: LuganiTokens.space),
                              DecoratedBox(
                                decoration: BoxDecoration(
                                  color: colors.hero,
                                  borderRadius: BorderRadius.circular(
                                    LuganiTokens.panelRadius,
                                  ),
                                ),
                                child: Padding(
                                  padding: const EdgeInsets.all(
                                    LuganiTokens.space,
                                  ),
                                  child: Focus(
                                    focusNode: _promptFocus,
                                    skipTraversal: true,
                                    child: Semantics(
                                      header: true,
                                      child: _prompt(lang, question, colors),
                                    ),
                                  ),
                                ),
                              ),
                              const SizedBox(height: 20),
                              for (var i = 0; i < question.options.length; i++)
                                _answer(context, lang, state, question, i),
                            ],
                          ),
                        ),
                        if (state.submitted) _feedback(lang, question, right),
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
                      ],
                    ),
                  ),
                ),
              ),
            ],
          ),
        ),
        bottomNavigationBar: DecoratedBox(
          decoration: BoxDecoration(
            color: Theme.of(context).scaffoldBackgroundColor,
            border: Border(top: BorderSide(color: AppTheme.border)),
          ),
          child: SafeArea(
            top: false,
            minimum: const EdgeInsets.symmetric(
              horizontal: _inset,
              vertical: 10,
            ),
            child: Center(
              heightFactor: 1,
              child: ConstrainedBox(
                constraints: const BoxConstraints(
                  maxWidth: _canvasWidth - 2 * _inset,
                ),
                child: SizedBox(
                  width: double.infinity,
                  child: FilledButton(
                    onPressed: state.selected == null || _saving
                        ? null
                        : () => _act(state),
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
                      textAlign: TextAlign.center,
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  static const _inset = LuganiTokens.space;
  static const _canvasWidth = 672.0;
  static const _controlRadius = 12.0;

  Widget _prompt(LanguageService lang, Question question, LuganiTokens colors) {
    final style = AppTheme.editorial(22);
    final direction = lessonTextDirection(question.question);
    if (question.type != 'fill_blank') {
      return Text(question.question, textDirection: direction, style: style);
    }
    return Text.rich(
      TextSpan(
        children: RegExp(r'_{2,}|[^_]+|_').allMatches(question.question).map((
          match,
        ) {
          final part = match.group(0)!;
          return part.startsWith('__')
              ? TextSpan(
                  text: part,
                  semanticsLabel: lang.getString('lesson_blank'),
                  style: TextStyle(color: colors.accent),
                )
              : TextSpan(text: part);
        }).toList(),
      ),
      textDirection: direction,
      style: style,
    );
  }

  Widget _feedback(LanguageService lang, Question question, bool right) {
    final foreground = right ? AppTheme.success : AppTheme.error;
    return LuganiEntrance(
      key: _feedbackKey,
      child: Semantics(
        liveRegion: true,
        child: DecoratedBox(
          decoration: BoxDecoration(
            color: right ? AppTheme.successSurface : AppTheme.errorSurface,
            borderRadius: BorderRadius.circular(_controlRadius),
          ),
          child: Padding(
            padding: const EdgeInsets.all(LuganiTokens.space),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                LuganiIcon(right ? 'check' : 'x', color: foreground),
                const SizedBox(width: 10),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        lang.getString(
                          right
                              ? 'answer_correct'
                              : 'lesson_incorrect_feedback',
                        ),
                        style: TextStyle(
                          color: foreground,
                          fontWeight: FontWeight.w800,
                        ),
                      ),
                      if (!right)
                        Text.rich(
                          TextSpan(
                            children: [
                              TextSpan(
                                text: '${lang.getString('correct_answer')} · ',
                              ),
                              TextSpan(
                                text: '\u2068${question.correctAnswer}\u2069',
                              ),
                            ],
                          ),
                          style: TextStyle(color: foreground),
                        ),
                    ],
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
    LessonCheckpoint state,
    Question question,
    int index,
  ) {
    final option = question.options[index];
    final correct = option == question.correctAnswer;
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
    final border = revealed
        ? foreground
        : selected
        ? AppTheme.action
        : AppTheme.border;
    final icon = revealed
        ? LuganiIcon(correct ? 'check' : 'x', color: foreground)
        : Icon(
            selected
                ? Icons.radio_button_checked
                : Icons.radio_button_unchecked,
            color: selected ? AppTheme.action : foreground,
            size: LuganiTokens.icon,
          );
    final radius = BorderRadius.circular(_controlRadius);

    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: Semantics(
        checked: selected,
        inMutuallyExclusiveGroup: true,
        value: revealed
            ? lang.getString(correct ? 'answer_correct' : 'answer_incorrect')
            : null,
        child: AnimatedContainer(
          duration: LuganiMotion.duration(context, LuganiMotion.hover),
          curve: LuganiMotion.curve,
          decoration: BoxDecoration(
            color: background,
            borderRadius: radius,
            border: Border.all(color: border, width: selected ? 2 : 1),
          ),
          child: Material(
            color: Colors.transparent,
            borderRadius: radius,
            clipBehavior: Clip.antiAlias,
            child: ListTile(
              minTileHeight: LuganiTokens.target,
              shape: RoundedRectangleBorder(borderRadius: radius),
              leading: ExcludeSemantics(child: icon),
              title: Text(
                option,
                textDirection: lessonTextDirection(option),
                style: TextStyle(color: foreground),
              ),
              onTap: state.submitted
                  ? null
                  : () {
                      if (_update(
                        state,
                        selectLessonOption(state, question, index),
                      )) {
                        unawaited(
                          SoundService().feedback(LuganiFeedback.select),
                        );
                      }
                    },
            ),
          ),
        ),
      ),
    );
  }
}

class _MutedSpeaker extends CustomPainter {
  const _MutedSpeaker();

  @override
  void paint(Canvas canvas, Size size) {
    canvas.drawLine(
      Offset(1, size.height - 1),
      Offset(size.width - 1, 1),
      Paint()
        ..color = AppTheme.textPrimary
        ..strokeWidth = 2,
    );
  }

  @override
  bool shouldRepaint(_MutedSpeaker oldDelegate) => true;
}
