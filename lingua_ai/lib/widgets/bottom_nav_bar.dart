import 'dart:async';
import 'package:flutter/material.dart';
import '../core/localization/language_service.dart';
import '../core/routes/app_routes.dart';
import '../core/theme/app_theme.dart';
import '../core/theme/lugani_tokens.dart';
import '../core/theme/lugani_motion.dart';
import '../services/sound_service.dart';
import 'lugani_brand.dart';
import 'lugani_learning.dart';

typedef LuganiDestination = ({String route, String label, String icon});

const homeDestination = (route: AppRoutes.home, label: 'home', icon: 'house');
const lessonsDestination = (
  route: AppRoutes.lessons,
  label: 'lessons',
  icon: 'book-open',
);
const practiceDestination = (
  route: AppRoutes.practice,
  label: 'practice',
  icon: 'microphone',
);
const chatDestination = (
  route: AppRoutes.aiCoach,
  label: 'chat_short',
  icon: 'chat-circle-dots',
);
const communityDestination = (
  route: AppRoutes.community,
  label: 'community',
  icon: 'users-three',
);
const profileDestination = (
  route: AppRoutes.profile,
  label: 'profile',
  icon: 'user',
);
const settingsDestination = (
  route: AppRoutes.settings,
  label: 'settings',
  icon: 'gear',
);
const writingDestination = (
  route: AppRoutes.writing,
  label: 'writing_short',
  icon: 'pencil-line',
);
const speakingDestination = (
  route: AppRoutes.pronunciationPractice,
  label: 'pronunciation_short',
  icon: 'microphone',
);
const cardsDestination = (
  route: AppRoutes.flashcards,
  label: 'flashcards',
  icon: 'cards',
);
const progressDestination = (
  route: AppRoutes.progress,
  label: 'progress',
  icon: 'trophy',
);

bool luganiWideNavigation(BuildContext context) =>
    MediaQuery.sizeOf(context).width > LuganiTokens.compactWidth;

void _openDestination(BuildContext context, String route) {
  final current = ModalRoute.of(context)?.settings.name;
  if (current != route) {
    if (current != AppRoutes.pronunciationPractice) {
      unawaited(SoundService().feedback(LuganiFeedback.select));
    }
    Navigator.pushReplacementNamed(context, route);
  }
}

class BottomNavBar extends StatelessWidget {
  const BottomNavBar({super.key, required this.currentIndex});
  final int currentIndex;
  static const List<LuganiDestination> _items = [
    homeDestination,
    lessonsDestination,
    practiceDestination,
    chatDestination,
    communityDestination,
  ];

  @override
  Widget build(BuildContext context) {
    if (luganiWideNavigation(context)) return const SizedBox.shrink();
    final colors = LuganiTokens.of(context);
    final lang = LanguageService();
    return ListenableBuilder(
      listenable: lang,
      builder: (context, _) => Material(
        color: colors.sidebar,
        child: SafeArea(
          top: false,
          child: DecoratedBox(
            decoration: BoxDecoration(
              border: Border(top: BorderSide(color: AppTheme.divider)),
            ),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                for (final (index, item) in _items.indexed)
                  Expanded(
                    child: Semantics(
                      button: true,
                      selected: index == currentIndex,
                      child: InkWell(
                        onTap: () => _openDestination(context, item.route),
                        child: AnimatedContainer(
                          duration: LuganiMotion.duration(
                            context,
                            LuganiMotion.component,
                          ),
                          curve: LuganiMotion.curve,
                          decoration: BoxDecoration(
                            color: index == currentIndex
                                ? AppTheme.primaryLight.withValues(alpha: .55)
                                : Colors.transparent,
                            borderRadius: BorderRadius.circular(
                              AppTheme.buttonRadius,
                            ),
                          ),
                          constraints: const BoxConstraints(minHeight: 58),
                          child: Padding(
                            padding: const EdgeInsets.symmetric(
                              vertical: 7,
                              horizontal: 2,
                            ),
                            child: Column(
                              mainAxisAlignment: MainAxisAlignment.center,
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                LuganiIcon(
                                  item.icon,
                                  color: index == currentIndex
                                      ? colors.accent
                                      : AppTheme.textPrimary,
                                ),
                                const SizedBox(height: 4),
                                // WP12: one line, scaled down to fit, so
                                // labels never break mid-word ("Communit/y").
                                FittedBox(
                                  fit: BoxFit.scaleDown,
                                  child: Text(
                                    lang.getString(item.label),
                                    textAlign: TextAlign.center,
                                    maxLines: 1,
                                    softWrap: false,
                                    style: TextStyle(
                                      fontSize: 10,
                                      fontWeight: index == currentIndex
                                          ? FontWeight.w800
                                          : FontWeight.w600,
                                      color: index == currentIndex
                                          ? colors.accent
                                          : AppTheme.textPrimary,
                                    ),
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ),
                      ),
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

class LuganiWideShell extends StatefulWidget {
  const LuganiWideShell({super.key, required this.child});
  final Widget child;

  @override
  State<LuganiWideShell> createState() => _LuganiWideShellState();
}

class _LuganiWideShellState extends State<LuganiWideShell> {
  static final _collapsed = ValueNotifier<bool>(false);

  @override
  Widget build(BuildContext context) {
    if (!luganiWideNavigation(context)) return widget.child;
    final lang = LanguageService();
    final current = ModalRoute.of(context)?.settings.name;
    final tokens = LuganiTokens.of(context);
    return Row(
      children: [
        ListenableBuilder(
          listenable: Listenable.merge([lang, _collapsed]),
          builder: (context, _) {
            final collapsed = _collapsed.value;
            Widget link(LuganiDestination item) {
              final label = lang.getString(item.label);
              final selected = current == item.route;
              final icon = LuganiIcon(
                item.icon,
                color: selected ? tokens.accent : AppTheme.textPrimary,
              );
              final radius = BorderRadius.circular(AppTheme.buttonRadius);
              return Tooltip(
                message: collapsed ? label : '',
                child: Semantics(
                  label: collapsed ? label : null,
                  selected: selected,
                  child: DecoratedBox(
                    decoration: BoxDecoration(
                      color: selected
                          ? AppTheme.primaryLight
                          : Colors.transparent,
                      borderRadius: radius,
                    ),
                    child: ListTile(
                      minTileHeight: LuganiTokens.target,
                      contentPadding: EdgeInsets.symmetric(
                        horizontal: collapsed ? 0 : 10,
                      ),
                      shape: RoundedRectangleBorder(borderRadius: radius),
                      selected: selected,
                      leading: collapsed ? null : icon,
                      title: collapsed
                          ? Center(child: icon)
                          // WP12: never split a destination name mid-word.
                          : Text(
                              label,
                              maxLines: 1,
                              softWrap: false,
                              overflow: TextOverflow.ellipsis,
                            ),
                      onTap: () => _openDestination(context, item.route),
                    ),
                  ),
                ),
              );
            }

            Widget heading(String key) => collapsed
                ? const SizedBox(height: 10)
                : Padding(
                    padding: const EdgeInsetsDirectional.only(
                      start: 10,
                      top: 13,
                      bottom: 3,
                    ),
                    child: Text(
                      lang.getString(key),
                      style: TextStyle(
                        color: AppTheme.textSecondary,
                        fontSize: 11,
                      ),
                    ),
                  );
            final width = collapsed
                ? LuganiTokens.collapsedRail
                : (MediaQuery.sizeOf(context).width * .19)
                      .clamp(220, 290)
                      .toDouble();
            return AnimatedContainer(
              width: width,
              duration: LuganiMotion.duration(context, LuganiMotion.component),
              curve: LuganiMotion.curve,
              child: ClipRect(
                child: OverflowBox(
                  alignment: AlignmentDirectional.topStart,
                  minWidth: width,
                  maxWidth: width,
                  child: Material(
                    color: tokens.sidebar,
                    child: SafeArea(
                      right: false,
                      child: ListView(
                        padding: const EdgeInsets.fromLTRB(11, 15, 11, 18),
                        children: [
                          Wrap(
                            alignment: WrapAlignment.spaceBetween,
                            crossAxisAlignment: WrapCrossAlignment.center,
                            children: [
                              if (!collapsed)
                                const LuganiBrand(width: 135)
                              else
                                Padding(
                                  padding: const EdgeInsets.all(8),
                                  child: Image.asset(
                                    Theme.of(context).brightness ==
                                            Brightness.dark
                                        ? 'assets/images/lugani-mark-dark.png'
                                        : 'assets/images/lugani-mark.png',
                                    width: 37,
                                    semanticLabel: 'Lugani',
                                  ),
                                ),
                              IconButton(
                                tooltip: lang.getString(
                                  collapsed ? 'expand_nav' : 'collapse_nav',
                                ),
                                onPressed: () {
                                  _collapsed.value = !collapsed;
                                  unawaited(
                                    SoundService().feedback(
                                      LuganiFeedback.toggle,
                                    ),
                                  );
                                },
                                icon: const LuganiIcon('sidebar'),
                              ),
                            ],
                          ),
                          const SizedBox(height: 16),
                          link(homeDestination),
                          heading('learn_nav'),
                          link(lessonsDestination),
                          link(cardsDestination),
                          link(progressDestination),
                          heading('practice'),
                          link(practiceDestination),
                          link(writingDestination),
                          link(speakingDestination),
                          link(chatDestination),
                          const Divider(),
                          link(communityDestination),
                          const Divider(),
                          link(profileDestination),
                          link(settingsDestination),
                        ],
                      ),
                    ),
                  ),
                ),
              ),
            );
          },
        ),
        VerticalDivider(width: 1, thickness: 1, color: AppTheme.divider),
        Expanded(key: const ValueKey('workspace'), child: widget.child),
      ],
    );
  }
}
