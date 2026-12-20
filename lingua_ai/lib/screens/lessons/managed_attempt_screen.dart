import 'package:flutter/material.dart';
import '../../core/localization/language_service.dart';
import '../../core/routes/app_routes.dart';
import '../../core/theme/app_theme.dart';
import '../../core/theme/lugani_motion.dart';
import '../../core/theme/lugani_tokens.dart';
import '../../services/api_response.dart';
import '../../services/connectivity_service.dart';
import '../../services/learning_api.dart';
import '../../services/sound_service.dart';
import '../../widgets/lesson_text.dart';
import '../../widgets/lugani_learning.dart';
import 'lesson_interaction.dart';

class ManagedAttemptScreen extends StatefulWidget {
  const ManagedAttemptScreen({super.key});

  @override
  State<ManagedAttemptScreen> createState() => _ManagedAttemptScreenState();
}

class _ManagedAttemptScreenState extends State<ManagedAttemptScreen> {
  final _api = LearningApi();
  final _connection = ConnectivityService();
  final _sound = SoundService();
  final _scroll = ScrollController();
  LearningJson? _attempt;
  bool _busy = false;
  bool _checked = false;
  bool _review = false;
  int? _selected;
  String? _error;

  String t(String key) => LanguageService().getString(key);

  @override
  void dispose() {
    _scroll.dispose();
    super.dispose();
  }

  Future<void> _request(
    Future<LearningJson> Function() send, {
    bool check = false,
    bool finish = false,
  }) async {
    if (_busy || _connection.isOffline || !_api.isCurrent) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final attempt = await send();
      if (!mounted || !_api.isCurrent) return;
      setState(() {
        _attempt = attempt;
        _checked = check && attempt['feedback'] != null;
        _selected = null;
        _review = false;
      });
      if (check) {
        final feedback = attempt['feedback'] as LearningJson?;
        await _sound.feedback(
          feedback == null
              ? LuganiFeedback.confirm
              : feedback['correct'] == true
              ? LuganiFeedback.correct
              : LuganiFeedback.incorrect,
        );
      }
      if (finish) {
        await _sound.feedback(
          attempt['result']['passed'] == true
              ? LuganiFeedback.lessonComplete
              : LuganiFeedback.confirm,
        );
      }
    } catch (error) {
      if (mounted && _api.isCurrent) {
        setState(
          () => _error = switch (error is ApiException ? error.code : null) {
            'LEARNING_LOCKED' => 'learning_locked',
            'LEARNING_REVISION_CHANGED' ||
            'LEARNING_CONTENT_UNAVAILABLE' => 'learning_version',
            _ => 'learning_failed',
          },
        );
      }
    } finally {
      if (mounted && _api.isCurrent) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final activity = ModalRoute.of(context)?.settings.arguments;
    if (activity is! LearningActivity || !_api.isCurrent) {
      return Scaffold(
        appBar: AppBar(),
        body: SafeArea(
          child: Center(
            child: Padding(
              padding: const EdgeInsets.all(LuganiTokens.space),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(t('learning_server_saved'), textAlign: TextAlign.center),
                  const SizedBox(height: LuganiTokens.space),
                  FilledButton(
                    onPressed: () => Navigator.pushReplacementNamed(
                      context,
                      AppRoutes.lessons,
                    ),
                    child: Text(t('lessons')),
                  ),
                ],
              ),
            ),
          ),
        ),
      );
    }
    return ListenableBuilder(
      listenable: Listenable.merge([_connection, _sound]),
      builder: (context, _) => _workspace(context, activity),
    );
  }

  Widget _workspace(BuildContext context, LearningActivity activity) {
    final attempt = _attempt;
    final feedback = _checked ? (attempt?['feedback'] as LearningJson?) : null;
    final exercise =
        (feedback?['exercise'] ?? attempt?['current']) as LearningJson?;
    final result = attempt?['result'] as LearningJson?;
    final colors = LuganiTokens.of(context);
    final title = activity.title ?? t('learning_${activity.kind}');
    final offline = _connection.isOffline;
    final disabled = offline || _busy;
    final compatible =
        exercise == null ||
        (exercise['revision'] == 1 && exercise['kind'] == 'single_choice');
    final options = exercise == null
        ? const <String>[]
        : (exercise['choices'] as List).cast<String>();

    return Scaffold(
      appBar: AppBar(
        leading: IconButton(
          tooltip: t('lesson_exit_title'),
          icon: const LuganiIcon('x'),
          onPressed: _busy ? null : () => Navigator.maybePop(context),
        ),
        title: Text(
          title,
          textDirection: lessonTextDirection(title),
          maxLines: 2,
          overflow: TextOverflow.ellipsis,
        ),
        actions: [
          IconButton(
            tooltip: t('sound_effects'),
            isSelected: _sound.isSoundEnabled,
            onPressed: _sound.toggleSound,
            icon: const Icon(Icons.volume_off_outlined),
            selectedIcon: const LuganiIcon('speaker-high'),
          ),
        ],
      ),
      body: SafeArea(
        bottom: false,
        child: Align(
          alignment: Alignment.topCenter,
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 672),
            child: ListView(
              controller: _scroll,
              padding: const EdgeInsets.all(LuganiTokens.space),
              children: [
                if (offline)
                  Semantics(
                    liveRegion: true,
                    child: Text(t('learning_online')),
                  ),
                if (result != null) ...[
                  _result(activity, attempt!, result, disabled),
                ] else ...[
                  if (attempt != null)
                    LuganiProgress(
                      (attempt['answered'] as int) / (attempt['total'] as int),
                      t('lesson_progress'),
                    ),
                  const SizedBox(height: LuganiTokens.space),
                  LuganiEntrance(
                    key: ValueKey(exercise?['id']),
                    duration: LuganiMotion.page,
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        Semantics(
                          header: true,
                          child: Text(
                            exercise != null && compatible
                                ? t(
                                    lessonInstruction(
                                      exercise['label'] as String? ??
                                          'multiple_choice',
                                    ),
                                  )
                                : title,
                            style: AppTheme.editorial(27),
                          ),
                        ),
                        const SizedBox(height: LuganiTokens.space),
                        if (attempt == null)
                          Text(
                            t(
                              activity.kind == 'skip'
                                  ? 'learning_skip_consequences'
                                  : 'learning_server_saved',
                            ),
                          ),
                        if (!compatible) Text(t('learning_version')),
                        if (attempt != null && exercise == null)
                          Text(t('learning_ready_finish')),
                        if (exercise != null && compatible) ...[
                          Text(
                            '${t('question_count')} ${(attempt!['answered'] as int) + (feedback == null ? 1 : 0)} / ${attempt['total']}',
                          ),
                          const SizedBox(height: 8),
                          DecoratedBox(
                            decoration: BoxDecoration(
                              color: colors.hero,
                              borderRadius: BorderRadius.circular(
                                LuganiTokens.panelRadius,
                              ),
                            ),
                            child: Padding(
                              padding: const EdgeInsets.all(LuganiTokens.space),
                              child: Text(
                                exercise['prompt'] as String,
                                textDirection: lessonTextDirection(
                                  exercise['prompt'] as String,
                                ),
                                style: AppTheme.editorial(22),
                              ),
                            ),
                          ),
                          const SizedBox(height: LuganiTokens.space),
                          for (final (index, option) in options.indexed)
                            _option(context, option, index, feedback),
                        ],
                      ],
                    ),
                  ),
                  if (feedback != null)
                    LuganiEntrance(
                      child: Semantics(
                        liveRegion: true,
                        child: Container(
                          decoration: BoxDecoration(
                            color: feedback['correct'] == true
                                ? AppTheme.successSurface
                                : AppTheme.errorSurface,
                            borderRadius: BorderRadius.circular(12),
                          ),
                          padding: const EdgeInsets.all(LuganiTokens.space),
                          child: Row(
                            children: [
                              LuganiIcon(
                                feedback['correct'] == true ? 'check' : 'x',
                              ),
                              const SizedBox(width: 8),
                              Expanded(
                                child: Text(
                                  feedback['explanation'] as String? ??
                                      t(
                                        feedback['correct'] == true
                                            ? 'answer_correct'
                                            : 'lesson_incorrect_feedback',
                                      ),
                                ),
                              ),
                            ],
                          ),
                        ),
                      ),
                    ),
                ],
                if (_error != null)
                  Semantics(
                    liveRegion: true,
                    child: Padding(
                      padding: const EdgeInsets.only(top: LuganiTokens.space),
                      child: Text(
                        t(_error!),
                        style: TextStyle(color: AppTheme.error),
                      ),
                    ),
                  ),
              ],
            ),
          ),
        ),
      ),
      bottomNavigationBar: result != null
          ? null
          : SafeArea(
              top: false,
              minimum: const EdgeInsets.all(LuganiTokens.space),
              child: Center(
                heightFactor: 1,
                child: ConstrainedBox(
                  constraints: const BoxConstraints(maxWidth: 640),
                  child: SizedBox(
                    width: double.infinity,
                    child: FilledButton(
                      onPressed:
                          disabled ||
                              !compatible ||
                              (exercise != null &&
                                  feedback == null &&
                                  _selected == null)
                          ? null
                          : () {
                              if (attempt == null) {
                                _request(() => _api.start(activity));
                              } else if (feedback != null) {
                                setState(() => _checked = false);
                                if (_scroll.hasClients) _scroll.jumpTo(0);
                              } else if (exercise == null) {
                                _request(
                                  () => _api.finish(attempt['id'] as String),
                                  finish: true,
                                );
                              } else {
                                final choice = _selected!;
                                _request(
                                  () => _api.answer(
                                    attempt['id'] as String,
                                    exercise,
                                    choice,
                                  ),
                                  check: true,
                                );
                              }
                            },
                      child: Text(
                        t(
                          _busy
                              ? 'loading'
                              : attempt == null
                              ? 'learning_start_or_resume'
                              : feedback != null
                              ? 'continue'
                              : exercise == null
                              ? 'see_results'
                              : 'check_answer',
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            ),
    );
  }

  Widget _option(
    BuildContext context,
    String option,
    int index,
    LearningJson? feedback,
  ) {
    final selected = index == (feedback?['selected'] ?? _selected);
    final correct = index == feedback?['correctChoice'];
    final wrong = selected && feedback != null && !correct;
    final foreground = correct
        ? AppTheme.success
        : wrong
        ? AppTheme.error
        : AppTheme.textPrimary;
    final radius = BorderRadius.circular(12);
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: Semantics(
        checked: selected,
        inMutuallyExclusiveGroup: true,
        value: correct
            ? t('answer_correct')
            : wrong
            ? t('answer_incorrect')
            : null,
        child: AnimatedContainer(
          duration: LuganiMotion.duration(context, LuganiMotion.hover),
          decoration: BoxDecoration(
            borderRadius: radius,
            border: Border.all(
              color: correct || wrong
                  ? foreground
                  : selected
                  ? AppTheme.action
                  : AppTheme.border,
            ),
            color: correct
                ? AppTheme.successSurface
                : wrong
                ? AppTheme.errorSurface
                : selected
                ? AppTheme.primaryLight
                : AppTheme.surfaceColor,
          ),
          child: Material(
            color: Colors.transparent,
            borderRadius: radius,
            child: ListTile(
              minTileHeight: LuganiTokens.target,
              title: Text(
                option,
                textDirection: lessonTextDirection(option),
                style: TextStyle(color: foreground),
              ),
              leading: correct || wrong
                  ? LuganiIcon(correct ? 'check' : 'x', color: foreground)
                  : Icon(
                      selected
                          ? Icons.radio_button_checked
                          : Icons.radio_button_unchecked,
                      color: foreground,
                    ),
              onTap: feedback != null || _busy
                  ? null
                  : () {
                      if (_selected == index) return;
                      setState(() => _selected = index);
                      _sound.feedback(LuganiFeedback.select);
                    },
            ),
          ),
        ),
      ),
    );
  }

  Widget _result(
    LearningActivity activity,
    LearningJson attempt,
    LearningJson result,
    bool disabled,
  ) {
    final passed = result['passed'] == true;
    final mistakes = (attempt['review'] as List).cast<LearningJson>();
    final objectives = (attempt['objectives'] as List).cast<String>();
    return LuganiEntrance(
      duration: LuganiMotion.celebration,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (passed) const LuganiArt('trophy', height: 140),
          Semantics(
            header: true,
            child: Text(
              t(passed ? 'learning_passed' : 'learning_try_again'),
              textAlign: TextAlign.center,
              style: AppTheme.editorial(32),
            ),
          ),
          const SizedBox(height: LuganiTokens.space),
          Text(
            '${t('lesson_accuracy')} ${learningScore(result['basisPoints'] as int)}'
            ' · ${t('learning_threshold')} ${result['threshold']}%',
            textAlign: TextAlign.center,
          ),
          Text(
            '${t('lesson_correct_count')} ${result['correct']} / ${attempt['total']}',
            textAlign: TextAlign.center,
          ),
          if ((result['xpEarned'] as int) > 0)
            Text(
              '${t('learning_earned')} ${result['xpEarned']} XP',
              textAlign: TextAlign.center,
            ),
          if (objectives.isNotEmpty)
            Text(
              '${t('learning_objectives')} · ${objectives.join(' · ')}',
              textAlign: TextAlign.center,
            ),
          const SizedBox(height: LuganiTokens.space),
          FilledButton(
            onPressed: () => Navigator.maybePop(context),
            child: Text(t('lessons')),
          ),
          const SizedBox(height: 8),
          OutlinedButton(
            onPressed: disabled
                ? null
                : () => _request(
                    () => _api.start(activity, attempt['id'] as String),
                  ),
            child: Text(t('try_again')),
          ),
          if (mistakes.isNotEmpty)
            TextButton(
              onPressed: () => setState(() => _review = !_review),
              child: Text(t('learning_review')),
            ),
          if (_review)
            for (final mistake in mistakes)
              ListTile(
                title: Text(
                  mistake['exercise']['prompt'] as String,
                  textDirection: lessonTextDirection(
                    mistake['exercise']['prompt'] as String,
                  ),
                ),
                subtitle: Text(
                  mistake['exercise']['choices'][mistake['correctChoice']]
                      as String,
                ),
              ),
        ],
      ),
    );
  }
}
