import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../../core/localization/language_service.dart';
import '../../core/localization/target_language.dart';
import '../../core/localization/target_language_service.dart';
import '../../core/routes/app_routes.dart';
import '../../core/theme/app_theme.dart';
import '../../core/theme/lugani_motion.dart';
import '../../core/theme/lugani_tokens.dart';
import '../../services/progress_snapshot.dart';
import '../../models/lesson.dart';
import '../../services/auth_service.dart';
import '../../services/connectivity_service.dart';
import '../../services/flashcard_service.dart';
import '../../services/learning_api.dart';
import '../../services/lesson_api_service.dart';
import '../../services/progress_insights.dart';
import '../../services/progress_service.dart';
import '../../services/sound_service.dart';
import '../../services/theme_service.dart';
import '../../services/xp_level.dart';
import '../../widgets/lugani_learning.dart';
import '../../widgets/progress/milestone_badge.dart';

/// Progress: overview, activity and achievements (learning milestones) for the
/// current owner and learning language. Read-only: it never writes progress,
/// XP or achievement records.
class ProgressScreen extends StatefulWidget {
  const ProgressScreen({super.key, this.initialTab = 0});
  final int initialTab;

  @override
  State<ProgressScreen> createState() => _ProgressScreenState();
}

class _ProgressScreenState extends State<ProgressScreen> {
  final _lang = LanguageService();
  final _target = TargetLanguageService();
  final _auth = AuthService();
  final _progress = ProgressService();
  final _cards = FlashcardService();
  final _connectivity = ConnectivityService();
  late int _tab = widget.initialTab.clamp(0, 2);
  String? _loadedScope;
  List<LearningJson>? _courses;
  bool _coursesFromServer = false;
  List<Lesson>? _lessons;
  bool _lessonsUnavailable = false;
  String? _celebration;
  String? _celebrationScope;
  Timer? _celebrationTimer;

  String t(String key) => _lang.getString(key);

  String get _scope =>
      '${_auth.localStorageNamespace}|${_target.currentLanguage}|${_auth.token.isNotEmpty}';

  @override
  void initState() {
    super.initState();
    for (final listenable in [_auth, _target, _connectivity]) {
      listenable.addListener(_scopeChanged);
    }
    _load();
  }

  @override
  void dispose() {
    for (final listenable in [_auth, _target, _connectivity]) {
      listenable.removeListener(_scopeChanged);
    }
    _celebrationTimer?.cancel();
    super.dispose();
  }

  void _scopeChanged() {
    if (_loadedScope != _scope) _load();
  }

  Future<void> _load() async {
    final scope = _scope;
    final language = _target.currentLanguage;
    final session = _auth.captureSession();
    bool current() => mounted && session.isDataCurrent && _scope == scope;
    setState(() {
      _loadedScope = scope;
      _courses = null;
      _lessons = null;
      _lessonsUnavailable = false;
    });
    final api = LearningApi();
    final offline = _connectivity.isOffline;
    if (!api.available) {
      if (current()) setState(() => _coursesFromServer = false);
    } else {
      try {
        final courses = await api.catalog(
          TargetLanguage.code(language),
          offline: offline,
        );
        if (current()) {
          setState(() {
            _courses = courses;
            _coursesFromServer = !offline;
          });
        }
      } catch (_) {
        if (current()) setState(() => _courses = null);
      }
    }
    try {
      final lessons = await LessonApiService().fetchLessons(language);
      if (current()) setState(() => _lessons = lessons);
    } catch (_) {
      if (current()) setState(() => _lessonsUnavailable = true);
    }
  }

  void _select(int tab) {
    if (tab == _tab) return;
    unawaited(SoundService().feedback(LuganiFeedback.select));
    setState(() => _tab = tab);
  }

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: Listenable.merge([
        _lang,
        _target,
        _auth,
        _progress,
        _cards,
        _connectivity,
        ThemeService(),
      ]),
      builder: (context, _) {
        final data = ProgressSnapshot.from(
          progress: _progress,
          cards: _cards.allCards,
          courses: _loadedScope == _scope ? _courses : null,
          coursesLoaded: _loadedScope == _scope && (_courses != null || !LearningApi().available),
        );
        _maybeCelebrate(data);
        final languageName = t('lang_${TargetLanguage.name(_target.currentLanguage).toLowerCase()}');
        return Scaffold(
          appBar: AppBar(title: Text(t('progress'))),
          body: SafeArea(
            top: false,
            child: Stack(
              children: [
                Align(
                  alignment: Alignment.topCenter,
                  child: ConstrainedBox(
                    constraints: const BoxConstraints(maxWidth: 1120),
                    child: ListView(
                      padding: const EdgeInsets.fromLTRB(18, 10, 18, 32),
                      children: [
                        _header(languageName),
                        if (_progress.hasAcknowledgedProgress == false && _auth.isGuest)
                          _Note(t('pg_guest')),
                        if (_cards.syncFailed) _Note(t('pg_error'), warning: true),
                        const SizedBox(height: 14),
                        _ProgressTabs(
                          labels: [t('pg_tab_overview'), t('pg_tab_activity'), t('pg_tab_achievements')],
                          selected: _tab,
                          onSelect: _select,
                        ),
                        const SizedBox(height: 16),
                        AnimatedSwitcher(
                          duration: LuganiMotion.duration(context, LuganiMotion.page),
                          switchInCurve: LuganiMotion.curve,
                          transitionBuilder: (child, animation) => FadeTransition(
                            opacity: animation,
                            child: SlideTransition(
                              position: Tween(begin: const Offset(0, .015), end: Offset.zero).animate(animation),
                              child: child,
                            ),
                          ),
                          child: KeyedSubtree(
                            key: ValueKey(_tab),
                            child: switch (_tab) {
                              0 => _overview(data),
                              1 => _activity(data, languageName),
                              _ => _achievements(data, languageName),
                            },
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
                if (_celebration != null && _celebrationScope == _scope)
                  _CelebrationToast(
                    status: data.statuses.firstWhere((s) => s.id == _celebration),
                    onClose: () => setState(() => _celebration = null),
                  ),
              ],
            ),
          ),
        );
      },
    );
  }

  Widget _header(String languageName) => Wrap(
    alignment: WrapAlignment.spaceBetween,
    crossAxisAlignment: WrapCrossAlignment.end,
    runSpacing: 8,
    spacing: 12,
    children: [
      Text(
        t('pg_subtitle').replaceAll('{language}', languageName),
        style: TextStyle(color: AppTheme.textSecondary),
      ),
      _Pill(icon: 'globe', label: languageName),
    ],
  );

  void _maybeCelebrate(ProgressSnapshot data) {
    final scope = _scope;
    final confirmed = _progress.hasAcknowledgedProgress &&
        _connectivity.isOnline &&
        !_cards.syncFailed &&
        _coursesFromServer &&
        data.coursesKnown;
    if (!confirmed) return;
    final signature = data.statuses.map((s) => '${s.id}:${s.state.name}').join('|');
    if (_lastCelebrationCheck == '$scope#$signature') return;
    _lastCelebrationCheck = '$scope#$signature';
    final key = 'lugani_progress_milestones_v1:${_auth.localStorageNamespace}:${_target.currentLanguage}';
    unawaited(() async {
      final prefs = await SharedPreferences.getInstance();
      if (!mounted || _scope != scope) return;
      List<String>? seen;
      try {
        final raw = prefs.getString(key);
        seen = raw == null ? null : (jsonDecode(raw) as List).cast<String>();
      } catch (_) {
        seen = null;
      }
      final result = newlyEarned(data.statuses, seen);
      final baseline = result.baseline;
      if (baseline == null) return;
      await prefs.setString(key, jsonEncode(baseline));
      if (!mounted || _scope != scope || result.celebrate.isEmpty) return;
      _celebrationTimer?.cancel();
      _celebrationTimer = Timer(const Duration(milliseconds: 320), () {
        if (!mounted || _scope != scope) return;
        setState(() {
          _celebration = result.celebrate.first;
          _celebrationScope = scope;
        });
        unawaited(SoundService().feedback(LuganiFeedback.achievement));
        _celebrationTimer = Timer(const Duration(milliseconds: 4500), () {
          if (mounted) setState(() => _celebration = null);
        });
      });
    }());
  }

  String? _lastCelebrationCheck;

  bool get _wide => MediaQuery.sizeOf(context).width >= 980;

  // Charts measure their own width, so wide pairs align to the top rather
  // than forcing intrinsic heights through a LayoutBuilder.
  Widget _pair(Widget first, Widget second, {int firstFlex = 7, int secondFlex = 4}) => _wide
      ? Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Expanded(flex: firstFlex, child: first),
            const SizedBox(width: 16),
            Expanded(flex: secondFlex, child: second),
          ],
        )
      : Column(children: [first, const SizedBox(height: 16), second]);

  Widget _overview(ProgressSnapshot data) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      if (data.newLearner) ...[_Welcome(t), const SizedBox(height: 16)],
      _KeyStats(data: data, t: t),
      const SizedBox(height: 16),
      _pair(_ActivityChartCard(index: data.index, t: t), _StreakCard(data: data, t: t)),
      const SizedBox(height: 16),
      _pair(
        _JourneyCard(
          t: t,
          courses: data.courses,
          loading: !data.coursesKnown && LearningApi().available || (_lessons == null && !_lessonsUnavailable),
          lessons: _lessons ?? const [],
          completed: _progress.completedLessonIds,
        ),
        _MilestonePreview(statuses: data.statuses, t: t, onViewAll: () => _select(2)),
        firstFlex: 1,
        secondFlex: 1,
      ),
    ],
  );

  Widget _activity(ProgressSnapshot data, String languageName) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      _HeatmapCard(index: data.index, t: t, languageName: languageName),
      const SizedBox(height: 16),
      _pair(_WeekCard(index: data.index, t: t), _RecordsCard(index: data.index, t: t), firstFlex: 1, secondFlex: 1),
    ],
  );

  Widget _achievements(ProgressSnapshot data, String languageName) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      _Note(t('pg_milestones_note').replaceAll('{language}', languageName)),
      const SizedBox(height: 12),
      _MilestoneCollection(statuses: data.statuses, t: t),
    ],
  );
}

/// Every number on the screen, derived once per build from existing state.
// ----- Shared pieces ----------------------------------------------------------

typedef _T = String Function(String key);

String _number(BuildContext context, int value) {
  final digits = value.abs().toString();
  final grouped = StringBuffer();
  for (var i = 0; i < digits.length; i++) {
    if (i > 0 && (digits.length - i) % 3 == 0) {
      grouped.write(LanguageService().currentLanguage == 'tr' ? '.' : ',');
    }
    grouped.write(digits[i]);
  }
  return '${value < 0 ? '-' : ''}$grouped';
}

const _monthsEn = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const _monthsTr = ['Oca', 'Şub', 'Mar', 'Nis', 'May', 'Haz', 'Tem', 'Ağu', 'Eyl', 'Eki', 'Kas', 'Ara'];
const _daysEn = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const _daysTr = ['Pzt', 'Sal', 'Çar', 'Per', 'Cum', 'Cmt', 'Paz'];

bool get _tr => LanguageService().currentLanguage == 'tr';
String _month(DateTime date) => (_tr ? _monthsTr : _monthsEn)[date.month - 1];
String _weekday(DateTime date) => (_tr ? _daysTr : _daysEn)[date.weekday - 1];
String _longDate(DateTime date) => _tr
    ? '${_weekday(date)} ${date.day} ${_month(date)} ${date.year}'
    : '${_weekday(date)}, ${_month(date)} ${date.day}, ${date.year}';

class _Card extends StatelessWidget {
  const _Card({required this.child, this.color, this.padding = const EdgeInsets.all(18)});
  final Widget child;
  final Color? color;
  final EdgeInsets padding;

  @override
  Widget build(BuildContext context) => Container(
    padding: padding,
    decoration: BoxDecoration(
      color: color ?? AppTheme.surfaceColor,
      borderRadius: BorderRadius.circular(LuganiTokens.panelRadius),
      border: Border.all(color: color == null ? AppTheme.divider : Colors.transparent),
    ),
    child: child,
  );
}

class _CardTitle extends StatelessWidget {
  const _CardTitle(this.label, {this.icon, this.trailing});
  final String label;
  final String? icon;
  final Widget? trailing;

  @override
  Widget build(BuildContext context) => Row(
    children: [
      if (icon != null) ...[LuganiIcon(icon!, size: 19, color: LuganiTokens.of(context).accent), const SizedBox(width: 8)],
      Expanded(
        child: Semantics(header: true, child: Text(label, style: AppTheme.editorial(18))),
      ),
      ?trailing,
    ],
  );
}

class _Note extends StatelessWidget {
  const _Note(this.text, {this.warning = false});
  final String text;
  final bool warning;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(top: 8),
    child: Container(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 9),
      decoration: BoxDecoration(
        color: warning ? AppTheme.warningSurface : LuganiTokens.of(context).sidebar,
        borderRadius: BorderRadius.circular(12),
      ),
      child: Text(text, style: TextStyle(color: AppTheme.textSecondary, fontSize: 13.5, height: 1.4)),
    ),
  );
}

class _Pill extends StatelessWidget {
  const _Pill({required this.label, this.icon, this.color, this.foreground});
  final String label;
  final String? icon;
  final Color? color, foreground;

  @override
  Widget build(BuildContext context) => Container(
    padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 5),
    decoration: BoxDecoration(
      color: color ?? LuganiTokens.of(context).hero,
      borderRadius: BorderRadius.circular(99),
    ),
    child: Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        if (icon != null) ...[LuganiIcon(icon!, size: 14, color: foreground ?? AppTheme.textPrimary), const SizedBox(width: 5)],
        Text(label, style: TextStyle(fontWeight: FontWeight.w700, fontSize: 12.5, color: foreground)),
      ],
    ),
  );
}

class _ProgressTabs extends StatelessWidget {
  const _ProgressTabs({required this.labels, required this.selected, required this.onSelect});
  final List<String> labels;
  final int selected;
  final ValueChanged<int> onSelect;

  @override
  Widget build(BuildContext context) {
    final colors = LuganiTokens.of(context);
    return LayoutBuilder(builder: (context, constraints) {
      // Phones stretch the tabs and share width by label length so no label is
      // truncated; wider layouts keep a compact, naturally sized control.
      final compact = constraints.maxWidth < 560;
      Widget tab(int index, String label) {
        final text = Text(
          label,
          maxLines: 1,
          textAlign: TextAlign.center,
          style: TextStyle(
            fontWeight: FontWeight.w700,
            color: index == selected ? AppTheme.textPrimary : AppTheme.textSecondary,
          ),
        );
        return Semantics(
          selected: index == selected,
          button: true,
          inMutuallyExclusiveGroup: true,
          child: InkWell(
            borderRadius: BorderRadius.circular(99),
            onTap: () => onSelect(index),
            child: AnimatedContainer(
              duration: LuganiMotion.duration(context, LuganiMotion.component),
              curve: LuganiMotion.curve,
              constraints: const BoxConstraints(minHeight: 40),
              alignment: Alignment.center,
              padding: EdgeInsets.symmetric(horizontal: compact ? 8 : 16, vertical: 9),
              decoration: BoxDecoration(
                color: index == selected ? AppTheme.surfaceColor : Colors.transparent,
                borderRadius: BorderRadius.circular(99),
              ),
              child: compact ? FittedBox(fit: BoxFit.scaleDown, child: text) : text,
            ),
          ),
        );
      }

      final bar = Container(
        padding: const EdgeInsets.all(4),
        decoration: BoxDecoration(
          color: colors.sidebar,
          borderRadius: BorderRadius.circular(99),
          border: Border.all(color: AppTheme.divider),
        ),
        child: Row(
          mainAxisSize: compact ? MainAxisSize.max : MainAxisSize.min,
          children: [
            for (final (index, label) in labels.indexed)
              compact
                  ? Expanded(flex: label.length.clamp(4, 24), child: tab(index, label))
                  : tab(index, label),
          ],
        ),
      );
      return compact ? bar : Align(alignment: AlignmentDirectional.centerStart, child: bar);
    });
  }
}

class _Segmented<T> extends StatelessWidget {
  const _Segmented({required this.options, required this.selected, required this.onSelect, required this.label});
  final Map<T, String> options;
  final T selected;
  final ValueChanged<T> onSelect;
  final String label;

  @override
  Widget build(BuildContext context) => Semantics(
    label: label,
    container: true,
    child: Container(
      padding: const EdgeInsets.all(3),
      decoration: BoxDecoration(color: LuganiTokens.of(context).sidebar, borderRadius: BorderRadius.circular(12)),
      child: Wrap(
        spacing: 2,
        children: [
          for (final entry in options.entries)
            Semantics(
              selected: entry.key == selected,
              button: true,
              child: InkWell(
                borderRadius: BorderRadius.circular(9),
                onTap: () {
                  unawaited(SoundService().feedback(LuganiFeedback.toggle));
                  onSelect(entry.key);
                },
                child: AnimatedContainer(
                  duration: LuganiMotion.duration(context, LuganiMotion.component),
                  constraints: const BoxConstraints(minHeight: 36),
                  padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 8),
                  decoration: BoxDecoration(
                    color: entry.key == selected ? AppTheme.surfaceColor : Colors.transparent,
                    borderRadius: BorderRadius.circular(9),
                  ),
                  child: Text(
                    entry.value,
                    style: TextStyle(
                      fontSize: 13,
                      fontWeight: FontWeight.w700,
                      color: entry.key == selected ? AppTheme.textPrimary : AppTheme.textSecondary,
                    ),
                  ),
                ),
              ),
            ),
        ],
      ),
    ),
  );
}

/// Counts up once from zero; later value changes tween from the current value.
class _CountUp extends StatelessWidget {
  const _CountUp(this.value, {this.style});
  final int value;
  final TextStyle? style;

  @override
  Widget build(BuildContext context) => TweenAnimationBuilder<double>(
    tween: Tween(begin: 0, end: value.toDouble()),
    duration: LuganiMotion.duration(context, const Duration(milliseconds: 500)),
    curve: LuganiMotion.curve,
    builder: (context, frame, _) => Text(
      _number(context, frame.round()),
      style: style,
      semanticsLabel: _number(context, value),
    ),
  );
}

// ----- Overview ---------------------------------------------------------------

class _Welcome extends StatelessWidget {
  const _Welcome(this.t);
  final _T t;

  @override
  Widget build(BuildContext context) => _Card(
    color: LuganiTokens.of(context).hero,
    child: Row(
      children: [
        const LuganiArt('trophy', height: 64),
        const SizedBox(width: 14),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(t('pg_new_title'), style: AppTheme.editorial(18)),
              const SizedBox(height: 4),
              Text(t('pg_new_body'), style: TextStyle(color: AppTheme.textSecondary)),
            ],
          ),
        ),
      ],
    ),
  );
}

class _KeyStats extends StatelessWidget {
  const _KeyStats({required this.data, required this.t});
  final ProgressSnapshot data;
  final _T t;

  String _level(String name) => t(name.toLowerCase().replaceAll('-', '_'));

  @override
  Widget build(BuildContext context) {
    final colors = LuganiTokens.of(context);
    final level = XpLevels.levelFromXp(data.totalXp);
    final band = XpLevels.names.indexOf(level);
    final next = band + 1 < XpLevels.names.length
        ? (name: XpLevels.names[band + 1], min: XpLevels.thresholds[band + 1])
        : null;
    final floor = XpLevels.thresholds[band];
    final valueStyle = AppTheme.editorial(26).copyWith(fontFeatures: const [FontFeature.tabularFigures()]);
    final xp = _Card(
      color: colors.hero,
      padding: const EdgeInsets.all(16),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          _StatIcon('lightning', AppTheme.surfaceColor, colors.accent),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(t('total_xp'), style: _labelStyle),
                if (data.available) ...[
                  _CountUp(data.totalXp, style: valueStyle),
                  Tooltip(
                    message: t('pg_xp_note'),
                    child: Text('${t('pg_xp_level')}: ${_level(level)}', style: _hintStyle.copyWith(fontWeight: FontWeight.w700)),
                  ),
                  const SizedBox(height: 6),
                  LuganiProgress(
                    next == null ? 1 : (data.totalXp - floor) / (next.min - floor),
                    t('pg_xp_level'),
                    height: 7,
                  ),
                  const SizedBox(height: 4),
                  Text(
                    next == null
                        ? t('pg_xp_max')
                        : t('pg_xp_to_next')
                              .replaceAll('{n}', _number(context, next.min - data.totalXp))
                              .replaceAll('{level}', _level(next.name)),
                    style: _hintStyle,
                  ),
                ] else
                  Text(t('pg_unavailable'), style: _missingStyle),
              ],
            ),
          ),
        ],
      ),
    );
    final days = learningDays(data.index);
    final small = [
      _Stat(
        icon: 'book-open',
        tone: AppTheme.skill('speaking'),
        label: t('pg_lessons_done'),
        value: data.available || data.lessonsCompleted > 0 ? data.lessonsCompleted : null,
        t: t,
      ),
      _Stat(
        icon: 'cards',
        tone: AppTheme.skill('cards'),
        label: t('pg_saved_words'),
        value: data.savedWords,
        hint: t('pg_words_reviewed').replaceAll('{n}', _number(context, data.reviewedWords)),
        t: t,
      ),
      _Stat(
        icon: 'check',
        tone: (ink: AppTheme.success, surface: AppTheme.successSurface),
        label: t('pg_record_days'),
        value: days,
        t: t,
      ),
    ];
    return LayoutBuilder(
      builder: (context, constraints) {
        final width = constraints.maxWidth;
        if (width >= 900) {
          return IntrinsicHeight(
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Expanded(flex: 145, child: xp),
                for (final stat in small) ...[const SizedBox(width: 14), Expanded(flex: 100, child: stat)],
              ],
            ),
          );
        }
        final column = (width - 12) / 2;
        return Wrap(
          spacing: 12,
          runSpacing: 12,
          children: [
            SizedBox(width: width, child: xp),
            for (final stat in small) SizedBox(width: width < 360 ? width : column, child: stat),
          ],
        );
      },
    );
  }
}

final _labelStyle = TextStyle(color: AppTheme.textSecondary, fontSize: 13, fontWeight: FontWeight.w600);
final _hintStyle = TextStyle(color: AppTheme.textSecondary, fontSize: 12.5);
final _missingStyle = TextStyle(color: AppTheme.textSecondary, fontWeight: FontWeight.w600);

class _StatIcon extends StatelessWidget {
  const _StatIcon(this.icon, this.background, this.foreground);
  final String icon;
  final Color background, foreground;

  @override
  Widget build(BuildContext context) => Container(
    width: 40,
    height: 40,
    alignment: Alignment.center,
    decoration: BoxDecoration(color: background, borderRadius: BorderRadius.circular(12)),
    child: LuganiIcon(icon, size: 20, color: foreground),
  );
}

class _Stat extends StatelessWidget {
  const _Stat({required this.icon, required this.tone, required this.label, required this.value, required this.t, this.hint});
  final String icon, label;
  final ({Color ink, Color surface}) tone;
  final int? value;
  final String? hint;
  final _T t;

  @override
  Widget build(BuildContext context) => _Card(
    padding: const EdgeInsets.all(14),
    child: Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        _StatIcon(icon, tone.surface, tone.ink),
        const SizedBox(width: 10),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(label, style: _labelStyle),
              value == null
                  ? Text(t('pg_unavailable'), style: _missingStyle)
                  : _CountUp(value!, style: AppTheme.editorial(24)),
              if (hint != null) Text(hint!, style: _hintStyle),
            ],
          ),
        ),
      ],
    ),
  );
}

// ----- Activity chart -----------------------------------------------------------

class _ActivityChartCard extends StatefulWidget {
  const _ActivityChartCard({required this.index, required this.t});
  final ActivityIndex index;
  final _T t;

  @override
  State<_ActivityChartCard> createState() => _ActivityChartCardState();
}

class _ActivityChartCardState extends State<_ActivityChartCard> {
  ActivityMetric _metric = ActivityMetric.lessons;
  ActivityRange _range = ActivityRange.days30;
  int? _active;
  final _focus = FocusNode(debugLabel: 'progress-chart');

  @override
  void dispose() {
    _focus.dispose();
    super.dispose();
  }

  String _rangeKey(ActivityRange range) => switch (range) {
    ActivityRange.days7 => 'pg_range_7d',
    ActivityRange.days30 => 'pg_range_30d',
    ActivityRange.days90 => 'pg_range_90d',
    ActivityRange.months12 => 'pg_range_12m',
  };

  @override
  Widget build(BuildContext context) {
    final t = widget.t;
    final metrics = [
      for (final metric in ActivityMetric.values)
        if (widget.index[metric] != null) metric,
    ];
    if (metrics.isEmpty) {
      return _Card(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [_CardTitle(t('pg_activity')), _Note(t('pg_lessons_unavailable'))],
        ),
      );
    }
    final metric = metrics.contains(_metric) ? _metric : metrics.first;
    final buckets = activitySeries(widget.index[metric]!, _range);
    final total = buckets.fold<int>(0, (sum, bucket) => sum + bucket.value);
    String unitFor(int count) => t(metric == ActivityMetric.reviews
        ? (count == 1 ? 'pg_unit_review' : 'pg_unit_reviews')
        : (count == 1 ? 'pg_unit_lesson' : 'pg_unit_lessons'));
    final unit = unitFor(total);
    final metricName = t(metric == ActivityMetric.reviews ? 'pg_metric_reviews' : 'pg_metric_lessons');
    final monthly = _range == ActivityRange.months12;
    String label(ActivityBucket bucket, {bool long = false}) => monthly
        ? '${_month(bucket.start)}${long ? ' ${bucket.start.year}' : ''}'
        : long
        ? _longDate(bucket.start)
        : _range == ActivityRange.days7
        ? _weekday(bucket.start)
        : '${bucket.start.day} ${_month(bucket.start)}';
    String valueText(ActivityBucket bucket) =>
        bucket.value == 0 ? t('pg_no_record') : '${_number(context, bucket.value)} ${unitFor(bucket.value)}';
    ActivityBucket? best;
    for (final bucket in buckets) {
      if (best == null || bucket.value > best.value) best = bucket;
    }
    final rangeName = t(_rangeKey(_range));
    final summary = total > 0
        ? t('pg_chart_summary')
              .replaceAll('{metric}', metricName)
              .replaceAll('{range}', rangeName)
              .replaceAll('{total}', _number(context, total))
              .replaceAll('{best}', '${label(best!, long: true)} (${valueText(best)})')
        : t('pg_chart_summary_empty').replaceAll('{metric}', metricName).replaceAll('{range}', rangeName);
    final active = _active != null && _active! < buckets.length ? buckets[_active!] : null;

    void pick(Offset position, double width) {
      const start = _ChartPainter.padStart;
      final slot = (width - start - _ChartPainter.padEnd) / buckets.length;
      setState(() => _active = ((position.dx - start) / slot).floor().clamp(0, buckets.length - 1));
    }

    return _Card(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Wrap(
            alignment: WrapAlignment.spaceBetween,
            crossAxisAlignment: WrapCrossAlignment.end,
            runSpacing: 10,
            spacing: 12,
            children: [
              Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Semantics(header: true, child: Text(t('pg_activity'), style: AppTheme.editorial(18))),
                  const SizedBox(height: 4),
                  Row(
                    mainAxisSize: MainAxisSize.min,
                    crossAxisAlignment: CrossAxisAlignment.baseline,
                    textBaseline: TextBaseline.alphabetic,
                    children: [
                      AnimatedSwitcher(
                        duration: LuganiMotion.duration(context, LuganiMotion.component),
                        child: Text(
                          _number(context, total),
                          key: ValueKey('$metric$_range$total'),
                          style: AppTheme.editorial(26),
                        ),
                      ),
                      const SizedBox(width: 8),
                      Text('$unit · $rangeName', style: _hintStyle),
                    ],
                  ),
                ],
              ),
              Wrap(
                spacing: 8,
                runSpacing: 8,
                children: [
                  if (metrics.length > 1)
                    _Segmented<ActivityMetric>(
                      label: t('pg_metric'),
                      options: {for (final m in metrics) m: t(m == ActivityMetric.reviews ? 'pg_metric_reviews' : 'pg_metric_lessons')},
                      selected: metric,
                      onSelect: (value) => setState(() {
                        _metric = value;
                        _active = null;
                      }),
                    ),
                  _Segmented<ActivityRange>(
                    label: t('pg_range'),
                    options: {for (final r in ActivityRange.values) r: t(_rangeKey(r))},
                    selected: _range,
                    onSelect: (value) => setState(() {
                      _range = value;
                      _active = null;
                    }),
                  ),
                ],
              ),
            ],
          ),
          if (metrics.length < 2)
            _Note(t(widget.index.reviews != null ? 'pg_lessons_unavailable' : 'pg_reviews_unavailable')),
          const SizedBox(height: 14),
          Focus(
            focusNode: _focus,
            onKeyEvent: (node, event) {
              if (event is! KeyDownEvent) return KeyEventResult.ignored;
              final current = _active ?? buckets.length - 1;
              final next = switch (event.logicalKey) {
                LogicalKeyboardKey.arrowRight => current + 1,
                LogicalKeyboardKey.arrowLeft => current - 1,
                LogicalKeyboardKey.home => 0,
                LogicalKeyboardKey.end => buckets.length - 1,
                _ => null,
              };
              if (next == null) return KeyEventResult.ignored;
              setState(() => _active = next.clamp(0, buckets.length - 1));
              return KeyEventResult.handled;
            },
            child: Semantics(
              label: summary,
              value: active == null ? null : '${label(active, long: true)}: ${valueText(active)}',
              liveRegion: true,
              child: LayoutBuilder(
                builder: (context, constraints) => GestureDetector(
                  behavior: HitTestBehavior.opaque,
                  onTapDown: (details) {
                    _focus.requestFocus();
                    pick(details.localPosition, constraints.maxWidth);
                  },
                  onHorizontalDragUpdate: (details) => pick(details.localPosition, constraints.maxWidth),
                  child: TweenAnimationBuilder<double>(
                    key: ValueKey('$metric$_range'),
                    tween: Tween(begin: 0, end: 1),
                    duration: LuganiMotion.duration(context, const Duration(milliseconds: 380)),
                    curve: LuganiMotion.curve,
                    builder: (context, progress, _) => CustomPaint(
                      size: Size(constraints.maxWidth, 196),
                      painter: _ChartPainter(
                        buckets: buckets,
                        progress: progress,
                        active: _active,
                        labelFor: (bucket) => label(bucket),
                        labelEvery: monthly
                            ? (constraints.maxWidth < 420 ? 2 : 1)
                            : _range == ActivityRange.days7
                            ? 1
                            : _range == ActivityRange.days30
                            ? (constraints.maxWidth < 520 ? 7 : 5)
                            : 15,
                        bar: AppTheme.actionFill,
                        empty: LuganiTokens.of(context).track,
                        grid: AppTheme.divider,
                        text: AppTheme.textSecondary,
                        highlight: AppTheme.primaryLight,
                        numberFormat: (value) => _number(context, value),
                      ),
                    ),
                  ),
                ),
              ),
            ),
          ),
          const SizedBox(height: 8),
          AnimatedSwitcher(
            duration: LuganiMotion.duration(context, LuganiMotion.hover),
            child: Text(
              active == null ? (total == 0 ? t('pg_period_empty') : summary) : '${label(active, long: true)}: ${valueText(active)}',
              key: ValueKey(active?.key ?? 'summary'),
              style: _hintStyle.copyWith(color: AppTheme.textPrimary),
            ),
          ),
        ],
      ),
    );
  }
}

class _ChartPainter extends CustomPainter {
  _ChartPainter({
    required this.buckets,
    required this.progress,
    required this.active,
    required this.labelFor,
    required this.labelEvery,
    required this.bar,
    required this.empty,
    required this.grid,
    required this.text,
    required this.highlight,
    required this.numberFormat,
  });

  static const padStart = 30.0, padEnd = 6.0, padTop = 12.0, padBottom = 26.0;
  final List<ActivityBucket> buckets;
  final double progress;
  final int? active;
  final String Function(ActivityBucket) labelFor;
  final int labelEvery;
  final Color bar, empty, grid, text, highlight;
  final String Function(int) numberFormat;

  @override
  void paint(Canvas canvas, Size size) {
    final maxValue = buckets.fold<int>(0, (max, bucket) => bucket.value > max ? bucket.value : max);
    final scale = niceScale(maxValue);
    final plotWidth = size.width - padStart - padEnd;
    final plotHeight = size.height - padTop - padBottom;
    final slot = plotWidth / buckets.length;
    final barWidth = (slot * (buckets.length > 40 ? .72 : .58)).clamp(2.0, 28.0);
    double y(num value) => padTop + plotHeight - value / scale.top * plotHeight;
    final gridPaint = Paint()
      ..color = grid
      ..strokeWidth = 1;
    void label(String value, Offset at, {TextAlign align = TextAlign.center, bool bold = false}) {
      final painter = TextPainter(
        text: TextSpan(
          text: value,
          style: TextStyle(color: text, fontSize: 11, fontWeight: bold ? FontWeight.w700 : FontWeight.w400),
        ),
        textDirection: TextDirection.ltr,
      )..layout();
      final dx = switch (align) {
        TextAlign.right => at.dx - painter.width,
        _ => at.dx - painter.width / 2,
      };
      painter.paint(canvas, Offset(dx, at.dy - painter.height / 2));
    }

    for (var tick = 0; tick <= scale.top; tick += scale.step) {
      canvas.drawLine(Offset(padStart, y(tick)), Offset(size.width - padEnd, y(tick)), gridPaint);
      label(numberFormat(tick), Offset(padStart - 6, y(tick)), align: TextAlign.right);
    }
    for (final (index, bucket) in buckets.indexed) {
      final center = padStart + slot * index + slot / 2;
      if (index == active) {
        canvas.drawRRect(
          RRect.fromRectAndRadius(Rect.fromLTWH(center - slot / 2, padTop, slot, plotHeight), const Radius.circular(6)),
          Paint()..color = highlight.withValues(alpha: .7),
        );
      }
      if (bucket.value > 0) {
        final top = y(bucket.value * progress);
        canvas.drawRRect(
          RRect.fromRectAndCorners(
            Rect.fromLTRB(center - barWidth / 2, top, center + barWidth / 2, y(0)),
            topLeft: Radius.circular(barWidth / 2 > 6 ? 6 : barWidth / 2),
            topRight: Radius.circular(barWidth / 2 > 6 ? 6 : barWidth / 2),
          ),
          Paint()..color = bar,
        );
      } else {
        canvas.drawRRect(
          RRect.fromRectAndRadius(Rect.fromLTWH(center - barWidth / 2, y(0) - 2, barWidth, 2), const Radius.circular(1)),
          Paint()..color = empty,
        );
      }
      if (index % labelEvery == (buckets.length - 1) % labelEvery) {
        label(labelFor(bucket), Offset(center, size.height - 9), bold: bucket.today);
      }
    }
  }

  @override
  bool shouldRepaint(_ChartPainter old) =>
      old.buckets != buckets || old.progress != progress || old.active != active || old.bar != bar || old.text != text;
}

// ----- Streak, goal and week -------------------------------------------------

class _StreakCard extends StatelessWidget {
  const _StreakCard({required this.data, required this.t});
  final ProgressSnapshot data;
  final _T t;

  @override
  Widget build(BuildContext context) {
    final week = weekConsistency(data.index);
    final today = week == null ? null : (data.index.lessons![week.last.key] ?? 0);
    final done = today != null && today > 0;
    return _Card(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          _CardTitle(
            t('daily_goal'),
            icon: 'target',
            trailing: today == null ? null : Text('${done ? 1 : 0} / 1', style: const TextStyle(fontWeight: FontWeight.w800)),
          ),
          const SizedBox(height: 14),
          Row(
            children: [
              Semantics(
                label: '${t('daily_goal')}: ${t(done ? 'daily_complete' : 'daily_one_lesson')}',
                child: TweenAnimationBuilder<double>(
                  tween: Tween(begin: 0, end: done ? 1 : 0),
                  duration: LuganiMotion.duration(context, const Duration(milliseconds: 550)),
                  curve: LuganiMotion.curve,
                  builder: (context, value, _) => CustomPaint(
                    size: const Size.square(92),
                    painter: _GoalRingPainter(
                      value,
                      LuganiTokens.of(context).track,
                      LuganiTokens.of(context).sage,
                      lit: data.available && data.streak > 0,
                      dark: Theme.of(context).brightness == Brightness.dark,
                    ),
                  ),
                ),
              ),
              const SizedBox(width: 16),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      !data.available
                          ? t('pg_unavailable')
                          : data.streak > 0
                          ? t('pg_streak_days').replaceAll('{n}', _number(context, data.streak))
                          : t('pg_streak_start'),
                      style: AppTheme.editorial(19),
                    ),
                    const SizedBox(height: 4),
                    Text(
                      today == null ? t('daily_unavailable') : t(done ? 'daily_complete' : 'daily_one_lesson'),
                      style: _hintStyle,
                    ),
                  ],
                ),
              ),
            ],
          ),
          if (week != null) ...[const SizedBox(height: 14), _WeekDots(week: week, t: t)],
          const SizedBox(height: 10),
          Text(t('pg_streak_note'), style: _hintStyle.copyWith(fontSize: 12)),
          if (!done) ...[
            const SizedBox(height: 12),
            FilledButton(
              onPressed: () {
                unawaited(SoundService().feedback(LuganiFeedback.select));
                Navigator.pushNamed(context, AppRoutes.lessons);
              },
              child: Text(t('pg_continue')),
            ),
          ],
        ],
      ),
    );
  }
}

class _GoalRingPainter extends CustomPainter {
  _GoalRingPainter(this.value, this.track, this.fill, {required this.lit, required this.dark});
  final double value;
  final Color track, fill;
  final bool lit, dark;

  static final _outer = parseBadgePath('M32 6 Q36 17 44 23 Q53 31 52 41 Q50 56 32 58 Q14 56 12 41 Q11 32 18 25 Q19 33 25 35 Q21 19 32 6 Z');
  static final _inner = parseBadgePath('M32 30 Q35 37 40 40 Q44 44 42 49 Q39 55 32 55 Q25 55 22 49 Q20 44 25 40 Q31 37 32 30 Z');
  static final _core = parseBadgePath('M32 42 Q34 46 36 48 Q37 52 32 53 Q27 52 28 48 Q30 46 32 42 Z');

  @override
  void paint(Canvas canvas, Size size) {
    final center = size.center(Offset.zero);
    final radius = size.width / 2 - 6;
    final stroke = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = 6
      ..strokeCap = StrokeCap.round;
    canvas.drawCircle(center, radius, stroke..color = track);
    if (value > 0) {
      canvas.drawArc(Rect.fromCircle(center: center, radius: radius), -1.5708, 6.2832 * value, false, stroke..color = fill);
    }
    canvas.save();
    canvas.translate(center.dx - 24, center.dy - 24);
    canvas.scale(48 / 64);
    canvas.drawPath(_outer, Paint()..color = lit ? AppTheme.orange : track);
    canvas.drawPath(
      _inner,
      Paint()..color = lit ? (dark ? const Color(0xffffd28d) : const Color(0xffffc067)) : AppTheme.divider,
    );
    canvas.drawPath(_core, Paint()..color = lit ? AppTheme.cream : AppTheme.surfaceColor);
    canvas.restore();
  }

  @override
  bool shouldRepaint(_GoalRingPainter old) => old.value != value || old.lit != lit || old.track != track || old.dark != dark;
}

class _WeekDots extends StatelessWidget {
  const _WeekDots({required this.week, required this.t});
  final List<ConsistencyDay> week;
  final _T t;

  @override
  Widget build(BuildContext context) {
    final colors = LuganiTokens.of(context);
    return Semantics(
      label: t('pg_week'),
      container: true,
      child: Row(
        children: [
          for (final (index, day) in week.indexed)
            Expanded(
              child: Semantics(
                label: '${_longDate(day.date)}: ${t(day.done ? 'pg_day_done' : 'pg_day_none')}',
                excludeSemantics: true,
                child: Column(
                  children: [
                    Container(
                      width: 32,
                      height: 32,
                      alignment: Alignment.center,
                      decoration: BoxDecoration(
                        color: day.done ? colors.sage : colors.sidebar,
                        shape: BoxShape.circle,
                        border: index == 6
                            ? Border.all(color: colors.accent, width: 2)
                            : day.done
                            ? null
                            : Border.all(color: AppTheme.divider),
                      ),
                      child: day.done ? LuganiIcon('check', size: 15, color: AppTheme.surfaceColor) : null,
                    ),
                    const SizedBox(height: 4),
                    Text(_weekday(day.date).substring(0, 1), style: _hintStyle.copyWith(fontSize: 11, fontWeight: FontWeight.w700)),
                  ],
                ),
              ),
            ),
        ],
      ),
    );
  }
}

class _WeekCard extends StatelessWidget {
  const _WeekCard({required this.index, required this.t});
  final ActivityIndex index;
  final _T t;

  @override
  Widget build(BuildContext context) {
    final week = weekConsistency(index);
    return _Card(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          _CardTitle(t('pg_week')),
          const SizedBox(height: 10),
          if (week == null)
            _Note(t('pg_lessons_unavailable'))
          else ...[
            Text(
              t('pg_week_count').replaceAll('{n}', _number(context, week.where((d) => d.done).length)),
              style: const TextStyle(fontWeight: FontWeight.w700),
            ),
            const SizedBox(height: 12),
            _WeekDots(week: week, t: t),
          ],
        ],
      ),
    );
  }
}

class _RecordsCard extends StatelessWidget {
  const _RecordsCard({required this.index, required this.t});
  final ActivityIndex index;
  final _T t;

  @override
  Widget build(BuildContext context) {
    String date(String key) {
      final parts = key.split('-').map(int.parse).toList();
      final value = DateTime(parts[0], parts[1], parts[2]);
      return _tr ? '${value.day} ${_month(value)} ${value.year}' : '${_month(value)} ${value.day}, ${value.year}';
    }

    final rows = [
      if (bestDay(index.lessons) case final best?)
        ('book-open', t('pg_record_lesson_day'), '${_number(context, best.count)} ${t(best.count == 1 ? 'pg_unit_lesson' : 'pg_unit_lessons')}', date(best.key)),
      if (bestDay(index.reviews) case final best?)
        ('cards', t('pg_record_review_day'), '${_number(context, best.count)} ${t(best.count == 1 ? 'pg_unit_review' : 'pg_unit_reviews')}', date(best.key)),
    ];
    return _Card(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          _CardTitle(t('pg_records'), icon: 'trophy'),
          const SizedBox(height: 10),
          if (rows.isEmpty) _Note(t('pg_new_body')),
          for (final (icon, label, value, day) in rows)
            Container(
              margin: const EdgeInsets.only(top: 8),
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
              decoration: BoxDecoration(color: LuganiTokens.of(context).sidebar, borderRadius: BorderRadius.circular(12)),
              child: Row(
                children: [
                  LuganiIcon(icon, size: 18, color: LuganiTokens.of(context).accent),
                  const SizedBox(width: 8),
                  Expanded(child: Text(label, style: const TextStyle(fontWeight: FontWeight.w600))),
                  Column(
                    crossAxisAlignment: CrossAxisAlignment.end,
                    children: [
                      Text(value, style: const TextStyle(fontWeight: FontWeight.w800)),
                      Text(day, style: _hintStyle.copyWith(fontSize: 11.5)),
                    ],
                  ),
                ],
              ),
            ),
        ],
      ),
    );
  }
}

// ----- Heatmap -------------------------------------------------------------------

class _HeatmapCard extends StatefulWidget {
  const _HeatmapCard({required this.index, required this.t, required this.languageName});
  final ActivityIndex index;
  final _T t;
  final String languageName;

  @override
  State<_HeatmapCard> createState() => _HeatmapCardState();
}

class _HeatmapCardState extends State<_HeatmapCard> {
  String? _shown;
  static const _cell = 14.0, _gap = 3.0;

  Color _level(BuildContext context, int level) {
    final surface = AppTheme.surfaceColor;
    return switch (level) {
      0 => LuganiTokens.of(context).track.withValues(alpha: .55),
      1 => Color.lerp(surface, AppTheme.actionFill, .30)!,
      2 => Color.lerp(surface, AppTheme.actionFill, .55)!,
      3 => Color.lerp(surface, AppTheme.actionFill, .78)!,
      _ => AppTheme.actionFill,
    };
  }

  String _describe(HeatCell cell) {
    final t = widget.t;
    final date = '${_longDate(cell.date)}${cell.today ? ' (${t('today')})' : ''}';
    if (cell.future) return '$date: ${t('pg_future')}';
    final parts = [
      if ((cell.lessons ?? 0) > 0) '${_number(context, cell.lessons!)} ${t(cell.lessons == 1 ? 'pg_unit_lesson' : 'pg_unit_lessons')}',
      if ((cell.reviews ?? 0) > 0) '${_number(context, cell.reviews!)} ${t(cell.reviews == 1 ? 'pg_unit_review' : 'pg_unit_reviews')}',
    ];
    return '$date: ${parts.isEmpty ? t('pg_no_record') : parts.join(', ')}';
  }

  @override
  Widget build(BuildContext context) {
    final t = widget.t;
    if (widget.index.lessons == null && widget.index.reviews == null) {
      return _Card(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [_CardTitle(t('pg_heatmap')), _Note(t('pg_lessons_unavailable'))],
        ),
      );
    }
    return _Card(
      child: LayoutBuilder(
        builder: (context, constraints) {
          final weeks = ((constraints.maxWidth - 34) / (_cell + _gap)).floor().clamp(13, 53);
          final grid = heatmapWeeks(widget.index, weeks);
          final cells = grid.expand((week) => week).toList();
          final shown = cells.where((cell) => cell.key == _shown).firstOrNull ?? cells.firstWhere((cell) => cell.today);
          return Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              _CardTitle(t('pg_heatmap')),
              const SizedBox(height: 4),
              Text(t('pg_heatmap_note').replaceAll('{language}', widget.languageName), style: _hintStyle),
              if (widget.index.lessons == null || widget.index.reviews == null)
                _Note(t(widget.index.lessons == null ? 'pg_lessons_unavailable' : 'pg_reviews_unavailable')),
              const SizedBox(height: 12),
              Directionality(
                textDirection: TextDirection.ltr,
                child: SingleChildScrollView(
                  scrollDirection: Axis.horizontal,
                  reverse: true,
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Padding(
                        padding: const EdgeInsets.only(left: 34),
                        child: SizedBox(
                          height: 16,
                          width: weeks * (_cell + _gap),
                          child: Stack(
                            children: [
                              for (final (column, week) in grid.indexed)
                                if (week.any((cell) => cell.date.day == 1))
                                  Positioned(
                                    left: column * (_cell + _gap),
                                    child: ExcludeSemantics(
                                      child: Text(
                                        _month(week.firstWhere((cell) => cell.date.day == 1).date),
                                        style: _hintStyle.copyWith(fontSize: 11),
                                      ),
                                    ),
                                  ),
                            ],
                          ),
                        ),
                      ),
                      Row(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          SizedBox(
                            width: 34,
                            child: ExcludeSemantics(
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  for (var day = 0; day < 7; day++)
                                    SizedBox(
                                      height: _cell + _gap,
                                      child: day.isEven && day < 6
                                          ? Text(
                                              _weekday(DateTime(2024, 1, 1 + day)),
                                              style: _hintStyle.copyWith(fontSize: 10),
                                            )
                                          : null,
                                    ),
                                ],
                              ),
                            ),
                          ),
                          for (final week in grid)
                            Padding(
                              padding: const EdgeInsets.only(right: _gap),
                              child: Column(
                                children: [
                                  for (final cell in week)
                                    Padding(
                                      padding: const EdgeInsets.only(bottom: _gap),
                                      child: Semantics(
                                        button: !cell.future,
                                        selected: cell.key == _shown,
                                        label: _describe(cell),
                                        excludeSemantics: true,
                                        child: GestureDetector(
                                          onTap: cell.future ? null : () => setState(() => _shown = cell.key),
                                          child: AnimatedContainer(
                                            duration: LuganiMotion.duration(context, LuganiMotion.hover),
                                            width: _cell,
                                            height: _cell,
                                            decoration: BoxDecoration(
                                              color: cell.future ? Colors.transparent : _level(context, cell.level),
                                              borderRadius: BorderRadius.circular(4),
                                              border: cell.future
                                                  ? Border.all(color: AppTheme.divider)
                                                  : cell.key == _shown || cell.today
                                                  ? Border.all(color: AppTheme.textPrimary, width: 1.5)
                                                  : null,
                                            ),
                                          ),
                                        ),
                                      ),
                                    ),
                                ],
                              ),
                            ),
                        ],
                      ),
                    ],
                  ),
                ),
              ),
              const SizedBox(height: 8),
              Wrap(
                alignment: WrapAlignment.spaceBetween,
                crossAxisAlignment: WrapCrossAlignment.center,
                spacing: 12,
                runSpacing: 8,
                children: [
                  AnimatedSwitcher(
                    duration: LuganiMotion.duration(context, LuganiMotion.hover),
                    child: Text(
                      _describe(shown),
                      key: ValueKey(shown.key),
                      style: _hintStyle.copyWith(color: AppTheme.textPrimary),
                    ),
                  ),
                  Semantics(
                    label: '${t('pg_less')} – ${t('pg_more')}',
                    excludeSemantics: true,
                    child: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Text(t('pg_less'), style: _hintStyle.copyWith(fontSize: 11)),
                        for (var level = 0; level <= 4; level++)
                          Container(
                            width: 12,
                            height: 12,
                            margin: const EdgeInsets.symmetric(horizontal: 2),
                            decoration: BoxDecoration(color: _level(context, level), borderRadius: BorderRadius.circular(3)),
                          ),
                        Text(t('pg_more'), style: _hintStyle.copyWith(fontSize: 11)),
                      ],
                    ),
                  ),
                ],
              ),
            ],
          );
        },
      ),
    );
  }
}

// ----- Journey -------------------------------------------------------------------

class _JourneyCard extends StatelessWidget {
  const _JourneyCard({
    required this.t,
    required this.courses,
    required this.loading,
    required this.lessons,
    required this.completed,
  });
  final _T t;
  final List<LearningJson> courses;
  final bool loading;
  final List<Lesson> lessons;
  final Set<String> completed;

  String _display(Object? value) {
    if (value is! Map) return '';
    return (LanguageService().currentLanguage == 'tr' ? value['tr'] : null) as String? ?? value['en'] as String? ?? '';
  }

  @override
  Widget build(BuildContext context) {
    final enrolled = courses.where((course) => course['enrolled'] == true).toList();
    final course = enrolled.where((c) => c['passed'] != true && c['next'] != null).firstOrNull ?? enrolled.firstOrNull;
    final units = ((course?['units'] as List?) ?? const []).cast<Map>();
    final next = course?['next'] as Map?;
    final unit = units.where((u) => u['id'] == next?['unitId']).firstOrNull;
    final unitLessons = ((unit?['lessons'] as List?) ?? const []).cast<Map>();
    final nextLesson = unitLessons.where((l) => l['id'] == next?['lessonId']).firstOrNull;
    final required = unitLessons.where((l) => l['required'] == true).toList();
    final passedUnits = units.where((u) => u['passedVia'] != null).length;
    final eligible = lessons.where((l) => !completed.contains(l.id) && !isLessonLocked(l, lessons, completed));
    final legacyNext = eligible.firstOrNull;
    final doneInCatalog = lessons.where((l) => completed.contains(l.id)).length;
    final hasNext = nextLesson != null || legacyNext != null;

    void open() {
      unawaited(SoundService().feedback(LuganiFeedback.select));
      if (course != null && next != null && ConnectivityService().isOnline) {
        Navigator.pushNamed(
          context,
          AppRoutes.managedLearning,
          arguments: LearningActivity(
            course['id'] as String,
            next['unitId'] as String,
            'lesson',
            lessonId: next['lessonId'] as String?,
            title: _display(nextLesson?['title']),
          ),
        );
      } else if (legacyNext != null) {
        Navigator.pushNamed(context, AppRoutes.lesson, arguments: legacyNext);
      } else {
        Navigator.pushNamed(context, AppRoutes.lessons);
      }
    }

    return _Card(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          _CardTitle(t('pg_journey'), icon: 'book-open'),
          const SizedBox(height: 12),
          if (loading) ...[
            LuganiProgress(0, t('pg_loading'), height: 10),
            const SizedBox(height: 8),
          ],
          if (course != null) ...[
            Row(
              children: [
                Expanded(child: Text(_display(course['title']), style: const TextStyle(fontWeight: FontWeight.w800))),
                if (course['passed'] == true)
                  _Pill(
                    icon: 'check',
                    label: t('pg_course_passed'),
                    color: AppTheme.successSurface,
                    foreground: AppTheme.success,
                  ),
              ],
            ),
            const SizedBox(height: 8),
            LuganiProgress(units.isEmpty ? 0 : passedUnits / units.length, _display(course['title'])),
            const SizedBox(height: 6),
            Text(
              t('pg_units_passed')
                  .replaceAll('{done}', _number(context, passedUnits))
                  .replaceAll('{total}', _number(context, units.length)),
              style: _hintStyle,
            ),
            if (unit != null)
              Text(
                '${_display(unit['title'])} · ${t('pg_required_progress').replaceAll('{done}', _number(context, required.where((l) => l['passed'] == true).length)).replaceAll('{total}', _number(context, required.length))}',
                style: _hintStyle,
              ),
            const SizedBox(height: 12),
          ],
          if (lessons.isNotEmpty) ...[
            Wrap(
              alignment: WrapAlignment.spaceBetween,
              spacing: 8,
              runSpacing: 2,
              children: [
                Text(t('lessons'), style: const TextStyle(fontWeight: FontWeight.w800)),
                Text(
                  t('pg_lessons_progress')
                      .replaceAll('{done}', _number(context, doneInCatalog))
                      .replaceAll('{total}', _number(context, lessons.length)),
                  style: _hintStyle,
                ),
              ],
            ),
            const SizedBox(height: 8),
            LuganiProgress(doneInCatalog / lessons.length, t('lessons')),
            const SizedBox(height: 12),
          ],
          if (!loading) ...[
            Divider(color: AppTheme.divider, height: 1),
            const SizedBox(height: 12),
            Wrap(
              alignment: WrapAlignment.spaceBetween,
              crossAxisAlignment: WrapCrossAlignment.center,
              spacing: 12,
              runSpacing: 10,
              children: [
                if (hasNext)
                  Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(t('pg_up_next'), style: _hintStyle.copyWith(fontSize: 12)),
                      Text(
                        nextLesson != null ? _display(nextLesson['title']) : legacyNext!.title,
                        style: const TextStyle(fontWeight: FontWeight.w800),
                      ),
                    ],
                  )
                else
                  Text(t(completed.isEmpty ? 'pg_journey_start' : 'pg_journey_complete'), style: _hintStyle),
                hasNext
                    ? FilledButton(onPressed: open, child: Text(t('pg_continue')))
                    : OutlinedButton(onPressed: open, child: Text(t('lessons'))),
              ],
            ),
          ],
        ],
      ),
    );
  }
}

// ----- Milestones -------------------------------------------------------------

String _stateLabel(_T t, MilestoneState state) => t(switch (state) {
  MilestoneState.earned => 'pg_earned',
  MilestoneState.locked => 'pg_locked',
  MilestoneState.unknown => 'pg_unknown',
});

class _MilestoneTile extends StatelessWidget {
  const _MilestoneTile({required this.status, required this.t, this.compact = false});
  final MilestoneStatus status;
  final _T t;
  final bool compact;

  @override
  Widget build(BuildContext context) {
    final title = t('pg_ms_${status.id}');
    final description = t('pg_ms_${status.id}_desc');
    final earned = status.state == MilestoneState.earned;
    final colors = LuganiTokens.of(context);
    final badge = Stack(
      clipBehavior: Clip.none,
      children: [
        MilestoneBadge(art: status.definition.art, earned: earned, size: compact ? 52 : 64),
        if (status.state != MilestoneState.unknown)
          PositionedDirectional(
            end: -2,
            bottom: -2,
            child: Container(
              width: 24,
              height: 24,
              alignment: Alignment.center,
              decoration: BoxDecoration(
                color: earned ? colors.sage : colors.track,
                shape: BoxShape.circle,
                border: Border.all(color: AppTheme.surfaceColor, width: 2),
              ),
              child: LuganiIcon(earned ? 'check' : 'lock-simple', size: 12, color: earned ? AppTheme.surfaceColor : AppTheme.textPrimary),
            ),
          ),
      ],
    );
    final meter = switch (status.state) {
      MilestoneState.earned => Text(t('pg_earned'), style: TextStyle(color: AppTheme.success, fontWeight: FontWeight.w700, fontSize: 12.5)),
      MilestoneState.unknown => Text(t('pg_unknown'), style: _hintStyle.copyWith(fontWeight: FontWeight.w700)),
      MilestoneState.locked => Column(
        crossAxisAlignment: compact ? CrossAxisAlignment.center : CrossAxisAlignment.start,
        children: [
          ExcludeSemantics(child: LuganiProgress(status.current! / status.definition.target, title, height: 6)),
          const SizedBox(height: 3),
          Text('${_number(context, status.current!)} / ${_number(context, status.definition.target)}', style: _hintStyle.copyWith(fontSize: 12)),
        ],
      ),
    };
    return Semantics(
      button: true,
      label: '$title. ${_stateLabel(t, status.state)}. $description',
      excludeSemantics: true,
      child: Material(
        color: AppTheme.surfaceColor,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(18),
          side: BorderSide(color: earned ? AppTheme.actionFill.withValues(alpha: .45) : AppTheme.divider),
        ),
        child: InkWell(
          borderRadius: BorderRadius.circular(18),
          onTap: () {
            unawaited(SoundService().feedback(LuganiFeedback.select));
            _showMilestone(context, status, t);
          },
          child: Padding(
            padding: const EdgeInsets.all(12),
            child: compact
                ? Column(
                    children: [
                      badge,
                      const SizedBox(height: 8),
                      Text(title, textAlign: TextAlign.center, style: AppTheme.editorial(14), maxLines: 2),
                      const SizedBox(height: 4),
                      meter,
                    ],
                  )
                : Row(
                    children: [
                      badge,
                      const SizedBox(width: 12),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(title, style: AppTheme.editorial(15.5)),
                            const SizedBox(height: 2),
                            Text(description, style: _hintStyle),
                            const SizedBox(height: 6),
                            meter,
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
}

void _showMilestone(BuildContext context, MilestoneStatus status, _T t) {
  final wide = MediaQuery.sizeOf(context).width >= 700;
  Widget body(BuildContext context) => _MilestoneDetail(status: status, t: t);
  if (wide) {
    showDialog<void>(
      context: context,
      builder: (context) => Dialog(
        insetPadding: const EdgeInsets.all(24),
        child: ConstrainedBox(constraints: const BoxConstraints(maxWidth: 420), child: body(context)),
      ),
    );
  } else {
    showModalBottomSheet<void>(
      context: context,
      useSafeArea: true,
      isScrollControlled: true,
      showDragHandle: true,
      builder: body,
    );
  }
}

class _MilestoneDetail extends StatelessWidget {
  const _MilestoneDetail({required this.status, required this.t});
  final MilestoneStatus status;
  final _T t;

  @override
  Widget build(BuildContext context) {
    final title = t('pg_ms_${status.id}');
    final earned = status.state == MilestoneState.earned;
    return SingleChildScrollView(
      padding: const EdgeInsets.fromLTRB(22, 8, 22, 24),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Align(
            alignment: AlignmentDirectional.centerStart,
            child: _Pill(
              label: _stateLabel(t, status.state),
              color: earned ? AppTheme.successSurface : null,
              foreground: earned ? AppTheme.success : null,
            ),
          ),
          TweenAnimationBuilder<double>(
            tween: Tween(begin: .9, end: 1),
            duration: LuganiMotion.duration(context, LuganiMotion.celebration),
            curve: LuganiMotion.curve,
            builder: (context, scale, child) => Transform.scale(scale: scale, child: child),
            child: MilestoneBadge(art: status.definition.art, earned: earned, size: 128),
          ),
          const SizedBox(height: 12),
          Semantics(header: true, child: Text(title, style: AppTheme.editorial(22), textAlign: TextAlign.center)),
          const SizedBox(height: 6),
          Text(
            '${t('pg_how_to_earn')}: ${t('pg_ms_${status.id}_desc')}',
            textAlign: TextAlign.center,
            style: TextStyle(color: AppTheme.textSecondary),
          ),
          const SizedBox(height: 16),
          Container(
            width: double.infinity,
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(color: LuganiTokens.of(context).sidebar, borderRadius: BorderRadius.circular(12)),
            child: status.current == null
                ? Text(t('pg_unknown_detail'), style: _hintStyle)
                : Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Row(
                        children: [
                          Expanded(child: Text(t('pg_your_progress'))),
                          Text(
                            '${_number(context, status.current!.clamp(0, status.definition.target))} / ${_number(context, status.definition.target)}',
                            style: const TextStyle(fontWeight: FontWeight.w800),
                          ),
                        ],
                      ),
                      const SizedBox(height: 8),
                      LuganiProgress(
                        (status.current! / status.definition.target).clamp(0, 1).toDouble(),
                        '$title ${t('pg_your_progress')}',
                      ),
                    ],
                  ),
          ),
          const SizedBox(height: 16),
          SizedBox(
            width: double.infinity,
            child: Builder(
              builder: (context) {
                final flashcards = status.definition.action == '/flashcards';
                void go() {
                  final navigator = Navigator.of(context);
                  navigator.pop();
                  navigator.pushNamed(flashcards ? AppRoutes.flashcards : AppRoutes.lessons);
                }

                final label = Text(t(flashcards ? 'pg_go_flashcards' : 'pg_go_lessons'));
                return earned
                    ? OutlinedButton(onPressed: go, child: label)
                    : FilledButton(onPressed: go, child: label);
              },
            ),
          ),
        ],
      ),
    );
  }
}

class _MilestoneCollection extends StatefulWidget {
  const _MilestoneCollection({required this.statuses, required this.t});
  final List<MilestoneStatus> statuses;
  final _T t;

  @override
  State<_MilestoneCollection> createState() => _MilestoneCollectionState();
}

class _MilestoneCollectionState extends State<_MilestoneCollection> {
  String _filter = 'all';

  @override
  Widget build(BuildContext context) {
    final t = widget.t;
    final earned = widget.statuses.where((s) => s.state == MilestoneState.earned).length;
    final visible = widget.statuses.where(
      (s) => _filter == 'all' || (_filter == 'earned' ? s.state == MilestoneState.earned : s.state != MilestoneState.earned),
    );
    return _Card(
      child: LayoutBuilder(
        builder: (context, constraints) {
          final columns = (constraints.maxWidth / 260).floor().clamp(1, 4);
          final width = (constraints.maxWidth - (columns - 1) * 12) / columns;
          return Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Wrap(
                alignment: WrapAlignment.spaceBetween,
                crossAxisAlignment: WrapCrossAlignment.center,
                spacing: 12,
                runSpacing: 10,
                children: [
                  Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Semantics(header: true, child: Text(t('pg_milestones'), style: AppTheme.editorial(18))),
                      Text(
                        '${_number(context, earned)} / ${_number(context, widget.statuses.length)} · ${t('pg_earned').toLowerCase()}',
                        style: _hintStyle,
                      ),
                    ],
                  ),
                  _Segmented<String>(
                    label: t('pg_filter'),
                    options: {'all': t('pg_filter_all'), 'earned': t('pg_filter_earned'), 'locked': t('pg_filter_locked')},
                    selected: _filter,
                    onSelect: (value) => setState(() => _filter = value),
                  ),
                ],
              ),
              const SizedBox(height: 14),
              AnimatedSize(
                duration: LuganiMotion.duration(context, LuganiMotion.component),
                curve: LuganiMotion.curve,
                alignment: Alignment.topCenter,
                child: Wrap(
                  spacing: 12,
                  runSpacing: 12,
                  children: [
                    for (final status in visible)
                      SizedBox(
                        key: ValueKey(status.id),
                        width: width,
                        child: _MilestoneTile(status: status, t: t),
                      ),
                  ],
                ),
              ),
              if (visible.isEmpty) Text(t('pg_period_empty'), style: _hintStyle),
            ],
          );
        },
      ),
    );
  }
}

class _MilestonePreview extends StatelessWidget {
  const _MilestonePreview({required this.statuses, required this.t, required this.onViewAll});
  final List<MilestoneStatus> statuses;
  final _T t;
  final VoidCallback onViewAll;

  @override
  Widget build(BuildContext context) {
    double rank(MilestoneStatus s) => switch (s.state) {
      MilestoneState.earned => 0,
      MilestoneState.unknown => 3,
      MilestoneState.locked => 1 + (1 - (s.current! / s.definition.target).clamp(0, 1)),
    };
    final ordered = [...statuses]..sort((a, b) => rank(a).compareTo(rank(b)));
    final shown = ordered.take(4).toList();
    return _Card(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          _CardTitle(
            t('pg_milestones'),
            icon: 'trophy',
            trailing: TextButton(onPressed: onViewAll, child: Text(t('pg_view_all'))),
          ),
          const SizedBox(height: 10),
          LayoutBuilder(
            builder: (context, constraints) {
              final width = (constraints.maxWidth - 10) / 2;
              return Wrap(
                spacing: 10,
                runSpacing: 10,
                children: [
                  for (final status in shown)
                    SizedBox(width: width, child: _MilestoneTile(status: status, t: t, compact: true)),
                ],
              );
            },
          ),
        ],
      ),
    );
  }
}

class _CelebrationToast extends StatelessWidget {
  const _CelebrationToast({required this.status, required this.onClose});
  final MilestoneStatus status;
  final VoidCallback onClose;

  @override
  Widget build(BuildContext context) {
    final lang = LanguageService();
    return Positioned(
      left: 16,
      right: 16,
      bottom: 20,
      child: Center(
        child: TweenAnimationBuilder<double>(
          tween: Tween(begin: 0, end: 1),
          duration: LuganiMotion.duration(context, LuganiMotion.celebration),
          curve: LuganiMotion.curve,
          builder: (context, value, child) => Opacity(
            opacity: value,
            child: Transform.translate(offset: Offset(0, (1 - value) * 12), child: child),
          ),
          child: Semantics(
            liveRegion: true,
            child: Material(
              color: AppTheme.surfaceColor,
              elevation: 3,
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(18),
                side: BorderSide(color: AppTheme.divider),
              ),
              child: Padding(
                padding: const EdgeInsetsDirectional.fromSTEB(12, 10, 4, 10),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    MilestoneBadge(art: status.definition.art, earned: true, size: 44),
                    const SizedBox(width: 12),
                    Column(
                      mainAxisSize: MainAxisSize.min,
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(lang.getString('pg_new_milestone'), style: const TextStyle(fontWeight: FontWeight.w800)),
                        Text(lang.getString('pg_ms_${status.id}'), style: _hintStyle),
                      ],
                    ),
                    IconButton(
                      tooltip: lang.getString('close'),
                      onPressed: onClose,
                      icon: const LuganiIcon('x', size: 18),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
