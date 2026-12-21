import 'dart:async';

import 'package:flutter/material.dart';

import '../../core/localization/language_service.dart';
import '../../core/localization/target_language_service.dart';
import '../../core/routes/app_routes.dart';
import '../../core/theme/app_theme.dart';
import '../../core/theme/lugani_motion.dart';
import '../../core/theme/lugani_tokens.dart';
import '../../services/sound_service.dart';
import '../../widgets/bottom_nav_bar.dart';
import '../../widgets/lugani_learning.dart';

class PracticeScreen extends StatelessWidget {
  const PracticeScreen({super.key});

  static const _activities = [
    (
      'microphone',
      'pronunciation_practice',
      'practice_voice_body',
      'speaking',
      AppRoutes.pronunciationPractice,
    ),
    (
      'chat-circle-dots',
      'ai_coach',
      'practice_coach_body',
      'chat',
      AppRoutes.aiCoach,
    ),
    (
      'pencil-line',
      'writing_practice',
      'practice_writing_body',
      'writing',
      AppRoutes.writing,
    ),
    (
      'cards',
      'flashcards',
      'practice_cards_body',
      'cards',
      AppRoutes.flashcards,
    ),
  ];

  void _open(BuildContext context, String route) {
    unawaited(SoundService().feedback(LuganiFeedback.select));
    Navigator.pushNamed(context, route, arguments: AppRoutes.practice);
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: Listenable.merge([LanguageService(), TargetLanguageService()]),
    builder: (context, _) {
      final lang = LanguageService();
      final t = lang.getString;
      final language = TargetLanguageService();
      final colors = LuganiTokens.of(context);
      final phrase = luganiDailyPhrase(language.currentLanguage, 'microphone');
      return Scaffold(
        appBar: AppBar(
          title: Text(t('practice'), style: AppTheme.editorial(23)),
          actions: [
            IconButton(
              icon: const LuganiIcon('user'),
              tooltip: t('profile'),
              onPressed: () => Navigator.pushNamed(context, AppRoutes.profile),
            ),
          ],
        ),
        bottomNavigationBar: const BottomNavBar(currentIndex: 2),
        body: SafeArea(
          top: false,
          child: Center(
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 1000),
              child: ListView(
                padding: const EdgeInsets.fromLTRB(16, 7, 16, 24),
                children: [
                  Wrap(
                    spacing: 12,
                    runSpacing: 8,
                    crossAxisAlignment: WrapCrossAlignment.center,
                    children: [
                      Text(
                        t('practice_intro'),
                        style: TextStyle(color: AppTheme.textSecondary),
                      ),
                      DecoratedBox(
                        decoration: BoxDecoration(
                          color: AppTheme.surfaceColor,
                          border: Border.all(color: AppTheme.divider),
                          borderRadius: BorderRadius.circular(24),
                        ),
                        child: Padding(
                          padding: const EdgeInsets.symmetric(
                            horizontal: 10,
                            vertical: 6,
                          ),
                          child: Row(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              LuganiIcon(
                                'globe',
                                size: 17,
                                color: colors.accent,
                              ),
                              const SizedBox(width: 6),
                              Text(
                                language.getLanguageName(
                                  language.currentLanguage,
                                ),
                              ),
                            ],
                          ),
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 15),
                  LuganiEntrance(
                    duration: LuganiMotion.page,
                    child: _PracticePanel(
                      color: colors.hero,
                      child: LayoutBuilder(
                        builder: (context, constraints) {
                          final artWidth = constraints.maxWidth < 345
                              ? 82.0
                              : 110.0;
                          return Row(
                            children: [
                              Expanded(
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Text(
                                      t('pronunciation_practice'),
                                      style: TextStyle(
                                        color: colors.accent,
                                        fontWeight: FontWeight.w800,
                                      ),
                                    ),
                                    const SizedBox(height: 5),
                                    Text(
                                      t('practice_feature'),
                                      style: AppTheme.editorial(27),
                                    ),
                                    const SizedBox(height: 5),
                                    Text(
                                      t('practice_feature_body'),
                                      style: TextStyle(
                                        color: AppTheme.textSecondary,
                                        fontSize: 13,
                                      ),
                                    ),
                                    const SizedBox(height: 12),
                                    FilledButton(
                                      onPressed: () => _open(
                                        context,
                                        AppRoutes.pronunciationPractice,
                                      ),
                                      child: Text(t('practice_start')),
                                    ),
                                  ],
                                ),
                              ),
                              const SizedBox(width: 8),
                              SizedBox(
                                width: artWidth,
                                child: const LuganiArt('microphone'),
                              ),
                            ],
                          );
                        },
                      ),
                    ),
                  ),
                  const SizedBox(height: 19),
                  Text(t('practice_modes'), style: AppTheme.editorial(22)),
                  const SizedBox(height: 8),
                  Card(
                    margin: EdgeInsets.zero,
                    child: Column(
                      children: [
                        for (final (icon, label, description, skill, route)
                            in _activities) ...[
                          if (route != AppRoutes.pronunciationPractice)
                            Divider(
                              height: 1,
                              indent: 12,
                              endIndent: 12,
                              color: AppTheme.divider,
                            ),
                          ListTile(
                            contentPadding: const EdgeInsets.symmetric(
                              horizontal: 12,
                              vertical: 2,
                            ),
                            minTileHeight: 59,
                            leading: _PracticeIcon(icon, skill),
                            title: Text(
                              t(label),
                              style: AppTheme.editorial(17),
                            ),
                            subtitle: Text(
                              t(description),
                              style: TextStyle(
                                color: AppTheme.textSecondary,
                                fontSize: 12,
                              ),
                            ),
                            trailing: const LuganiIcon(
                              'arrow-right',
                              size: 17,
                              directional: true,
                            ),
                            onTap: () => _open(context, route),
                          ),
                        ],
                      ],
                    ),
                  ),
                  const SizedBox(height: 14),
                  _PracticePanel(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          t('practice_daily'),
                          style: TextStyle(
                            color: colors.accent,
                            fontWeight: FontWeight.w800,
                          ),
                        ),
                        const SizedBox(height: 6),
                        Text(
                          phrase.text,
                          textDirection: phrase.language == 'ar'
                              ? TextDirection.rtl
                              : TextDirection.ltr,
                          style: AppTheme.editorial(21),
                        ),
                        if (phrase.language != 'en' ||
                            lang.currentLanguage == 'tr')
                          Text(
                            phrase.translation,
                            style: TextStyle(color: AppTheme.textSecondary),
                          ),
                      ],
                    ),
                  ),
                  const SizedBox(height: 12),
                  _PracticePanel(
                    child: Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        const _PracticeIcon('speaker-high', 'writing'),
                        const SizedBox(width: 12),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                t('practice_tip_title'),
                                style: AppTheme.editorial(17),
                              ),
                              const SizedBox(height: 3),
                              Text(
                                t('practice_tip_body'),
                                style: TextStyle(
                                  color: AppTheme.textSecondary,
                                  fontSize: 13,
                                ),
                              ),
                            ],
                          ),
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
    },
  );
}

class _PracticePanel extends StatelessWidget {
  const _PracticePanel({required this.child, this.color});
  final Widget child;
  final Color? color;

  @override
  Widget build(BuildContext context) => Container(
    padding: const EdgeInsets.all(LuganiTokens.space),
    decoration: BoxDecoration(
      color: color ?? AppTheme.surfaceColor,
      border: Border.all(color: AppTheme.divider),
      borderRadius: BorderRadius.circular(LuganiTokens.panelRadius),
    ),
    child: child,
  );
}

class _PracticeIcon extends StatelessWidget {
  const _PracticeIcon(this.name, this.skill);
  final String name;
  final String skill;

  @override
  Widget build(BuildContext context) {
    final colors = AppTheme.skill(skill);
    return Container(
      width: 40,
      height: 40,
      decoration: BoxDecoration(
        color: colors.surface,
        borderRadius: BorderRadius.circular(12),
      ),
      alignment: Alignment.center,
      child: LuganiIcon(name, size: 21, color: colors.ink),
    );
  }
}
