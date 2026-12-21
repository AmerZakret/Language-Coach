import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter_tts/flutter_tts.dart';
import '../../core/localization/language_service.dart';
import '../../core/theme/app_theme.dart';
import '../../core/theme/lugani_tokens.dart';
import '../../widgets/lesson_text.dart';

String vocabText(String english, String turkish) =>
    LanguageService().currentLanguage == 'tr' ? turkish : english;

class VocabularySpeech {
  final FlutterTts _tts = FlutterTts();
  int _generation = 0;

  Future<void> speak(String text, String locale, VoidCallback onError) async {
    final generation = ++_generation;
    try {
      await _tts.stop();
      if (generation != _generation) return;
      await _tts.setLanguage(locale);
      if (generation != _generation) return;
      await _tts.setSpeechRate(0.5);
      if (generation != _generation) return;
      await _tts.speak(text);
    } catch (_) {
      if (generation == _generation) onError();
    }
  }

  Future<void> stop() async {
    _generation++;
    try {
      await _tts.stop();
    } catch (_) {
      // A speech engine may be unavailable on the current platform.
    }
  }
}

class VocabularyPanel extends StatelessWidget {
  const VocabularyPanel({
    super.key,
    required this.child,
    this.color,
    this.padding = const EdgeInsets.all(LuganiTokens.space),
    this.elevated = false,
  });

  final Widget child;
  final Color? color;
  final EdgeInsetsGeometry padding;
  final bool elevated;

  @override
  Widget build(BuildContext context) => Container(
    width: double.infinity,
    padding: padding,
    decoration: BoxDecoration(
      color: color ?? Theme.of(context).colorScheme.surface,
      borderRadius: BorderRadius.circular(LuganiTokens.panelRadius),
      border: Border.all(color: AppTheme.divider),
      boxShadow: elevated ? AppTheme.cardShadow : null,
    ),
    child: child,
  );
}

class VocabularyNotice extends StatelessWidget {
  const VocabularyNotice(this.message, {super.key, this.error = false});

  final String message;
  final bool error;

  @override
  Widget build(BuildContext context) => Semantics(
    liveRegion: true,
    child: Container(
      width: double.infinity,
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 11),
      decoration: BoxDecoration(
        color: error ? AppTheme.errorSurface : AppTheme.warningSurface,
        borderRadius: BorderRadius.circular(12),
      ),
      child: Text(
        message,
        style: TextStyle(color: error ? AppTheme.error : AppTheme.warning),
      ),
    ),
  );
}

class VocabularyText extends StatelessWidget {
  const VocabularyText(this.text, {super.key, this.style, this.center = false});

  final String text;
  final TextStyle? style;
  final bool center;

  @override
  Widget build(BuildContext context) => Text(
    text,
    style: style,
    textDirection: lessonTextDirection(text),
    textAlign: center ? TextAlign.center : TextAlign.start,
  );
}

void showVocabularyAudioError(BuildContext context) {
  ScaffoldMessenger.of(context).showSnackBar(
    SnackBar(
      content: Text(
        vocabText(
          'Pronunciation is unavailable.',
          'Sesli okuma kullanılamıyor.',
        ),
      ),
    ),
  );
}
