import 'dart:async';
import 'package:flutter/material.dart';
import '../../core/localization/language_service.dart';
import '../../core/theme/app_theme.dart';
import '../../core/theme/lugani_tokens.dart';
import '../../core/theme/lugani_motion.dart';
import '../../models/lesson.dart';
import '../../services/lesson_checkpoint.dart';
import '../../services/sound_service.dart';
import '../../widgets/lesson_text.dart';
import '../../widgets/lugani_learning.dart';

class LessonUnits extends StatefulWidget {
  const LessonUnits({
    super.key,
    required this.lessons,
    required this.completed,
    required this.current,
    required this.store,
    required this.wide,
    required this.onOpen,
  });
  final List<Lesson> lessons;
  final Set<String> completed;
  final Lesson? current;
  final LessonCheckpointStore? store;
  final bool wide;
  final ValueChanged<Lesson> onOpen;

  @override
  State<LessonUnits> createState() => _LessonUnitsState();
}

class _LessonUnitsState extends State<LessonUnits> {
  final _disclosures = <String, bool>{};

  String t(String key) => LanguageService().getString(key);

  LegacyPlacement? _placement(List<Lesson> lessons) => lessons
      .map((lesson) => lesson.curriculum)
      .whereType<LegacyPlacement>()
      .firstOrNull;

  @override
  Widget build(BuildContext context) {
    final groups = <String, List<Lesson>>{};
    for (final lesson in widget.lessons) {
      (groups[lesson.curriculumLevel] ??= []).add(lesson);
    }
    final levels = [
      ...curriculumLevels,
      ...groups.keys.where((level) => !curriculumLevels.contains(level)),
    ].where(groups.containsKey).toList();
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        for (final (index, level) in levels.indexed)
          Padding(
            key: ValueKey(_placement(groups[level]!)?.unitId ?? level),
            padding: const EdgeInsets.only(bottom: 13),
            child: _unit(
              context,
              level,
              index,
              groups[level]!,
              groups,
              levels.first,
            ),
          ),
      ],
    );
  }

  Widget _unit(
    BuildContext context,
    String level,
    int index,
    List<Lesson> group,
    Map<String, List<Lesson>> groups,
    String first,
  ) {
    final colors = LuganiTokens.of(context);
    final count = group
        .where((lesson) => widget.completed.contains(lesson.id))
        .length;
    final done = count == group.length;
    final locked = group.every(
      (lesson) => isLessonLocked(lesson, widget.lessons, widget.completed),
    );
    final currentLevel = widget.current?.curriculumLevel ?? first;
    final placement = _placement(group);
    final disclosureKey = placement?.unitId ?? level;
    final open = _disclosures[disclosureKey] ?? (currentLevel == level);
    final known = curriculumLevels.indexOf(level);
    final prior = curriculumLevels.take(known < 0 ? 0 : known).where((
      candidate,
    ) {
      final required = groups[candidate] ?? const <Lesson>[];
      return required.isEmpty ||
          required.any((lesson) => !widget.completed.contains(lesson.id));
    }).firstOrNull;
    final requirement = prior != null && groups.containsKey(prior)
        ? t('unlock_previous').replaceFirst('{unit}', t(prior))
        : t('unlock_earlier_lessons');
    final visual =
        group.where((lesson) => lesson.id == widget.current?.id).firstOrNull ??
        group.first;
    final art = done ? 'trophy' : luganiLessonArt(visual);
    final card = Material(
      color: done
          ? AppTheme.successSurface
          : locked
          ? colors.blue
          : colors.hero,
      borderRadius: BorderRadius.circular(LuganiTokens.panelRadius - 1),
      child: InkWell(
        borderRadius: BorderRadius.circular(LuganiTokens.panelRadius - 1),
        onTap: () {
          setState(() => _disclosures[disclosureKey] = !open);
          unawaited(SoundService().feedback(LuganiFeedback.toggle));
        },
        child: Semantics(
          expanded: open,
          header: true,
          child: Padding(
            padding: const EdgeInsets.all(13),
            child: widget.wide && open
                ? Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      _unitTitle(
                        level,
                        known < 0 ? index : known,
                        open,
                        done,
                        locked,
                        count,
                        group.length,
                      ),
                      const SizedBox(height: 13),
                      Center(child: LuganiArt(art, height: 155)),
                    ],
                  )
                : Row(
                    children: [
                      SizedBox(width: 51, child: LuganiArt(art, height: 53)),
                      const SizedBox(width: 12),
                      Expanded(
                        child: _unitTitle(
                          level,
                          known < 0 ? index : known,
                          open,
                          done,
                          locked,
                          count,
                          group.length,
                        ),
                      ),
                    ],
                  ),
          ),
        ),
      ),
    );
    final path = open
        ? Padding(
            padding: const EdgeInsets.all(10),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                if (locked)
                  Container(
                    padding: const EdgeInsets.all(9),
                    margin: const EdgeInsets.only(bottom: 5),
                    decoration: BoxDecoration(
                      color: colors.blue,
                      borderRadius: BorderRadius.circular(
                        AppTheme.buttonRadius,
                      ),
                    ),
                    child: Row(
                      children: [
                        const LuganiIcon('lock-simple', size: 17),
                        const SizedBox(width: 7),
                        Expanded(child: Text(requirement)),
                      ],
                    ),
                  ),
                for (final (position, lesson) in group.indexed)
                  _row(context, lesson, position == group.length - 1),
                if (placement != null)
                  Padding(
                    padding: const EdgeInsetsDirectional.only(start: 9, top: 9),
                    child: Text(
                      t('legacy_assessments_unavailable'),
                      style: TextStyle(color: AppTheme.textSecondary),
                    ),
                  ),
              ],
            ),
          )
        : const SizedBox.shrink();
    return DecoratedBox(
      decoration: BoxDecoration(
        border: Border.all(color: AppTheme.divider),
        borderRadius: BorderRadius.circular(LuganiTokens.panelRadius),
      ),
      child: AnimatedSize(
        alignment: AlignmentDirectional.topStart,
        duration: LuganiMotion.duration(context, LuganiMotion.disclosure),
        curve: LuganiMotion.curve,
        child: widget.wide && open
            ? Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Expanded(flex: 4, child: card),
                  Expanded(flex: 7, child: path),
                ],
              )
            : Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [card, if (open) path],
              ),
      ),
    );
  }

  Widget _unitTitle(
    String level,
    int index,
    bool open,
    bool done,
    bool locked,
    int count,
    int total,
  ) => Row(
    children: [
      Expanded(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              t('unit_number').replaceFirst('{number}', '${index + 1}'),
              style: TextStyle(
                color: AppTheme.textSecondary,
                fontWeight: FontWeight.w700,
                fontSize: 13,
              ),
            ),
            Text(t(level), style: AppTheme.editorial(24)),
            Text(
              '${done
                  ? '${t('completed')} · '
                  : locked
                  ? '${t('locked')} · '
                  : ''}$count / $total',
              style: TextStyle(color: AppTheme.textSecondary, fontSize: 13),
            ),
          ],
        ),
      ),
      AnimatedRotation(
        turns: open ? .5 : 0,
        duration: LuganiMotion.duration(context, LuganiMotion.component),
        curve: LuganiMotion.curve,
        child: const LuganiIcon('caret-down', size: 19),
      ),
    ],
  );

  // WP12: a single long word (e.g. "Presentaciones") must never be split by
  // character beside the action button; stack the button below instead.
  bool _longestWordFits(
    BuildContext context,
    String title,
    String action,
    double width,
  ) {
    final scaler = MediaQuery.textScalerOf(context);
    final direction = Directionality.of(context);
    double measure(String text, TextStyle style) {
      final painter = TextPainter(
        text: TextSpan(text: text, style: style),
        textDirection: direction,
        textScaler: scaler,
        maxLines: 1,
      )..layout();
      final result = painter.width;
      painter.dispose();
      return result;
    }

    final words = title.split(RegExp(r'\s+')).where((w) => w.isNotEmpty);
    final titleStyle = AppTheme.editorial(16);
    var longest = 0.0;
    for (final word in words) {
      final w = measure(word, titleStyle);
      if (w > longest) longest = w;
    }
    final buttonStyle =
        Theme.of(context).textTheme.labelLarge ?? const TextStyle(fontSize: 14);
    final actionWidth = measure(action, buttonStyle) + 56;
    return longest <= width - actionWidth - 7;
  }

  Widget _row(BuildContext context, Lesson lesson, bool last) {
    final colors = LuganiTokens.of(context);
    final done = widget.completed.contains(lesson.id);
    final locked = isLessonLocked(lesson, widget.lessons, widget.completed);
    final current = widget.current?.id == lesson.id;
    final resumable =
        !done && !locked && (widget.store?.updatedAt(lesson) ?? 0) > 0;
    final fraction = resumable
        ? widget.store?.displayProgress(lesson) ?? 0.0
        : 0.0;
    final label = t(
      locked
          ? 'locked'
          : done
          ? 'review_lesson'
          : resumable
          ? 'continue_lesson'
          : 'start_lesson',
    );
    final node = Container(
      width: 31,
      height: 31,
      decoration: BoxDecoration(
        color: current
            ? AppTheme.actionFill
            : done
            ? AppTheme.successSurface
            : AppTheme.surfaceColor,
        shape: BoxShape.circle,
        border: Border.all(
          color: current || done ? Colors.transparent : AppTheme.divider,
        ),
      ),
      alignment: Alignment.center,
      child: LuganiIcon(
        locked
            ? 'lock-simple'
            : done
            ? 'check'
            : 'play',
        size: 16,
        color: current
            ? const Color(0xff24160d)
            : done
            ? colors.leaf
            : colors.accent,
      ),
    );
    return CustomPaint(
      painter: _PathLine(AppTheme.divider, Directionality.of(context), last),
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 2),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Padding(padding: const EdgeInsets.only(top: 8), child: node),
            const SizedBox(width: 7),
            Expanded(
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                decoration: BoxDecoration(
                  color: current ? AppTheme.primaryLight : null,
                  borderRadius: BorderRadius.circular(AppTheme.buttonRadius),
                ),
                child: LayoutBuilder(
                  builder: (context, box) {
                    final title = Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          lesson.title,
                          textAlign: TextAlign.start,
                          textDirection: lessonTextDirection(lesson.title),
                          style: AppTheme.editorial(16),
                        ),
                        if (resumable) ...[
                          const SizedBox(height: 5),
                          Row(
                            children: [
                              Expanded(
                                child: LuganiProgress(
                                  fraction,
                                  t('lesson_progress'),
                                  height: 6,
                                ),
                              ),
                              const SizedBox(width: 5),
                              Text(
                                '${(fraction * 100).round()}%',
                                style: const TextStyle(fontSize: 11),
                              ),
                            ],
                          ),
                        ],
                      ],
                    );
                    final Widget action = locked
                        ? Padding(
                            padding: const EdgeInsets.symmetric(vertical: 8),
                            child: Text(
                              label,
                              style: TextStyle(color: AppTheme.textSecondary),
                            ),
                          )
                        : Semantics(
                            label: '$label ${lesson.title}',
                            excludeSemantics: false,
                            child: current
                                ? FilledButton(
                                    onPressed: () => widget.onOpen(lesson),
                                    child: Text(label),
                                  )
                                : OutlinedButton(
                                    onPressed: () => widget.onOpen(lesson),
                                    child: Text(label),
                                  ),
                          );
                    if (box.maxWidth < 235 ||
                        (box.maxWidth < 340 &&
                            lesson.title.runes.length > 54) ||
                        MediaQuery.textScalerOf(context).scale(16) >= 23 ||
                        !_longestWordFits(
                          context,
                          lesson.title,
                          label,
                          box.maxWidth,
                        )) {
                      return Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [title, action],
                      );
                    }
                    return Row(
                      children: [
                        Expanded(child: title),
                        const SizedBox(width: 7),
                        action,
                      ],
                    );
                  },
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _PathLine extends CustomPainter {
  const _PathLine(this.color, this.direction, this.last);
  final Color color;
  final TextDirection direction;
  final bool last;

  @override
  void paint(Canvas canvas, Size size) {
    final x = direction == TextDirection.ltr ? 15.5 : size.width - 15.5;
    canvas.drawLine(
      Offset(x, 0),
      Offset(x, last ? 23 : size.height),
      Paint()
        ..color = color
        ..strokeWidth = 2,
    );
  }

  @override
  bool shouldRepaint(_PathLine old) =>
      color != old.color || direction != old.direction || last != old.last;
}
