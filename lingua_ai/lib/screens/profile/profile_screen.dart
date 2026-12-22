import 'dart:async';
import 'package:flutter/material.dart';

import '../../core/localization/language_service.dart';
import '../../core/localization/target_language.dart';
import '../../core/localization/target_language_service.dart';
import '../../core/routes/app_routes.dart';
import '../../core/theme/app_theme.dart';
import '../../core/theme/lugani_motion.dart';
import '../../core/theme/lugani_tokens.dart';
import '../../services/auth_service.dart';
import '../../services/connectivity_service.dart';
import '../../services/flashcard_service.dart';
import '../../services/learning_api.dart';
import '../../services/progress_insights.dart';
import '../../services/progress_service.dart';
import '../../services/progress_snapshot.dart';
import '../../services/xp_level.dart';
import '../../widgets/lugani_learning.dart';
import '../../widgets/profile_identity.dart';
import '../../widgets/profile_cover_art.dart';
import '../../widgets/progress/milestone_badge.dart';
import 'edit_profile_screen.dart';
import 'personal_copy.dart';

class ProfileScreen extends StatefulWidget {
  const ProfileScreen({super.key});

  @override
  State<ProfileScreen> createState() => _ProfileScreenState();
}

class _ProfileScreenState extends State<ProfileScreen> {
  final _auth = AuthService();
  final _target = TargetLanguageService();
  final _connection = ConnectivityService();
  final _progress = ProgressService();
  final _cards = FlashcardService();
  String? _loadedScope;
  List<LearningJson>? _courses;

  String get _scope =>
      '${_auth.sessionVersion}|${_auth.captureSession().timelineRevision}|${_target.currentLanguage}|${_connection.isOffline}';

  @override
  void initState() {
    super.initState();
    for (final service in [_auth, _target, _connection]) {
      service.addListener(_load);
    }
    unawaited(_load());
  }

  @override
  void dispose() {
    for (final service in [_auth, _target, _connection]) {
      service.removeListener(_load);
    }
    super.dispose();
  }

  Future<void> _load() async {
    final scope = _scope;
    if (_loadedScope == scope) return;
    final session = _auth.captureSession();
    setState(() {
      _loadedScope = scope;
      _courses = null;
    });
    final api = LearningApi();
    if (!api.available) return;
    try {
      final courses = await api.catalog(
        TargetLanguage.code(_target.currentLanguage),
        offline: _connection.isOffline,
      );
      if (mounted && session.isDataCurrent && _scope == scope) {
        setState(() => _courses = courses);
      }
    } catch (_) {
      // Course milestones stay unavailable until scoped data can be read.
    }
  }

  Future<void> _edit() async {
    final session = _auth.captureSession();
    final changed = await Navigator.of(
      context,
    ).push<bool>(MaterialPageRoute(builder: (_) => const EditProfileScreen()));
    if (!mounted || !session.isDataCurrent || changed != true) return;
    setState(() {});
    ScaffoldMessenger.of(
      context,
    ).showSnackBar(SnackBar(content: Text(personalText('profile_saved'))));
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: Listenable.merge([
      LanguageService(),
      _auth,
      _target,
      _progress,
      _cards,
      _connection,
    ]),
    builder: (context, _) {
      final data = ProgressSnapshot.from(
        progress: _progress,
        cards: _cards.allCards,
        courses: _loadedScope == _scope ? _courses : null,
        coursesLoaded: _loadedScope == _scope && _courses != null,
      );
      final personalName = _auth.currentUserName;
      final name =
          !_auth.isGuest &&
              _auth.hasCurrentProfile &&
              !personalName.contains('@') &&
              personalName.trim().isNotEmpty
          ? personalName
          : null;
      final language = _target.getLanguageName(_target.currentLanguage);
      final level = data.available
          ? XpLevels.levelFromXp(
              data.totalXp,
            ).toLowerCase().replaceAll('-', '_')
          : null;
      return Scaffold(
        appBar: AppBar(title: Text(personalText('profile'))),
        body: SafeArea(
          top: false,
          child: Align(
            alignment: Alignment.topCenter,
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 860),
              child: ListView(
                padding: const EdgeInsets.fromLTRB(16, 10, 16, 28),
                children: [
                  LuganiEntrance(
                    duration: LuganiMotion.page,
                    child: _Identity(
                      name: name,
                      language: language,
                      level: level,
                      guest: _auth.isGuest,
                      edit:
                          !_auth.isGuest &&
                              _auth.token.isNotEmpty &&
                              _auth.hasCurrentProfile
                          ? _edit
                          : null,
                    ),
                  ),
                  const SizedBox(height: 18),
                  _Heading(
                    title: personalText('learning_stats'),
                    action: personalText('pg_view'),
                    onPressed: () =>
                        Navigator.pushNamed(context, AppRoutes.progress),
                  ),
                  _Stats(data),
                  const SizedBox(height: 14),
                  _Heading(
                    title: personalText('pg_milestones'),
                    action: personalText('pg_view_all'),
                    onPressed: () => Navigator.pushNamed(
                      context,
                      AppRoutes.progress,
                      arguments: 2,
                    ),
                  ),
                  LuganiEntrance(child: _Achievements(data.statuses)),
                ],
              ),
            ),
          ),
        ),
      );
    },
  );
}

class _Identity extends StatelessWidget {
  const _Identity({
    required this.name,
    required this.language,
    required this.level,
    required this.guest,
    this.edit,
  });
  final String? name;
  final String language;
  final String? level;
  final bool guest;
  final VoidCallback? edit;

  @override
  Widget build(BuildContext context) {
    final colors = LuganiTokens.of(context);
    return Card(
      margin: EdgeInsets.zero,
      clipBehavior: Clip.antiAlias,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          ExcludeSemantics(
            child: SizedBox(
              height: 110,
              width: double.infinity,
              child: ColoredBox(
                color: colors.hero,
                child: Stack(
                  clipBehavior: Clip.hardEdge,
                  children: [
                    PositionedDirectional(
                      end: 18,
                      top: -58,
                      child: DecoratedBox(
                        decoration: BoxDecoration(
                          color: colors.blue,
                          shape: BoxShape.circle,
                        ),
                        child: const SizedBox.square(dimension: 190),
                      ),
                    ),
                    PositionedDirectional(
                      end: 8,
                      top: 0,
                      child: CustomPaint(
                        size: const Size(223, 107),
                        painter: ProfileCoverArt(
                          colors,
                          Theme.of(context).colorScheme,
                        ),
                      ),
                    ),
                    PositionedDirectional(
                      start: 20,
                      top: 18,
                      child: Image.asset(
                        Theme.of(context).brightness == Brightness.dark
                            ? 'assets/images/lugani-mark-dark.png'
                            : 'assets/images/lugani-mark.png',
                        width: 34,
                        height: 34,
                        fit: BoxFit.contain,
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 12, 16, 15),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    ProfileIdentity(name: name, size: 62),
                    const SizedBox(width: 12),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Semantics(
                            header: true,
                            child: Text(
                              name ??
                                  personalText(
                                    guest ? 'guest_learner' : 'profile',
                                  ),
                              style: AppTheme.editorial(24),
                            ),
                          ),
                          Wrap(
                            spacing: 8,
                            crossAxisAlignment: WrapCrossAlignment.center,
                            children: [
                              TextButton.icon(
                                onPressed: () => Navigator.pushNamed(
                                  context,
                                  AppRoutes.settings,
                                  arguments: 'learning',
                                ),
                                icon: const LuganiIcon('globe', size: 17),
                                label: Text(language),
                              ),
                              if (level != null) Text(personalText(level!)),
                            ],
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 6),
                Wrap(
                  spacing: 8,
                  runSpacing: 8,
                  children: [
                    if (edit != null)
                      FilledButton.icon(
                        onPressed: edit,
                        icon: const LuganiIcon('pencil-line', size: 18),
                        label: Text(personalText('edit_profile')),
                      ),
                    OutlinedButton.icon(
                      onPressed: () =>
                          Navigator.pushNamed(context, AppRoutes.settings),
                      icon: const LuganiIcon('gear', size: 18),
                      label: Text(personalText('settings')),
                    ),
                  ],
                ),
                if (guest)
                  Padding(
                    padding: const EdgeInsets.only(top: 10),
                    child: Text(personalText('guest_help')),
                  ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _Heading extends StatelessWidget {
  const _Heading({
    required this.title,
    required this.action,
    required this.onPressed,
  });
  final String title, action;
  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) => Wrap(
    alignment: WrapAlignment.spaceBetween,
    crossAxisAlignment: WrapCrossAlignment.center,
    spacing: 10,
    children: [
      Semantics(
        header: true,
        child: Text(title, style: AppTheme.editorial(20)),
      ),
      TextButton(onPressed: onPressed, child: Text(action)),
    ],
  );
}

class _Stats extends StatelessWidget {
  const _Stats(this.data);
  final ProgressSnapshot data;

  @override
  Widget build(BuildContext context) {
    final values = [
      ('flame', 'streak', data.available ? data.streak : null),
      ('lightning', 'xp', data.available ? data.totalXp : null),
      (
        'book-open',
        'pg_lessons_done',
        data.available || data.lessonsCompleted > 0
            ? data.lessonsCompleted
            : null,
      ),
      ('cards', 'pg_saved_words', data.savedWords),
    ];
    return Card(
      margin: EdgeInsets.zero,
      child: LayoutBuilder(
        builder: (context, bounds) {
          final columns = bounds.maxWidth >= 600 ? 4 : 2;
          return Wrap(
            children: [
              for (final (icon, label, value) in values)
                SizedBox(
                  width: bounds.maxWidth / columns,
                  child: Padding(
                    padding: const EdgeInsetsDirectional.fromSTEB(
                      12,
                      12,
                      10,
                      12,
                    ),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        LuganiIcon(
                          icon,
                          size: 19,
                          color: LuganiTokens.of(context).accent,
                        ),
                        const SizedBox(height: 5),
                        Text(personalText(label)),
                        Text(
                          value == null
                              ? personalText('pg_unavailable')
                              : '$value',
                          style: AppTheme.editorial(value == null ? 13 : 22),
                        ),
                      ],
                    ),
                  ),
                ),
            ],
          );
        },
      ),
    );
  }
}

class _Achievements extends StatelessWidget {
  const _Achievements(this.statuses);
  final List<MilestoneStatus> statuses;

  @override
  Widget build(BuildContext context) {
    final earned = statuses
        .where((status) => status.state == MilestoneState.earned)
        .take(3)
        .toList();
    final preview = earned.isNotEmpty ? earned : statuses.take(3);
    return Card(
      margin: EdgeInsets.zero,
      child: Padding(
        padding: const EdgeInsets.all(12),
        // Equal columns: milestone names wrap between words, never mid-word.
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            for (final status in preview)
              Expanded(
                child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 4),
                  child: Column(
                    children: [
                      MilestoneBadge(
                        art: status.definition.art,
                        earned: status.state == MilestoneState.earned,
                        size: 53,
                      ),
                      const SizedBox(height: 5),
                      Text(
                        personalText('pg_ms_${status.id}'),
                        textAlign: TextAlign.center,
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: Theme.of(context).textTheme.bodySmall?.copyWith(
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                      Text(
                        personalText(switch (status.state) {
                          MilestoneState.earned => 'pg_earned',
                          MilestoneState.locked => 'pg_locked',
                          MilestoneState.unknown => 'pg_unknown',
                        }),
                        textAlign: TextAlign.center,
                        style: Theme.of(context).textTheme.bodySmall,
                      ),
                    ],
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }
}
