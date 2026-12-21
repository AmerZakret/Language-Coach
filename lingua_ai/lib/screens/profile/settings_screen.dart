import 'dart:async';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';

import '../../core/config/client_protocol.dart';
import '../../core/localization/language_service.dart';
import '../../core/localization/target_language_service.dart';
import '../../core/routes/app_routes.dart';
import '../../core/theme/app_theme.dart';
import '../../core/theme/lugani_motion.dart';
import '../../core/theme/lugani_tokens.dart';
import '../../services/auth_service.dart';
import '../../services/connectivity_service.dart';
import '../../services/data_timeline.dart';
import '../../services/offline_queue_service.dart';
import '../../services/progress_service.dart';
import '../../services/sound_service.dart';
import '../../services/theme_service.dart';
import '../../widgets/account_deletion_action.dart';
import '../../widgets/lugani_learning.dart';
import '../../widgets/profile_identity.dart';
import '../../widgets/safety_actions.dart';
import '../../widgets/target_language_modal.dart';
import 'personal_copy.dart';
import 'settings_blocked_users.dart';

enum _Section {
  account('account_settings', 'user', ['email', 'logout', 'sign_in_choices']),
  appearance('appearance', 'sun', [
    'theme',
    'theme_light',
    'theme_dark',
    'theme_system',
    'interface_language',
  ]),
  learning('learning_settings', 'book-open', ['target_language', 'daily_goal']),
  feedback('feedback', 'speaker-high', [
    'sound_effects',
    'haptic_feedback',
    'preview_sounds',
  ]),
  accessibility('accessibility', 'check', ['reduce_motion']),
  privacy('privacy', 'lock-simple', ['blocked_users', 'deletion_request']),
  data('data_sync', 'globe', [
    'connection_offline',
    'queued_changes',
    'reset_learning_progress',
  ]),
  about('about_lugani', 'chat-circle-dots', ['licenses', 'build_label']);

  const _Section(this.label, this.icon, this.terms);
  final String label, icon;
  final List<String> terms;
}

class SettingsScreen extends StatefulWidget {
  const SettingsScreen({super.key});

  @override
  State<SettingsScreen> createState() => _SettingsScreenState();
}

class _SettingsScreenState extends State<SettingsScreen> {
  String _filter = '';

  @override
  Widget build(BuildContext context) {
    if (ModalRoute.of(context)?.settings.arguments == 'learning') {
      return const _SettingsDetail(_Section.learning);
    }
    return ListenableBuilder(
      listenable: LanguageService(),
      builder: (context, _) {
        final language = LanguageService().currentLanguage;
        String fold(String value) =>
            (language == 'tr'
                    ? value.replaceAll('I', 'ı').replaceAll('İ', 'i')
                    : value)
                .toLowerCase();
        final query = fold(_filter.trim());
        final visible = _Section.values.where(
          (section) => [
            section.label,
            ...section.terms,
          ].any((key) => fold(personalText(key)).contains(query)),
        );
        return Scaffold(
          appBar: AppBar(title: Text(personalText('settings'))),
          body: _SettingsBody(
            children: [
              TextField(
                onChanged: (value) => setState(() => _filter = value),
                textInputAction: TextInputAction.search,
                decoration: InputDecoration(
                  labelText: personalText('settings_search'),
                  prefixIcon: const Icon(Icons.search),
                ),
              ),
              const SizedBox(height: 14),
              if (visible.isEmpty)
                Semantics(
                  liveRegion: true,
                  child: Text(personalText('settings_none')),
                )
              else
                Card(
                  margin: EdgeInsets.zero,
                  child: Column(
                    children: [
                      for (final section in visible)
                        ListTile(
                          leading: LuganiIcon(
                            section.icon,
                            color: LuganiTokens.of(context).accent,
                          ),
                          title: Text(personalText(section.label)),
                          trailing: const LuganiIcon(
                            'arrow-right',
                            size: 18,
                            directional: true,
                          ),
                          onTap: () {
                            FocusScope.of(context).unfocus();
                            Navigator.of(context).push<void>(
                              MaterialPageRoute(
                                builder: (_) => _SettingsDetail(section),
                              ),
                            );
                          },
                        ),
                    ],
                  ),
                ),
            ],
          ),
        );
      },
    );
  }
}

class _SettingsBody extends StatelessWidget {
  const _SettingsBody({required this.children});
  final List<Widget> children;

  @override
  Widget build(BuildContext context) => SafeArea(
    top: false,
    child: Align(
      alignment: Alignment.topCenter,
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 620),
        child: ListView(
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 28),
          keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
          children: children,
        ),
      ),
    ),
  );
}

class _SettingsDetail extends StatelessWidget {
  const _SettingsDetail(this.section);
  final _Section section;

  @override
  Widget build(BuildContext context) {
    final auth = AuthService();
    final lang = LanguageService();
    final theme = ThemeService();
    final target = TargetLanguageService();
    final sound = SoundService();
    final timeline = DataTimeline();
    return ListenableBuilder(
      listenable: Listenable.merge([
        auth,
        lang,
        theme,
        target,
        sound,
        timeline,
      ]),
      builder: (context, _) => Scaffold(
        appBar: AppBar(title: Text(personalText(section.label))),
        body: _SettingsBody(
          children: [
            LuganiEntrance(
              duration: LuganiMotion.page,
              child: Card(
                margin: EdgeInsets.zero,
                child: Padding(
                  padding: const EdgeInsets.all(16),
                  child: Column(
                    key: ValueKey((auth.sessionVersion, timeline.revision)),
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: switch (section) {
                      _Section.account => [
                        Row(
                          children: [
                            ProfileIdentity(
                              name: auth.isGuest || !auth.hasCurrentProfile
                                  ? null
                                  : auth.currentUserName,
                              size: 48,
                            ),
                            const SizedBox(width: 10),
                            Expanded(
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(
                                    auth.isGuest
                                        ? personalText('guest_learner')
                                        : auth.currentUserName,
                                    style: AppTheme.editorial(18),
                                  ),
                                  if (!auth.isGuest &&
                                      auth.currentUserEmail.isNotEmpty)
                                    Text(
                                      auth.currentUserEmail,
                                      textDirection: TextDirection.ltr,
                                    ),
                                ],
                              ),
                            ),
                          ],
                        ),
                        if (auth.isGuest) ...[
                          const SizedBox(height: 10),
                          Text(personalText('guest_help')),
                        ],
                        const SizedBox(height: 14),
                        _Logout(guest: auth.isGuest),
                      ],
                      _Section.appearance => [
                        Semantics(
                          header: true,
                          child: Text(
                            personalText('theme'),
                            style: AppTheme.editorial(17),
                          ),
                        ),
                        const SizedBox(height: 8),
                        const _ThemeChoices(),
                        const SizedBox(height: 18),
                        DropdownButtonFormField<String>(
                          key: ValueKey(lang.currentLanguage),
                          initialValue:
                              const ['en', 'tr'].contains(lang.currentLanguage)
                              ? lang.currentLanguage
                              : null,
                          isExpanded: true,
                          decoration: InputDecoration(
                            labelText: personalText('interface_language'),
                          ),
                          items: const [
                            DropdownMenuItem(
                              value: 'en',
                              child: Text('English'),
                            ),
                            DropdownMenuItem(
                              value: 'tr',
                              child: Text('Türkçe'),
                            ),
                          ],
                          onChanged: (value) {
                            if (value != null) lang.changeLanguage(value);
                          },
                        ),
                        const SizedBox(height: 10),
                        Text(personalText('device_settings')),
                      ],
                      _Section.learning => [
                        ListTile(
                          contentPadding: EdgeInsets.zero,
                          leading: const LuganiIcon('globe'),
                          title: Text(personalText('target_language')),
                          subtitle: Text(
                            target.getLanguageName(target.currentLanguage),
                          ),
                          trailing: const LuganiIcon('caret-down', size: 18),
                          onTap: () => showModalBottomSheet<void>(
                            context: context,
                            useSafeArea: true,
                            isScrollControlled: true,
                            builder: (_) => const TargetLanguageModal(),
                          ),
                        ),
                        const Divider(),
                        ListTile(
                          contentPadding: EdgeInsets.zero,
                          leading: const LuganiIcon('target'),
                          title: Text(personalText('daily_goal')),
                          subtitle: Text(personalText('daily_one_lesson')),
                        ),
                      ],
                      _Section.feedback => [
                        SwitchListTile(
                          contentPadding: EdgeInsets.zero,
                          title: Text(personalText('sound_effects')),
                          value: sound.isSoundEnabled,
                          onChanged: (_) => sound.toggleSound(quiet: true),
                        ),
                        if (!kIsWeb &&
                            (defaultTargetPlatform == TargetPlatform.android ||
                                defaultTargetPlatform == TargetPlatform.iOS))
                          SwitchListTile(
                            contentPadding: EdgeInsets.zero,
                            title: Text(personalText('haptic_feedback')),
                            value: sound.hapticsEnabled,
                            onChanged: (_) => sound.toggleHaptics(quiet: true),
                          )
                        else
                          Text(personalText('haptics_unavailable')),
                        const Divider(),
                        Text(
                          personalText('preview_sounds'),
                          style: AppTheme.editorial(17),
                        ),
                        const SizedBox(height: 6),
                        Wrap(
                          spacing: 6,
                          runSpacing: 6,
                          children: [
                            for (final (event, label) in const [
                              (LuganiFeedback.correct, 'preview_correct'),
                              (LuganiFeedback.incorrect, 'preview_wrong'),
                              (
                                LuganiFeedback.lessonComplete,
                                'preview_complete',
                              ),
                            ])
                              OutlinedButton.icon(
                                onPressed: sound.isSoundEnabled
                                    ? () => sound.feedback(event, haptic: false)
                                    : null,
                                icon: const LuganiIcon('play', size: 16),
                                label: Text(personalText(label)),
                              ),
                          ],
                        ),
                        const SizedBox(height: 10),
                        Text(personalText('device_settings')),
                      ],
                      _Section.accessibility => [
                        SwitchListTile(
                          contentPadding: EdgeInsets.zero,
                          title: Text(personalText('reduce_motion')),
                          value: sound.reducedMotion,
                          onChanged: (_) =>
                              sound.toggleReducedMotion(quiet: true),
                        ),
                        Text(personalText('accessibility_help')),
                      ],
                      _Section.privacy => [
                        Text(personalText('ai_practice_privacy')),
                        const SizedBox(height: 8),
                        Text(personalText('pronunciation_privacy')),
                        if (!auth.isGuest && auth.token.isNotEmpty) ...[
                          const Divider(height: 25),
                          const SettingsBlockedUsers(),
                        ],
                        if (auth.token.isNotEmpty) ...[
                          const Divider(height: 25),
                          const AccountDeletionAction(),
                        ],
                      ],
                      _Section.data => [const _DataSettings()],
                      _Section.about => [
                        Image.asset(
                          theme.isDarkMode
                              ? 'assets/images/lugani-wordmark-dark.png'
                              : 'assets/images/lugani-wordmark.png',
                          width: 130,
                          semanticLabel: 'Lugani',
                        ),
                        const SizedBox(height: 10),
                        Text(
                          '${personalText('build_label')} ${ClientProtocol.buildId}',
                        ),
                        const SizedBox(height: 10),
                        OutlinedButton(
                          onPressed: () => showLicensePage(
                            context: context,
                            applicationName: 'Lugani',
                          ),
                          child: Text(personalText('licenses')),
                        ),
                      ],
                    },
                  ),
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _ThemeChoices extends StatelessWidget {
  const _ThemeChoices();

  @override
  Widget build(BuildContext context) {
    final theme = ThemeService();
    final colors = LuganiTokens.of(context);
    return RadioGroup<ThemeMode>(
      groupValue: theme.mode,
      onChanged: (value) {
        if (value != null) unawaited(theme.setMode(value));
      },
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          for (final (mode, icon) in const [
            (ThemeMode.light, 'sun'),
            (ThemeMode.dark, 'moon'),
            (ThemeMode.system, 'sidebar'),
          ])
            Expanded(
              child: Padding(
                padding: const EdgeInsetsDirectional.only(end: 5),
                child: AnimatedContainer(
                  duration: LuganiMotion.duration(
                    context,
                    LuganiMotion.component,
                  ),
                  decoration: BoxDecoration(
                    color: theme.mode == mode ? colors.hero : null,
                    border: Border.all(
                      color: theme.mode == mode ? colors.accent : colors.track,
                    ),
                    borderRadius: BorderRadius.circular(12),
                  ),
                  padding: const EdgeInsets.all(4),
                  child: InkWell(
                    borderRadius: BorderRadius.circular(10),
                    excludeFromSemantics: true,
                    onTap: () => theme.setMode(mode),
                    child: MergeSemantics(
                      child: Column(
                        children: [
                          _ThemePreview(mode),
                          const SizedBox(height: 7),
                          LuganiIcon(icon, size: 17, color: colors.accent),
                          Text(
                            personalText('theme_${mode.name}'),
                            textAlign: TextAlign.center,
                          ),
                          Radio<ThemeMode>(value: mode),
                        ],
                      ),
                    ),
                  ),
                ),
              ),
            ),
        ],
      ),
    );
  }
}

class _ThemePreview extends StatelessWidget {
  const _ThemePreview(this.mode);
  final ThemeMode mode;

  Widget miniature(ThemeData theme, LuganiTokens tokens) => Expanded(
    child: ColoredBox(
      color: theme.scaffoldBackgroundColor,
      child: Padding(
        padding: const EdgeInsets.all(4),
        child: Row(
          children: [
            Expanded(
              child: DecoratedBox(
                decoration: BoxDecoration(
                  color: tokens.sidebar,
                  border: Border(
                    top: BorderSide(color: tokens.accent, width: 3),
                  ),
                ),
                child: const SizedBox.expand(),
              ),
            ),
            const SizedBox(width: 3),
            Expanded(
              flex: 3,
              child: Column(
                children: [
                  Expanded(child: Container(color: tokens.hero)),
                  const SizedBox(height: 3),
                  Expanded(
                    child: Row(
                      children: [
                        Expanded(child: Container(color: tokens.track)),
                        const SizedBox(width: 3),
                        Expanded(child: Container(color: tokens.track)),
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
  );

  @override
  Widget build(BuildContext context) => ExcludeSemantics(
    child: ClipRRect(
      borderRadius: BorderRadius.circular(7),
      child: SizedBox(
        height: 52,
        child: Row(
          children: [
            if (mode != ThemeMode.dark)
              miniature(AppTheme.lightTheme, LuganiTokens.light),
            if (mode != ThemeMode.light)
              miniature(AppTheme.darkTheme, LuganiTokens.dark),
          ],
        ),
      ),
    ),
  );
}

class _Logout extends StatefulWidget {
  const _Logout({required this.guest});
  final bool guest;

  @override
  State<_Logout> createState() => _LogoutState();
}

class _LogoutState extends State<_Logout> {
  bool _busy = false;

  Future<void> _logout() async {
    if (_busy) return;
    setState(() => _busy = true);
    final auth = AuthService();
    final session = auth.captureSession();
    try {
      if (!await confirmSafetyAction(context, 'logout', 'logout_confirm') ||
          !mounted ||
          !session.isCurrent) {
        return;
      }
      final navigator = Navigator.of(context);
      if (await auth.revokeAndLogout() && navigator.mounted) {
        navigator.pushNamedAndRemoveUntil(AppRoutes.login, (_) => false);
      }
    } catch (_) {
      if (mounted && session.isCurrent) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(personalText('logout_unconfirmed'))),
        );
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => OutlinedButton(
    onPressed: _busy ? null : _logout,
    child: Text(personalText(widget.guest ? 'sign_in_choices' : 'logout')),
  );
}

class _DataSettings extends StatefulWidget {
  const _DataSettings();

  @override
  State<_DataSettings> createState() => _DataSettingsState();
}

class _DataSettingsState extends State<_DataSettings> {
  late Future<Map<String, Object>?> _details = _load();
  bool _resetting = false;

  Future<Map<String, Object>?> _load() async {
    final session = AuthService().captureSession();
    final value = await OfflineQueueService().storageDiagnostics();
    return session.isDataCurrent ? value : null;
  }

  Future<void> _reset() async {
    if (_resetting) return;
    setState(() => _resetting = true);
    final session = AuthService().captureSession();
    try {
      if (!await confirmSafetyAction(
            context,
            'reset_learning_progress',
            'reset_learning_confirm',
          ) ||
          !mounted ||
          !session.isDataCurrent) {
        return;
      }
      String message;
      try {
        final saved = await ProgressService().resetProgress();
        message = saved ? 'reset_learning_saved' : 'reset_learning_pending';
        if (saved) unawaited(SoundService().feedback(LuganiFeedback.confirm));
      } catch (_) {
        message = 'reset_learning_failed';
      }
      if (mounted && session.isDataCurrent) {
        ScaffoldMessenger.of(
          context,
        ).showSnackBar(SnackBar(content: Text(personalText(message))));
        setState(() => _details = _load());
      }
    } finally {
      if (mounted) setState(() => _resetting = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final connection = ConnectivityService();
    return ListenableBuilder(
      listenable: connection,
      builder: (context, _) => Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(personalText('connection'), style: AppTheme.editorial(17)),
          Text(
            personalText(
              connection.isOffline ? 'connection_offline' : 'connected',
            ),
          ),
          const SizedBox(height: 8),
          FutureBuilder(
            future: _details,
            builder: (context, snapshot) {
              if (snapshot.hasError) {
                return Text(personalText('safety_request_failed'));
              }
              if (!snapshot.hasData) {
                return Text(personalText('lesson_loading'));
              }
              final data = snapshot.data!;
              return Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text('${personalText('queued_changes')} · ${data['active']}'),
                  if (data['failed'] != 0)
                    Text(
                      '${personalText('review_changes')} · ${data['failed']}',
                    ),
                ],
              );
            },
          ),
          const SizedBox(height: 8),
          Text(personalText('sync_help')),
          const SizedBox(height: 12),
          Wrap(
            spacing: 7,
            runSpacing: 7,
            children: [
              OutlinedButton(
                onPressed: () {
                  unawaited(connection.refresh());
                  setState(() => _details = _load());
                },
                child: Text(personalText('retry')),
              ),
              OutlinedButton(
                onPressed: _resetting ? null : _reset,
                child: Text(personalText('reset_learning_progress')),
              ),
            ],
          ),
        ],
      ),
    );
  }
}
