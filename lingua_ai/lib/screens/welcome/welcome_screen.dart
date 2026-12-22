import 'package:flutter/material.dart';

import '../../core/localization/language_service.dart';
import '../../core/routes/app_routes.dart';
import '../../core/theme/app_theme.dart';
import '../../core/theme/lugani_motion.dart';
import '../../services/entry_state.dart';
import '../../services/sound_service.dart';
import '../../services/theme_service.dart';
import 'entry_flow.dart';
import 'onboarding_screen.dart';
import 'welcome_art.dart';
import 'welcome_copy.dart';

/// The single signed-out welcome: brand, rotating art, value proposition and
/// all three entry actions available immediately.
class WelcomeScreen extends StatelessWidget {
  const WelcomeScreen({super.key});

  static Future<void> begin(BuildContext context, EntryPath path) async {
    final draft = await EntryState.readDraft();
    final language = draft?.language ?? await EntryState.storedLearningLanguage();
    final resume = draft != null && draft.path == path ? draft.step : OnboardingStep.language;
    if (!context.mounted) return;
    await Navigator.pushNamed(
      context,
      AppRoutes.onboarding,
      arguments: OnboardingArguments(path: path, step: resume, language: language),
    );
  }

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: Listenable.merge([LanguageService(), ThemeService()]),
      builder: (context, _) => Scaffold(
        body: SafeArea(
          child: LayoutBuilder(
            builder: (context, box) {
              final wide = box.maxWidth >= 860;
              final copy = _WelcomeCopy(wide: wide, compact: !wide && box.maxHeight < 720);
              const art = WelcomeArt();
              if (wide) {
                return Column(
                  children: [
                    const EntryHeader(),
                    Expanded(
                      child: Center(
                        child: ConstrainedBox(
                          constraints: const BoxConstraints(maxWidth: 1240),
                          child: Padding(
                            padding: const EdgeInsets.fromLTRB(32, 8, 32, 28),
                            child: Row(
                              children: [
                                Expanded(
                                  flex: 6,
                                  child: SingleChildScrollView(child: copy),
                                ),
                                const SizedBox(width: 40),
                                Expanded(
                                  flex: 6,
                                  child: ConstrainedBox(
                                    constraints: const BoxConstraints(maxHeight: 560),
                                    child: const AspectRatio(aspectRatio: 1.12, child: art),
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ),
                      ),
                    ),
                  ],
                );
              }
              // Short phones (e.g. 360×640) keep all three actions in view at
              // normal text scale; larger text and landscape still scroll.
              final compact = box.maxHeight < 720;
              return Column(
                children: [
                  const EntryHeader(),
                  Expanded(
                    child: SingleChildScrollView(
                      padding: EdgeInsets.fromLTRB(20, 4, 20, compact ? 12 : 20),
                      child: Center(
                        child: ConstrainedBox(
                          constraints: const BoxConstraints(maxWidth: 560),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.stretch,
                            children: [
                              SizedBox(
                                height: compact
                                    ? (box.maxHeight * .24).clamp(120.0, 170.0)
                                    : (box.maxHeight * .32).clamp(150.0, 360.0),
                                child: art,
                              ),
                              SizedBox(height: compact ? 10 : 14),
                              copy,
                            ],
                          ),
                        ),
                      ),
                    ),
                  ),
                ],
              );
            },
          ),
        ),
      ),
    );
  }
}

class _WelcomeCopy extends StatelessWidget {
  const _WelcomeCopy({required this.wide, this.compact = false});
  final bool wide;
  final bool compact;

  @override
  Widget build(BuildContext context) {
    final text = Theme.of(context).textTheme;
    final actions = [
      FilledButton(
        key: const Key('welcome-get-started'),
        onPressed: () {
          SoundService().feedback(LuganiFeedback.tap);
          WelcomeScreen.begin(context, EntryPath.setup);
        },
        style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(52)),
        child: Text(welcomeCopy('getStarted')),
      ),
      const SizedBox(height: 10),
      OutlinedButton(
        key: const Key('welcome-sign-in'),
        onPressed: () => Navigator.pushNamed(context, AppRoutes.login),
        style: OutlinedButton.styleFrom(minimumSize: const Size.fromHeight(50)),
        child: Text(welcomeCopy('haveAccount')),
      ),
      const SizedBox(height: 4),
      TextButton(
        key: const Key('welcome-guest'),
        onPressed: () => WelcomeScreen.begin(context, EntryPath.guest),
        style: TextButton.styleFrom(minimumSize: const Size.fromHeight(48)),
        child: Text(welcomeCopy('continueGuest')),
      ),
      Text(
        welcomeCopy('guestHint'),
        textAlign: TextAlign.center,
        style: text.bodySmall?.copyWith(color: AppTheme.textSecondary),
      ),
    ];
    return LuganiEntrance(
      duration: LuganiMotion.page,
      child: Column(
        crossAxisAlignment: wide ? CrossAxisAlignment.start : CrossAxisAlignment.stretch,
        mainAxisSize: MainAxisSize.min,
        children: [
          Semantics(
            header: true,
            child: Text(
              welcomeCopy('welcomeTitle'),
              textAlign: wide ? TextAlign.start : TextAlign.center,
              style: AppTheme.editorial(wide ? 48 : compact ? 26 : MediaQuery.sizeOf(context).width < 400 ? 29 : 32).copyWith(height: 1.06),
            ),
          ),
          const SizedBox(height: 8),
          Text(
            welcomeCopy('welcomeBody'),
            textAlign: wide ? TextAlign.start : TextAlign.center,
            style: text.bodyLarge?.copyWith(color: AppTheme.textSecondary, height: 1.45),
          ),
          SizedBox(height: wide ? 28 : compact ? 12 : 16),
          ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 400),
            child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: actions),
          ),
        ],
      ),
    );
  }
}
