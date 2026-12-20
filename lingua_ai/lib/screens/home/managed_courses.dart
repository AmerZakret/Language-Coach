import 'package:flutter/material.dart';
import '../../core/localization/language_service.dart';
import '../../core/routes/app_routes.dart';
import '../../core/theme/app_theme.dart';
import '../../core/theme/lugani_tokens.dart';
import '../../services/connectivity_service.dart';
import '../../services/learning_api.dart';
import '../../widgets/lesson_text.dart';
import '../../widgets/lugani_learning.dart';

class ManagedCourses extends StatefulWidget {
  const ManagedCourses({
    super.key,
    required this.language,
    required this.offline,
  });
  final String language;
  final bool offline;

  @override
  State<ManagedCourses> createState() => _ManagedCoursesState();
}

class _ManagedCoursesState extends State<ManagedCourses> {
  LearningApi _api = LearningApi();
  List<LearningJson> _courses = [];
  bool _busy = false;
  bool _error = false;
  int _revision = 0;

  String t(String key) => LanguageService().getString(key);
  String? _answered(Object? progress) {
    if (progress is! LearningJson) return null;
    final answered = progress['answered'];
    final total = progress['total'];
    if (answered is! int || total is! int) return null;
    return t(
      'learning_answered',
    ).replaceAll('{answered}', '$answered').replaceAll('{total}', '$total');
  }

  String _assessmentLabel(String key, LearningJson? assessment) {
    final progress = assessment?['progress'];
    return progress is LearningJson
        ? '${t(key)} · ${progress['answered']}/${progress['total']}'
        : t(key);
  }

  String _text(dynamic localized) {
    if (localized is! Map) return '';
    return (localized[LanguageService().currentLanguage] ?? localized['en'])
        as String;
  }

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void didUpdateWidget(covariant ManagedCourses oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.language != oldWidget.language ||
        oldWidget.offline != widget.offline) {
      _load();
    }
  }

  Future<void> _load() async {
    final request = ++_revision;
    _api = LearningApi();
    if (!_api.available) return;
    try {
      final courses = await _api.catalog(
        widget.language,
        offline: widget.offline,
      );
      if (mounted && request == _revision && _api.isCurrent) {
        setState(() => _courses = courses);
      }
    } catch (_) {
      // Older servers and local-only sessions keep using the legacy catalog.
    }
  }

  Future<void> _enroll(String id) async {
    if (_busy || widget.offline) return;
    setState(() {
      _busy = true;
      _error = false;
    });
    try {
      await _api.enroll(id);
      await _load();
    } catch (_) {
      if (mounted) setState(() => _error = true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _open(LearningActivity activity) async {
    if (widget.offline || ConnectivityService().isOffline || !_api.isCurrent) {
      return;
    }
    if (activity.kind == 'skip') {
      final agreed = await showDialog<bool>(
        context: context,
        builder: (dialog) => AlertDialog(
          title: Text(t('learning_skip')),
          content: Text(t('learning_skip_consequences')),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(dialog, false),
              child: Text(t('cancel')),
            ),
            FilledButton(
              onPressed: () => Navigator.pop(dialog, true),
              child: Text(t('start')),
            ),
          ],
        ),
      );
      if (agreed != true) return;
    }
    if (!mounted || !_api.isCurrent || ConnectivityService().isOffline) return;
    await Navigator.pushNamed(
      context,
      AppRoutes.managedLearning,
      arguments: activity,
    );
    if (mounted) await _load();
  }

  void _history(LearningJson course) {
    showDialog<void>(
      context: context,
      builder: (_) => _LearningHistory(api: _api, course: course),
    );
  }

  @override
  Widget build(BuildContext context) {
    if (!_api.isCurrent) return const SizedBox.shrink();
    final disabled = widget.offline || _busy;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (_error)
          Semantics(liveRegion: true, child: Text(t('learning_failed'))),
        for (final course in _courses) ...[
          Wrap(
            alignment: WrapAlignment.spaceBetween,
            crossAxisAlignment: WrapCrossAlignment.center,
            spacing: LuganiTokens.space,
            children: [
              Text(_text(course['title']), style: AppTheme.editorial(25)),
              if (course['canEnroll'] == true)
                FilledButton(
                  onPressed: disabled
                      ? null
                      : () => _enroll(course['id'] as String),
                  child: Text(t('learning_enroll')),
                ),
              if (course['enrolled'] == true)
                OutlinedButton(
                  onPressed: disabled ? null : () => _history(course),
                  child: Text(t('learning_history')),
                ),
            ],
          ),
          if (course['passed'] == true) Text(t('learning_course_passed')),
          if (course['enrolled'] != true && course['canEnroll'] != true)
            Text(t('learning_enrollment_required')),
          if (widget.offline) Text(t('learning_online')),
          const SizedBox(height: LuganiTokens.space),
          for (final unit in (course['units'] as List).cast<LearningJson>())
            _unit(course, unit, disabled),
          const SizedBox(height: LuganiTokens.space),
        ],
      ],
    );
  }

  Widget _unit(LearningJson course, LearningJson unit, bool disabled) {
    final color = LuganiTokens.of(context);
    final lessons = (unit['lessons'] as List).cast<LearningJson>();
    final title = _text(unit['title']);
    final open = unit['available'] == true;
    final checkpoint = unit['checkpoint'] as LearningJson;
    final skip = unit['skip'] as LearningJson?;
    final courseId = course['id'] as String;
    final unitId = unit['id'] as String;
    final next = course['next'] as LearningJson?;
    final passed = unit['passedVia'] != null;
    final shape = RoundedRectangleBorder(
      borderRadius: BorderRadius.circular(LuganiTokens.panelRadius),
    );
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: Material(
        color: passed ? AppTheme.successSurface : color.hero,
        shape: shape,
        clipBehavior: Clip.antiAlias,
        child: ExpansionTile(
          key: PageStorageKey('$courseId:$unitId'),
          initiallyExpanded: next?['unitId'] == unitId,
          shape: shape,
          collapsedShape: shape,
          leading: SizedBox(
            width: 56,
            child: LuganiArt(
              passed ? 'trophy' : unit['illustration'] as String,
              height: 44,
            ),
          ),
          title: Text(
            title,
            style: AppTheme.editorial(19),
            textDirection: lessonTextDirection(title),
          ),
          subtitle: Text(
            passed
                ? t(
                    unit['passedVia'] == 'skip'
                        ? 'learning_assessed'
                        : 'learning_passed',
                  )
                : '${unit['completedCount']} / ${lessons.length} ${open ? '' : '· ${t('locked')}'}',
          ),
          childrenPadding: const EdgeInsets.all(LuganiTokens.space),
          children: [
            Align(
              alignment: AlignmentDirectional.centerStart,
              child: Text(_text(unit['description'])),
            ),
            if ((unit['missingUnits'] as List).isNotEmpty)
              Align(
                alignment: AlignmentDirectional.centerStart,
                child: Text(
                  '${t('learning_requires')} ${(course['units'] as List).cast<LearningJson>().where((other) => (unit['missingUnits'] as List).contains(other['id'])).map((other) => _text(other['title'])).join(', ')}',
                ),
              ),
            for (final item in lessons)
              ListTile(
                contentPadding: EdgeInsets.zero,
                leading: LuganiIcon(
                  item['passed'] == true
                      ? 'check'
                      : item['available'] == true
                      ? 'book-open'
                      : 'lock-simple',
                ),
                title: Text(
                  _text(item['title']),
                  textDirection: lessonTextDirection(_text(item['title'])),
                ),
                subtitle: Text(
                  [
                    t(
                      item['required'] == true
                          ? 'learning_required'
                          : 'learning_optional',
                    ),
                    if (item['bestBasisPoints'] is int)
                      '${t('learning_best')} ${learningScore(item['bestBasisPoints'] as int)}',
                    if (_answered(item['progress']) case final String answered)
                      answered,
                    if ((item['missingLessons'] as List).isNotEmpty)
                      '${t('learning_requires')} ${lessons.where((other) => (item['missingLessons'] as List).contains(other['id'])).map((other) => _text(other['title'])).join(', ')}',
                  ].join(' · '),
                ),
                trailing: item['available'] != true
                    ? null
                    : TextButton(
                        onPressed: disabled
                            ? null
                            : () => _open(
                                LearningActivity(
                                  courseId,
                                  unitId,
                                  'lesson',
                                  lessonId: item['id'] as String,
                                  title: _text(item['title']),
                                ),
                              ),
                        child: Text(
                          t(
                            item['inProgress'] == true
                                ? 'continue'
                                : item['passed'] == true
                                ? 'review'
                                : 'start',
                          ),
                        ),
                      ),
              ),
            if (open && checkpoint['available'] != true)
              Text(
                t('learning_checkpoint_remaining').replaceAll(
                  '{count}',
                  '${(unit['missingRequired'] as List).length}',
                ),
              ),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                if (checkpoint['available'] == true)
                  FilledButton(
                    onPressed: disabled
                        ? null
                        : () => _open(
                            LearningActivity(courseId, unitId, 'checkpoint'),
                          ),
                    child: Text(
                      _assessmentLabel('learning_checkpoint', checkpoint),
                    ),
                  ),
                if (skip?['available'] == true)
                  OutlinedButton(
                    onPressed: disabled
                        ? null
                        : () =>
                              _open(LearningActivity(courseId, unitId, 'skip')),
                    child: Text(_assessmentLabel('learning_skip', skip)),
                  ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

class _LearningHistory extends StatefulWidget {
  const _LearningHistory({required this.api, required this.course});
  final LearningApi api;
  final LearningJson course;
  @override
  State<_LearningHistory> createState() => _LearningHistoryState();
}

class _LearningHistoryState extends State<_LearningHistory> {
  final _entries = <LearningJson>[];
  bool _loading = false;
  bool _error = false;
  bool _more = true;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    if (_loading) return;
    setState(() {
      _loading = true;
      _error = false;
    });
    try {
      final rows = await widget.api.history(
        widget.course['id'] as String,
        _entries.isEmpty ? null : _entries.last['id'] as String,
      );
      if (mounted) {
        setState(() {
          _entries.addAll(rows);
          _more = rows.length == 30;
        });
      }
    } catch (_) {
      if (mounted) setState(() => _error = true);
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final t = LanguageService().getString;
    return AlertDialog(
      title: Text(t('learning_history')),
      content: SizedBox(
        width: 320,
        child: SingleChildScrollView(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisSize: MainAxisSize.min,
            children: [
              if (_loading) const LinearProgressIndicator(),
              if (_error) Text(t('learning_failed')),
              if (!_loading && !_error && _entries.isEmpty)
                Text(t('learning_no_attempts')),
              for (final row in _entries)
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 4),
                  child: Text(
                    '${t('learning_${row['kind']}')} · ${learningScore(row['result']['basisPoints'] as int)} · '
                    '${t(row['result']['passed'] == true ? 'learning_passed' : 'learning_try_again')}',
                  ),
                ),
              if (!_loading && (_more || _error))
                TextButton(onPressed: _load, child: Text(t('learning_more'))),
            ],
          ),
        ),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.pop(context),
          child: Text(t('cancel')),
        ),
      ],
    );
  }
}
