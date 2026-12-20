import 'package:flutter/material.dart';
import '../../core/localization/language_service.dart';
import '../../core/routes/app_routes.dart';
import '../../widgets/bottom_nav_bar.dart';

class PracticeScreen extends StatelessWidget {
  const PracticeScreen({super.key});

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: LanguageService(),
      builder: (context, child) {
        final lang = LanguageService();
        const activities = [
          (
            Icons.mic_none,
            'pronunciation_practice',
            AppRoutes.pronunciationPractice,
          ),
          (Icons.chat_bubble_outline, 'ai_coach', AppRoutes.aiCoach),
          (Icons.edit_outlined, 'writing_practice', AppRoutes.writing),
          (Icons.style_outlined, 'flashcards', AppRoutes.flashcards),
        ];
        return Scaffold(
          appBar: AppBar(
            title: Text(lang.getString('practice')),
            actions: [
              IconButton(
                icon: const Icon(Icons.person_outline),
                tooltip: lang.getString('profile'),
                onPressed: () =>
                    Navigator.pushNamed(context, AppRoutes.profile),
              ),
            ],
          ),
          bottomNavigationBar: const BottomNavBar(currentIndex: 2),
          body: SafeArea(
            child: Center(
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 560),
                child: ListView.separated(
                  padding: const EdgeInsets.all(16),
                  itemCount: activities.length,
                  separatorBuilder: (_, _) => const Divider(height: 1),
                  itemBuilder: (context, index) {
                    final (icon, label, route) = activities[index];
                    return ListTile(
                      minTileHeight: 60,
                      leading: Icon(icon),
                      title: Text(lang.getString(label)),
                      trailing: const Icon(Icons.chevron_right),
                      onTap: () => Navigator.pushNamed(context, route),
                    );
                  },
                ),
              ),
            ),
          ),
        );
      },
    );
  }
}
