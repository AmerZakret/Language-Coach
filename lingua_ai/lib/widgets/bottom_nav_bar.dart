import 'package:flutter/material.dart';
import '../core/localization/language_service.dart';
import '../core/routes/app_routes.dart';
import '../core/theme/app_theme.dart';
import 'lugani_brand.dart';

typedef LuganiDestination = ({
  String route,
  String label,
  IconData icon,
  String? skill,
});

const homeDestination = (
  route: AppRoutes.home,
  label: 'home',
  icon: Icons.home_outlined,
  skill: null as String?,
);
const lessonsDestination = (
  route: AppRoutes.lessons,
  label: 'lessons',
  icon: Icons.menu_book_outlined,
  skill: null as String?,
);
const chatDestination = (
  route: AppRoutes.aiCoach,
  label: 'ai_chat',
  icon: Icons.chat_bubble_outline,
  skill: 'chat',
);
const communityDestination = (
  route: AppRoutes.community,
  label: 'community',
  icon: Icons.people_outline,
  skill: null as String?,
);
const profileDestination = (
  route: AppRoutes.profile,
  label: 'profile',
  icon: Icons.person_outline,
  skill: null as String?,
);
const List<LuganiDestination> homePracticeDestinations = [
  (
    route: AppRoutes.writing,
    label: 'writing_short',
    icon: Icons.edit_outlined,
    skill: 'writing',
  ),
  (
    route: AppRoutes.pronunciationPractice,
    label: 'pronunciation_short',
    icon: Icons.mic_none,
    skill: 'speaking',
  ),
  (
    route: AppRoutes.flashcards,
    label: 'flashcards',
    icon: Icons.style_outlined,
    skill: 'cards',
  ),
  chatDestination,
];

bool luganiWideNavigation(BuildContext context) =>
    MediaQuery.sizeOf(context).width >= 960;

void _openDestination(BuildContext context, String route) {
  if (ModalRoute.of(context)?.settings.name != route) {
    Navigator.pushReplacementNamed(context, route);
  }
}

Icon _destinationIcon(LuganiDestination item) => Icon(
  item.icon,
  color: item.skill == null ? null : AppTheme.skill(item.skill!).ink,
);

class BottomNavBar extends StatelessWidget {
  const BottomNavBar({super.key, required this.currentIndex});

  final int currentIndex;
  static const List<LuganiDestination> _items = [
    homeDestination,
    lessonsDestination,
    chatDestination,
    communityDestination,
  ];

  @override
  Widget build(BuildContext context) {
    if (luganiWideNavigation(context)) return const SizedBox.shrink();
    return ListenableBuilder(
      listenable: LanguageService(),
      builder: (context, child) {
        final lang = LanguageService();
        return NavigationBar(
          animationDuration: MediaQuery.disableAnimationsOf(context)
              ? Duration.zero
              : const Duration(milliseconds: 180),
          selectedIndex: currentIndex,
          onDestinationSelected: (index) =>
              _openDestination(context, _items[index].route),
          destinations: [
            for (final item in _items)
              NavigationDestination(
                icon: _destinationIcon(item),
                label: lang.getString(item.label),
              ),
          ],
        );
      },
    );
  }
}

class LuganiWideShell extends StatelessWidget {
  const LuganiWideShell({super.key, required this.child});

  final Widget child;

  @override
  Widget build(BuildContext context) {
    final wide = luganiWideNavigation(context);
    final current = ModalRoute.of(context)?.settings.name;
    final lang = LanguageService();
    return Row(
      children: [
        if (wide)
          SizedBox(
            width: 212,
            child: Material(
              color: AppTheme.surfaceColor,
              child: SafeArea(
                right: false,
                child: ListenableBuilder(
                  listenable: lang,
                  builder: (context, _) => ListView(
                    padding: const EdgeInsets.fromLTRB(12, 20, 12, 16),
                    children: [
                      const Align(
                        alignment: AlignmentDirectional.centerStart,
                        child: Padding(
                          padding: EdgeInsetsDirectional.only(
                            start: 12,
                            bottom: 20,
                          ),
                          child: LuganiBrand(width: 140),
                        ),
                      ),
                      for (final item in <LuganiDestination>[
                        homeDestination,
                        lessonsDestination,
                        chatDestination,
                        ...homePracticeDestinations.take(3),
                        communityDestination,
                        profileDestination,
                      ])
                        ListTile(
                          shape: RoundedRectangleBorder(
                            borderRadius: BorderRadius.circular(9),
                          ),
                          selected: item.route == current,
                          selectedTileColor: item.skill == null
                              ? AppTheme.primaryLight
                              : AppTheme.skill(item.skill!).surface,
                          leading: _destinationIcon(item),
                          title: Text(lang.getString(item.label)),
                          onTap: () => _openDestination(context, item.route),
                        ),
                    ],
                  ),
                ),
              ),
            ),
          ),
        if (wide)
          VerticalDivider(width: 1, thickness: 1, color: AppTheme.divider),
        Expanded(key: const ValueKey('workspace'), child: child),
      ],
    );
  }
}
