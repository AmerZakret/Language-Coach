import 'dart:async';
import '../../widgets/account_deletion_action.dart';
import '../../widgets/safety_actions.dart';
import 'package:flutter/material.dart';
import '../../core/theme/app_theme.dart';
import '../../core/localization/language_service.dart';
import '../../services/auth_service.dart';
import '../../services/progress_service.dart';
import '../../services/sound_service.dart';
import '../../services/theme_service.dart';
import '../../core/localization/target_language_service.dart';
import '../../widgets/target_language_modal.dart';
import '../../core/routes/app_routes.dart';
import '../../services/user_api_service.dart';
import '../../services/api_response.dart';

class ProfileScreen extends StatelessWidget {
  const ProfileScreen({super.key, this.settings = false});

  final bool settings;

  Future<void> _confirmProgressReset(BuildContext context) async {
    final lang = LanguageService();
    final session = AuthService().captureSession();
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: Text(lang.getString('reset_learning_progress')),
        content: Text(lang.getString('reset_learning_confirm')),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(dialogContext, false),
            child: Text(lang.getString('cancel')),
          ),
          TextButton(
            onPressed: () => Navigator.pop(dialogContext, true),
            child: Text(lang.getString('reset_learning_progress')),
          ),
        ],
      ),
    );
    if (confirmed != true || !context.mounted || !session.isDataCurrent) return;
    String message;
    try {
      final saved = await ProgressService().resetProgress();
      message = saved ? 'reset_learning_saved' : 'reset_learning_pending';
    } catch (_) {
      message = 'reset_learning_failed';
    }
    if (context.mounted && session.isDataCurrent) {
      if (message == 'reset_learning_saved') {
        unawaited(SoundService().feedback(LuganiFeedback.confirm));
      } else if (message == 'reset_learning_failed') {
        unawaited(SoundService().feedback(LuganiFeedback.notification));
      }
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(SnackBar(content: Text(lang.getString(message))));
    }
  }

  void _showEditNameDialog(
    BuildContext context,
    AuthService auth,
    LanguageService lang,
  ) {
    if (auth.isGuest) return;
    final session = auth.captureSession();

    final controller = TextEditingController(text: auth.currentUserName);

    showDialog(
      context: context,
      builder: (context) {
        return AlertDialog(
          backgroundColor: AppTheme.surfaceColor,
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(24),
          ),
          title: Text(
            lang.getString('full_name'),
            style: TextStyle(
              color: AppTheme.textPrimaryColor,
              fontWeight: FontWeight.w900,
            ),
          ),
          content: TextField(
            controller: controller,
            style: TextStyle(color: AppTheme.textPrimaryColor),
            decoration: InputDecoration(
              hintText: lang.getString('full_name'),
              hintStyle: const TextStyle(color: Colors.grey),
              enabledBorder: UnderlineInputBorder(
                borderSide: BorderSide(
                  color: AppTheme.primaryColor.withValues(alpha: 0.3),
                ),
              ),
              focusedBorder: const UnderlineInputBorder(
                borderSide: BorderSide(color: AppTheme.primaryColor),
              ),
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(context),
              child: Text(
                lang.getString('cancel'),
                style: const TextStyle(color: Colors.grey),
              ),
            ),
            TextButton(
              onPressed: () async {
                if (!session.isDataCurrent || !context.mounted) return;
                final newName = controller.text.trim();
                if (newName.isNotEmpty && newName != auth.currentUserName) {
                  try {
                    await UserApiService().updateProfile(name: newName);
                    if (!session.isDataCurrent || !context.mounted) return;
                    auth.updateName(newName);
                    unawaited(SoundService().feedback(LuganiFeedback.confirm));
                  } catch (e) {
                    if (context.mounted && canHandleApiError(session, e)) {
                      unawaited(
                        SoundService().feedback(LuganiFeedback.notification),
                      );
                      ScaffoldMessenger.of(
                        context,
                      ).showSnackBar(SnackBar(content: Text(e.toString())));
                    }
                    return;
                  }
                }
                if (context.mounted && session.isDataCurrent) {
                  Navigator.pop(context);
                }
              },
              child: Text(
                lang.getString('save'),
                style: const TextStyle(
                  color: AppTheme.primaryColor,
                  fontWeight: FontWeight.bold,
                ),
              ),
            ),
          ],
        );
      },
    );
  }

  @override
  Widget build(BuildContext context) {
    final lang = LanguageService();
    final target = TargetLanguageService();
    final auth = AuthService();
    final progress = ProgressService();
    final sound = SoundService();
    final theme = ThemeService();
    return ListenableBuilder(
      listenable: Listenable.merge([
        lang,
        target,
        auth,
        progress,
        sound,
        theme,
      ]),
      builder: (context, child) => Scaffold(
        appBar: AppBar(
          title: Text(
            lang.getString(settings ? 'settings' : 'profile_settings_title'),
          ),
        ),
        body: SafeArea(
          top: false,
          child: Align(
            alignment: Alignment.topCenter,
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 560),
              child: ListView(
                padding: const EdgeInsets.fromLTRB(18, 14, 18, 28),
                children: [
                  _section(lang.getString('account_settings')),
                  ListTile(
                    contentPadding: EdgeInsets.zero,
                    leading: const Icon(Icons.person_outline),
                    title: Text(
                      auth.isGuest
                          ? lang.getString('guest_user')
                          : auth.currentUserName,
                    ),
                    subtitle: auth.currentUserEmail.isEmpty
                        ? null
                        : Text(auth.currentUserEmail),
                    trailing: auth.isGuest
                        ? null
                        : IconButton(
                            tooltip: lang.getString('edit_name'),
                            icon: const Icon(Icons.edit_outlined),
                            onPressed: () =>
                                _showEditNameDialog(context, auth, lang),
                          ),
                  ),
                  _section(lang.getString('learning_stats')),
                  Wrap(
                    spacing: 20,
                    runSpacing: 9,
                    children: [
                      _stat(lang.getString('xp'), progress.totalXp),
                      if (auth.token.isNotEmpty &&
                          progress.hasAcknowledgedProgress)
                        _stat(lang.getString('streak'), progress.streak),
                      _stat(
                        lang.getString('completed'),
                        progress.completedLessonsCount,
                      ),
                    ],
                  ),
                  TextButton(
                    onPressed: () => _confirmProgressReset(context),
                    child: Text(lang.getString('reset_learning_progress')),
                  ),
                  _section(lang.getString('learning_settings')),
                  ListTile(
                    contentPadding: EdgeInsets.zero,
                    title: Text(lang.getString('interface_language')),
                    trailing: DropdownButton<String>(
                      value: lang.currentLanguage,
                      underline: const SizedBox(),
                      items: const [
                        DropdownMenuItem(value: 'en', child: Text('English')),
                        DropdownMenuItem(value: 'tr', child: Text('Türkçe')),
                      ],
                      onChanged: (value) {
                        if (value != null) lang.changeLanguage(value);
                      },
                    ),
                  ),
                  ListTile(
                    contentPadding: EdgeInsets.zero,
                    title: Text(lang.getString('target_language')),
                    subtitle: Text(
                      target.getLanguageName(target.currentLanguage),
                    ),
                    trailing: const Icon(Icons.chevron_right),
                    onTap: () => showModalBottomSheet<void>(
                      context: context,
                      useSafeArea: true,
                      isScrollControlled: true,
                      builder: (_) => const TargetLanguageModal(),
                    ),
                  ),
                  SwitchListTile(
                    contentPadding: EdgeInsets.zero,
                    title: Text(lang.getString('sound_effects')),
                    value: sound.isSoundEnabled,
                    onChanged: (_) => sound.toggleSound(),
                  ),
                  SwitchListTile(
                    title: Text(lang.getString('haptic_feedback')),
                    value: sound.hapticsEnabled,
                    onChanged: (_) => sound.toggleHaptics(),
                  ),
                  SwitchListTile(
                    title: Text(lang.getString('reduce_motion')),
                    value: sound.reducedMotion,
                    onChanged: (_) => sound.toggleReducedMotion(),
                  ),
                  _section(lang.getString('appearance')),
                  SwitchListTile(
                    contentPadding: EdgeInsets.zero,
                    title: Text(lang.getString('dark_mode')),
                    value: theme.isDarkMode,
                    onChanged: (value) {
                      unawaited(theme.setDarkMode(value));
                      unawaited(sound.feedback(LuganiFeedback.toggle));
                    },
                  ),
                  const SizedBox(height: 16),
                  if (auth.token.isNotEmpty)
                    AccountDeletionAction(
                      key: ValueKey(auth.captureSession().revision),
                    ),
                  OutlinedButton.icon(
                    onPressed: () async {
                      final session = auth.captureSession();
                      if (!await confirmSafetyAction(
                            context,
                            'logout',
                            'logout_confirm',
                          ) ||
                          !context.mounted ||
                          !session.isCurrent) {
                        return;
                      }
                      try {
                        if (!await auth.revokeAndLogout() || !context.mounted) {
                          return;
                        }
                      } catch (_) {
                        if (context.mounted && session.isCurrent) {
                          unawaited(
                            sound.feedback(LuganiFeedback.notification),
                          );
                          ScaffoldMessenger.of(context).showSnackBar(
                            SnackBar(
                              content: Text(
                                lang.getString('logout_unconfirmed'),
                              ),
                            ),
                          );
                        }
                        return;
                      }
                      Navigator.pushNamedAndRemoveUntil(
                        context,
                        AppRoutes.login,
                        (_) => false,
                      );
                    },
                    style: OutlinedButton.styleFrom(
                      foregroundColor: AppTheme.error,
                    ),
                    icon: const Icon(Icons.logout),
                    label: Text(lang.getString('logout')),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _section(String title) => Padding(
    padding: const EdgeInsets.only(top: 12, bottom: 5),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        const Divider(),
        const SizedBox(height: 6),
        Semantics(
          header: true,
          child: Text(title, style: AppTheme.editorial(22)),
        ),
      ],
    ),
  );

  Widget _stat(String label, int value) => Padding(
    padding: const EdgeInsets.symmetric(vertical: 5),
    child: Text(
      '$value $label',
      style: TextStyle(
        color: AppTheme.textPrimary,
        fontWeight: FontWeight.w600,
      ),
    ),
  );
}
