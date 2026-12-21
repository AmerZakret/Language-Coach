import 'package:flutter/material.dart';
import '../../core/theme/app_theme.dart';
import '../../core/theme/lugani_motion.dart';
import '../../widgets/lesson_text.dart';
import '../../widgets/lugani_learning.dart';
import '../flashcards/vocabulary_widgets.dart';

class TutorMark extends StatelessWidget {
  const TutorMark({super.key, this.size = 27});
  final double size;

  @override
  Widget build(BuildContext context) => Image.asset(
    Theme.of(context).brightness == Brightness.dark
        ? 'assets/images/lugani-mark-dark.png'
        : 'assets/images/lugani-mark.png',
    width: size,
    height: size,
    fit: BoxFit.contain,
    excludeFromSemantics: true,
  );
}

class TutorText extends StatelessWidget {
  const TutorText(
    this.value, {
    super.key,
    required this.fromTutor,
    required this.onWordTools,
  });
  final String value;
  final bool fromTutor;
  final ValueChanged<String> onWordTools;

  @override
  Widget build(BuildContext context) {
    final style = Theme.of(context).textTheme.bodyLarge?.copyWith(height: 1.55);
    final paragraphs = fromTutor
        ? value.split(RegExp(r'\r?\n\s*\r?\n'))
        : [value];
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        for (var index = 0; index < paragraphs.length; index++)
          Padding(
            padding: EdgeInsets.only(top: index == 0 ? 0 : 10),
            child: _paragraph(paragraphs[index], style),
          ),
      ],
    );
  }

  Widget _paragraph(String paragraph, TextStyle? style) {
    // Provider text produces plain selectable text or local spans. URLs and
    // HTML remain inert, and no image or remote content is fetched.
    final safe = fromTutor
        ? paragraph.replaceAllMapped(
            RegExp(r'^([ \t]*)[-+*][ \t]+', multiLine: true),
            (match) => '${match.group(1)}• ',
          )
        : paragraph;
    final direction = lessonTextDirection(safe);
    final tokens = fromTutor
        ? RegExp(r'\*\*[^*\n]+\*\*|`[^`\n]+`').allMatches(safe).toList()
        : <RegExpMatch>[];
    if (tokens.isEmpty) {
      return Semantics(
        container: true,
        label: safe,
        textDirection: direction,
        child: SelectableText(
          safe,
          textDirection: direction,
          style: style,
          contextMenuBuilder: _selectionMenu,
        ),
      );
    }
    final spans = <TextSpan>[];
    var offset = 0;
    for (final token in tokens) {
      spans.add(TextSpan(text: safe.substring(offset, token.start)));
      final bold = safe.startsWith('**', token.start);
      final pad = bold ? 2 : 1;
      spans.add(
        TextSpan(
          text: safe.substring(token.start + pad, token.end - pad),
          style: bold
              ? const TextStyle(fontWeight: FontWeight.w700)
              : TextStyle(backgroundColor: AppTheme.primaryLight),
        ),
      );
      offset = token.end;
    }
    spans.add(TextSpan(text: safe.substring(offset)));
    return Semantics(
      container: true,
      label: spans.map((span) => span.text).join(),
      textDirection: direction,
      child: SelectableText.rich(
        TextSpan(children: spans),
        textDirection: direction,
        style: style,
        contextMenuBuilder: _selectionMenu,
      ),
    );
  }

  Widget _selectionMenu(BuildContext context, EditableTextState state) {
    final value = state.textEditingValue;
    final selected = value.selection.isValid
        ? value.selection.textInside(value.text).trim()
        : '';
    return AdaptiveTextSelectionToolbar.buttonItems(
      anchors: state.contextMenuAnchors,
      buttonItems: [
        ...state.contextMenuButtonItems,
        if (selected.isNotEmpty)
          ContextMenuButtonItem(
            label: vocabText('Word tools', 'Kelime araçları'),
            onPressed: () {
              state.hideToolbar();
              onWordTools(selected);
            },
          ),
      ],
    );
  }
}

class TutorCorrection extends StatefulWidget {
  const TutorCorrection({
    super.key,
    required this.original,
    required this.suggestion,
    required this.onListen,
    required this.onExplain,
  });
  final String original;
  final String suggestion;
  final VoidCallback onListen;
  final VoidCallback? onExplain;

  @override
  State<TutorCorrection> createState() => _TutorCorrectionState();
}

class _TutorCorrectionState extends State<TutorCorrection> {
  bool _expanded = false;

  @override
  Widget build(BuildContext context) => AnimatedSize(
    duration: LuganiMotion.duration(context, LuganiMotion.disclosure),
    alignment: AlignmentDirectional.topStart,
    child: VocabularyPanel(
      color: AppTheme.successSurface,
      padding: const EdgeInsets.symmetric(horizontal: 10),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Semantics(
            expanded: _expanded,
            child: TextButton.icon(
              onPressed: () => setState(() => _expanded = !_expanded),
              icon: LuganiIcon(
                'pencil-line',
                size: 16,
                color: AppTheme.success,
              ),
              label: Text(
                vocabText('Suggested correction', 'Önerilen düzeltme'),
              ),
              style: TextButton.styleFrom(foregroundColor: AppTheme.success),
            ),
          ),
          if (_expanded) ...[
            Text(
              vocabText('You wrote', 'Yazdığın'),
              style: Theme.of(context).textTheme.labelMedium,
            ),
            VocabularyText(widget.original),
            const SizedBox(height: 9),
            Text(
              vocabText('Suggestion', 'Öneri'),
              style: Theme.of(context).textTheme.labelMedium,
            ),
            VocabularyText(
              widget.suggestion,
              style: TextStyle(
                color: AppTheme.success,
                fontWeight: FontWeight.w700,
              ),
            ),
            Wrap(
              spacing: 6,
              children: [
                TextButton.icon(
                  onPressed: widget.onListen,
                  icon: const LuganiIcon('speaker-high', size: 16),
                  label: Text(vocabText('Listen', 'Dinle')),
                ),
                if (widget.onExplain != null)
                  TextButton(
                    onPressed: widget.onExplain,
                    child: Text(vocabText('Ask why', 'Nedenini sor')),
                  ),
              ],
            ),
          ],
        ],
      ),
    ),
  );
}
