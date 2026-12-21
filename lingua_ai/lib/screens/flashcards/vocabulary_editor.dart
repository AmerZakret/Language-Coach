import 'package:flutter/material.dart';
import '../../core/localization/language_service.dart';
import '../../core/theme/app_theme.dart';
import '../../models/flashcard.dart';
import '../../widgets/lesson_text.dart';
import '../../widgets/lugani_learning.dart';
import 'vocabulary_widgets.dart';

class VocabularyEditor extends StatefulWidget {
  const VocabularyEditor({
    super.key,
    this.card,
    this.phrase,
    required this.isCurrent,
    required this.scope,
    required this.onSave,
  });

  final Flashcard? card;
  final LuganiPhrase? phrase;
  final bool Function() isCurrent;
  final Listenable scope;
  final Future<void> Function(
    String word,
    String translation,
    String example,
    String note,
  )
  onSave;

  @override
  State<VocabularyEditor> createState() => _VocabularyEditorState();
}

class _VocabularyEditorState extends State<VocabularyEditor> {
  final _key = GlobalKey<FormState>();
  late final _initial = [
    widget.card?.targetWord ?? widget.phrase?.text ?? '',
    widget.card?.turkishTranslation ?? widget.phrase?.translation ?? '',
    widget.card?.exampleSentence ?? '',
    widget.card?.note ?? '',
  ];
  late final _controllers = _initial
      .map((value) => TextEditingController(text: value))
      .toList();
  bool _saving = false;
  bool _confirming = false;
  bool _failed = false;

  bool get _dirty => List.generate(
    _controllers.length,
    (index) => index,
  ).any((index) => _controllers[index].text != _initial[index]);

  @override
  void dispose() {
    for (final controller in _controllers) {
      controller.dispose();
    }
    super.dispose();
  }

  Future<void> _close() async {
    if (_saving || _confirming) return;
    if (_dirty && widget.isCurrent()) {
      _confirming = true;
      final discard = await showDialog<bool>(
        context: context,
        builder: (dialog) => AlertDialog(
          title: Text(
            vocabText('Discard changes?', 'Değişiklikler silinsin mi?'),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(dialog, false),
              child: Text(vocabText('Keep editing', 'Düzenlemeye devam et')),
            ),
            FilledButton(
              onPressed: () => Navigator.pop(dialog, true),
              child: Text(vocabText('Discard changes', 'Değişiklikleri sil')),
            ),
          ],
        ),
      );
      _confirming = false;
      if (discard != true || !mounted) return;
    }
    Navigator.pop(context);
  }

  Future<void> _save() async {
    if (_saving ||
        !widget.isCurrent() ||
        _key.currentState?.validate() != true) {
      return;
    }
    setState(() {
      _saving = true;
      _failed = false;
    });
    FocusScope.of(context).unfocus();
    try {
      final fields = _controllers
          .map((controller) => controller.text.trim())
          .toList();
      await widget.onSave(fields[0], fields[1], fields[2], fields[3]);
      if (!mounted) return;
      if (widget.isCurrent()) Navigator.pop(context, true);
    } catch (_) {
      if (mounted && widget.isCurrent()) setState(() => _failed = true);
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final lang = LanguageService();
    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) _close();
      },
      child: ListenableBuilder(
        listenable: widget.scope,
        builder: (context, _) => SafeArea(
          child: SingleChildScrollView(
            padding: EdgeInsets.fromLTRB(
              20,
              16,
              20,
              18 + MediaQuery.viewInsetsOf(context).bottom,
            ),
            child: Form(
              key: _key,
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                mainAxisSize: MainAxisSize.min,
                children: [
                  Row(
                    children: [
                      Expanded(
                        child: Text(
                          widget.card == null
                              ? vocabText('Add word', 'Kelime ekle')
                              : vocabText('Edit word', 'Kelimeyi düzenle'),
                          style: AppTheme.editorial(23),
                        ),
                      ),
                      IconButton(
                        tooltip: lang.getString('cancel'),
                        onPressed: _saving ? null : _close,
                        icon: const LuganiIcon('x'),
                      ),
                    ],
                  ),
                  if (!widget.isCurrent())
                    VocabularyNotice(
                      vocabText(
                        'The account or language changed. Close this form and try again.',
                        'Hesap veya dil değişti. Formu kapatıp tekrar dene.',
                      ),
                      error: true,
                    )
                  else ...[
                    const SizedBox(height: 12),
                    _field(
                      0,
                      vocabText('Word or phrase', 'Kelime veya ifade'),
                      100,
                    ),
                    _field(
                      1,
                      vocabText('Turkish translation', 'Türkçe çeviri'),
                      200,
                    ),
                    _field(
                      2,
                      vocabText(
                        'Example sentence (optional)',
                        'Örnek cümle (isteğe bağlı)',
                      ),
                      500,
                    ),
                    _field(
                      3,
                      vocabText(
                        'Personal note (optional)',
                        'Kişisel not (isteğe bağlı)',
                      ),
                      500,
                    ),
                    if (_failed)
                      VocabularyNotice(
                        lang.getString('failed_save_card'),
                        error: true,
                      ),
                    const SizedBox(height: 10),
                    FilledButton(
                      onPressed: _saving ? null : _save,
                      child: Text(lang.getString('save')),
                    ),
                    if (_saving) const LinearProgressIndicator(),
                  ],
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _field(int index, String label, int length) {
    final controller = _controllers[index];
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: ValueListenableBuilder(
        valueListenable: controller,
        builder: (context, value, _) => TextFormField(
          controller: controller,
          textDirection: value.text.isEmpty
              ? null
              : lessonTextDirection(value.text),
          enabled: !_saving,
          maxLength: length,
          minLines: 1,
          maxLines: index < 2 ? 3 : 4,
          decoration: InputDecoration(labelText: label, counterText: ''),
          validator: index < 2
              ? (text) => (text ?? '').trim().isEmpty
                    ? LanguageService().getString('fields_empty_error')
                    : null
              : null,
        ),
      ),
    );
  }
}
