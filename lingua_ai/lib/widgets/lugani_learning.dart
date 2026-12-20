import 'package:flutter/material.dart';
import '../core/theme/app_theme.dart';
import '../core/theme/lugani_tokens.dart';
import '../core/theme/lugani_motion.dart';
import '../models/lesson.dart';

String luganiLessonArt(Lesson? lesson) {
  final title = lesson?.title.toLowerCase() ?? '';
  if (RegExp(
    'coffee|caf[eé]|restaurant|menu|kaffee|kahve|قهوة',
  ).hasMatch(title)) {
    return 'coffee';
  }
  if (RegExp(
    'direction|travel|transport|ticket|station|voyage|viaje|reise|اتجاه|سفر',
  ).hasMatch(title)) {
    return 'map';
  }
  if (RegExp(
    'greet|introduc|conversation|salut|salud|begrüß|تحي',
  ).hasMatch(title)) {
    return 'greetings';
  }
  if (RegExp(
    'speaking|pronunciation',
    caseSensitive: false,
  ).hasMatch(lesson?.category ?? '')) {
    return 'microphone';
  }
  return 'flashcards';
}

class LuganiArt extends StatelessWidget {
  const LuganiArt(this.name, {super.key, this.height});
  final String name;
  final double? height;

  @override
  Widget build(BuildContext context) => Image.asset(
    'assets/images/lugani-art/$name.webp',
    height: height,
    fit: BoxFit.contain,
    excludeFromSemantics: true,
  );
}

class LuganiIcon extends StatelessWidget {
  const LuganiIcon(
    this.name, {
    super.key,
    this.size = LuganiTokens.icon,
    this.color,
    this.directional = false,
  });
  final String name;
  final double size;
  final Color? color;
  final bool directional;

  @override
  Widget build(BuildContext context) {
    final icon = Image.asset(
      'assets/images/lugani-icons/$name.png',
      width: size,
      height: size,
      color: color ?? IconTheme.of(context).color,
      excludeFromSemantics: true,
    );
    return directional && Directionality.of(context) == TextDirection.rtl
        ? Transform.flip(flipX: true, child: icon)
        : icon;
  }
}

class LuganiProgress extends StatelessWidget {
  const LuganiProgress(
    this.value,
    this.label, {
    super.key,
    this.goal = false,
    this.height = 9,
  });
  final double value;
  final String label;
  final bool goal;
  final double height;

  @override
  Widget build(BuildContext context) {
    final colors = LuganiTokens.of(context);
    return TweenAnimationBuilder<double>(
      tween: Tween(end: value.clamp(0.0, 1.0)),
      duration: LuganiMotion.duration(context, LuganiMotion.component),
      curve: LuganiMotion.curve,
      builder: (context, frame, _) => LinearProgressIndicator(
        value: frame,
        minHeight: height,
        semanticsLabel: label,
        semanticsValue: '${(value * 100).round()}',
        backgroundColor: colors.track,
        color: goal ? colors.sage : AppTheme.actionFill,
        borderRadius: BorderRadius.circular(height),
      ),
    );
  }
}

typedef LuganiPhrase = ({
  String text,
  String translation,
  String locale,
  String language,
});

LuganiPhrase luganiDailyPhrase(String language, String art) {
  final now = DateTime.now();
  final day =
      DateTime.utc(now.year, now.month, now.day).millisecondsSinceEpoch ~/
      86400000;
  const translations = [
    'Günün nasıl geçiyor?',
    'Yardımın için teşekkürler.',
    'Bunu tekrar söyleyebilir misin?',
  ];
  final (locale, phrases) = switch (language) {
    'de' => (
      'de-DE',
      [
        'Wie läuft dein Tag?',
        'Danke für deine Hilfe.',
        'Kannst du das noch mal sagen?',
      ],
    ),
    'fr' => (
      'fr-FR',
      [
        'Comment se passe ta journée ?',
        'Merci pour ton aide.',
        'Pourrais-tu répéter ?',
      ],
    ),
    'es' => (
      'es-ES',
      ['¿Cómo va tu día?', 'Gracias por tu ayuda.', '¿Puedes repetirlo?'],
    ),
    'ar' => (
      'ar-SA',
      [
        'كيف يسير يومك؟',
        'شكرًا على مساعدتك.',
        'هل يمكنك أن تقول ذلك مرة أخرى؟',
      ],
    ),
    _ => (
      'en-US',
      [
        'How’s your day going?',
        'Thanks for your help.',
        'Could you say that again?',
      ],
    ),
  };
  if (locale == 'en-US' && art == 'coffee') {
    return (
      text: 'Could I get a coffee, please?',
      translation: 'Bir kahve alabilir miyim, lütfen?',
      locale: locale,
      language: language,
    );
  }
  final index = day % phrases.length;
  return (
    text: phrases[index],
    translation: translations[index],
    locale: locale,
    language: language,
  );
}
