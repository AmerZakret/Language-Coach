import 'package:flutter/material.dart';
import '../core/routes/app_routes.dart';
import '../core/localization/language_service.dart';

class BottomNavBar extends StatelessWidget {
  const BottomNavBar({super.key, required this.currentIndex});

  final int currentIndex;

  static const _routes = [
    AppRoutes.home,
    AppRoutes.lessons,
    AppRoutes.practice,
    AppRoutes.community,
  ];

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: LanguageService(),
      builder: (context, child) {
        final lang = LanguageService();
        return NavigationBar(
          animationDuration: MediaQuery.disableAnimationsOf(context)
              ? Duration.zero
              : const Duration(milliseconds: 180),
          selectedIndex: currentIndex,
          onDestinationSelected: (index) {
            final route = _routes[index];
            if (ModalRoute.of(context)?.settings.name != route) {
              Navigator.pushReplacementNamed(context, route);
            }
          },
          destinations: [
            NavigationDestination(
              icon: const Icon(Icons.home_outlined),
              selectedIcon: const Icon(Icons.home),
              label: lang.getString('home'),
            ),
            NavigationDestination(
              icon: const Icon(Icons.menu_book_outlined),
              label: lang.getString('lessons'),
            ),
            NavigationDestination(
              icon: const Icon(Icons.mic_none_outlined),
              selectedIcon: const Icon(Icons.mic),
              label: lang.getString('practice'),
            ),
            NavigationDestination(
              icon: const Icon(Icons.people_outline),
              selectedIcon: const Icon(Icons.people),
              label: lang.getString('community'),
            ),
          ],
        );
      },
    );
  }
}
